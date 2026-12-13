-- p194 (proposed release 194, Track F): supplier quotes, recorded against a material need (or a job, or a purchase order), compared side by side,
-- and one turned into a purchase order. Design: docs/plans/SUPPLIER_SIDE.md.
-- PROPOSAL ONLY. Not applied to production or to any hosted database. Not yet rehearsed: supabase/proposals/p194_supplier_quotes.rehearsal.md is the plan.
-- Rollback: supabase/proposals/p194_supplier_quotes.rollback.sql (refuses while any supplier quote exists).
--
-- WHAT IT IS: a supplier's quote as a person typed it from their email or PDF: supplier, their ref, date, valid until, lead time, the material
--   need it answers (free text, plus an optional job or PO), and its lines (description, qty, unit price). Prices are the SUPPLIER'S, typed by a
--   person; nothing here sets or suggests a price. A person chooses a quote; "Make PO from this quote" (the app) saves a DRAFT purchase order
--   through today's purchase order path and then links it here (link_supplier_quote_po). The draft still has to be checked and issued by a person.
-- INPUTS: none. OUTPUTS (all new):
--   public.supplier_quotes, public.supplier_quote_lines   the quote as entered, its lines, its status and who did what.
--   public.supplier_quotes_caller()                       internal guard (also refuses while the company switch supplier-quotes:on is off).
--   public.supplier_quotes_guard(), public.supplier_quote_lines_guard()   trigger functions: forward-only status, lines never change.
--   public.record_supplier_quote(...), public.choose_supplier_quote(quote), public.link_supplier_quote_po(quote, po),
--   public.withdraw_supplier_quote(quote, reason)
-- WHO: admin and office with the purchase-orders section. Not workshop or viewer, not support, not read-only.
-- NEEDS: p196 (filed documents) applied first.
-- MUST NOT CHANGE: any existing table, column, policy, trigger, function or grant. No purchase order is written here: the PO is made by the
--   existing path and only its id is stored. The audit rows carry ids and states, never prices, refs or names.
-- NOTE for the data wipe: OPERATIONAL data, deleted before purchase_orders, jobs, suppliers and filed_documents.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $needs$
BEGIN
  IF to_regclass('public.purchase_orders') IS NULL OR to_regclass('public.suppliers') IS NULL OR to_regclass('public.jobs') IS NULL
     OR to_regclass('public.inbound_emails') IS NULL OR to_regclass('public.organization_settings') IS NULL OR to_regclass('public.filed_documents') IS NULL
     OR to_regprocedure('public.assert_privileged_aal()') IS NULL OR to_regprocedure('public.my_session()') IS NULL
     OR to_regprocedure('public.has_org_role(text[])') IS NULL OR to_regprocedure('public.section_allowed(text)') IS NULL
     OR to_regprocedure('public.enforce_same_org_parent()') IS NULL OR to_regprocedure('public.support_readonly_guard()') IS NULL
     OR to_regprocedure('public.require_admin_mfa_guard()') IS NULL THEN
    RAISE EXCEPTION 'p194 needs purchase_orders, suppliers, jobs, inbound_emails (031), p196 filed documents and the access helpers';
  END IF;
END
$needs$;

CREATE TABLE IF NOT EXISTS public.supplier_quotes (
  id                           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id              UUID NOT NULL REFERENCES public.organizations(id),
  supplier_id                  UUID REFERENCES public.suppliers(id) ON DELETE SET NULL,
  supplier_name                TEXT NOT NULL CONSTRAINT supplier_quotes_supplier_name CHECK (char_length(supplier_name) BETWEEN 1 AND 200),
  supplier_ref                 TEXT CONSTRAINT supplier_quotes_supplier_ref CHECK (supplier_ref IS NULL OR char_length(supplier_ref) BETWEEN 1 AND 100),
  quote_date                   DATE NOT NULL,
  valid_until                  DATE CONSTRAINT supplier_quotes_valid CHECK (valid_until IS NULL OR valid_until >= quote_date),
  lead_time_days               INTEGER CONSTRAINT supplier_quotes_lead CHECK (lead_time_days IS NULL OR lead_time_days BETWEEN 0 AND 365),
  need                         TEXT NOT NULL CONSTRAINT supplier_quotes_need CHECK (char_length(need) BETWEEN 1 AND 300),
  job_id                       UUID REFERENCES public.jobs(id) ON DELETE SET NULL,
  for_purchase_order_id        UUID REFERENCES public.purchase_orders(id) ON DELETE SET NULL,
  filed_document_id            UUID REFERENCES public.filed_documents(id) ON DELETE SET NULL,
  inbound_email_id             UUID REFERENCES public.inbound_emails(id) ON DELETE SET NULL,
  -- Track C's attachment: its Microsoft Graph id (text, up to 1,024), kept only with an email of this company. No key yet: Track C's
  -- inbound_email_attachments is unique on (inbound_email_id, graph_attachment_id), and a later proposal adds that composite key.
  graph_attachment_id          TEXT CONSTRAINT supplier_quotes_graph_attachment CHECK (graph_attachment_id IS NULL OR char_length(graph_attachment_id) BETWEEN 1 AND 1024),
  CONSTRAINT supplier_quotes_attachment_with_email CHECK (graph_attachment_id IS NULL OR inbound_email_id IS NOT NULL),
  status                       TEXT NOT NULL CONSTRAINT supplier_quotes_status CHECK (status IN ('open', 'chosen', 'withdrawn')),
  chosen_po_id                 UUID REFERENCES public.purchase_orders(id) ON DELETE SET NULL,
  request_id                   UUID NOT NULL,
  recorded_by                  UUID NOT NULL,
  recorded_at                  TIMESTAMPTZ NOT NULL DEFAULT now(),
  chosen_by                    UUID,
  chosen_at                    TIMESTAMPTZ,
  withdrawn_by                 UUID,
  withdrawn_at                 TIMESTAMPTZ,
  withdraw_reason              TEXT CONSTRAINT supplier_quotes_withdraw_reason CHECK (withdraw_reason IS NULL OR char_length(withdraw_reason) BETWEEN 3 AND 500),
  CONSTRAINT supplier_quotes_request_unique UNIQUE (organization_id, request_id),
  CONSTRAINT supplier_quotes_who_fits CHECK ((chosen_at IS NULL) = (chosen_by IS NULL)
    AND (withdrawn_at IS NULL) = (withdrawn_by IS NULL) AND (withdrawn_at IS NULL) = (withdraw_reason IS NULL)
    AND (chosen_po_id IS NULL OR chosen_at IS NOT NULL)),
  CONSTRAINT supplier_quotes_status_fits CHECK (
    (status = 'open' AND chosen_at IS NULL AND withdrawn_at IS NULL)
    OR (status = 'chosen' AND chosen_at IS NOT NULL AND withdrawn_at IS NULL)
    OR (status = 'withdrawn' AND withdrawn_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_supplier_quotes_need ON public.supplier_quotes (organization_id, lower(need));
CREATE INDEX IF NOT EXISTS idx_supplier_quotes_job ON public.supplier_quotes (job_id) WHERE job_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_supplier_quotes_po ON public.supplier_quotes (chosen_po_id) WHERE chosen_po_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.supplier_quote_lines (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id    UUID NOT NULL REFERENCES public.organizations(id),
  supplier_quote_id  UUID NOT NULL REFERENCES public.supplier_quotes(id) ON DELETE RESTRICT,
  line_no            INTEGER NOT NULL CONSTRAINT supplier_quote_lines_no CHECK (line_no BETWEEN 0 AND 49),
  description        TEXT NOT NULL CONSTRAINT supplier_quote_lines_description CHECK (char_length(description) BETWEEN 1 AND 500),
  qty                NUMERIC(14,3) NOT NULL CONSTRAINT supplier_quote_lines_qty CHECK (qty > 0 AND qty <= 1000000),
  unit_price         NUMERIC(14,4) NOT NULL CONSTRAINT supplier_quote_lines_price CHECK (unit_price >= 0 AND unit_price <= 10000000),
  net                NUMERIC(14,2) NOT NULL,
  CONSTRAINT supplier_quote_lines_net CHECK (net = round(qty * unit_price, 2)),
  CONSTRAINT supplier_quote_lines_one_no UNIQUE (supplier_quote_id, line_no)
);

ALTER TABLE public.supplier_quotes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.supplier_quote_lines ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.supplier_quotes FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.supplier_quote_lines FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.supplier_quotes TO authenticated;
GRANT SELECT ON public.supplier_quote_lines TO authenticated;
DROP POLICY IF EXISTS "supplier_quotes rbac select" ON public.supplier_quotes;
CREATE POLICY "supplier_quotes rbac select" ON public.supplier_quotes FOR SELECT TO authenticated
  USING (organization_id = (SELECT public.current_user_organization_id()) AND (SELECT public.has_org_role(ARRAY['admin', 'office'])) AND (SELECT public.section_allowed('purchase-orders')));
DROP POLICY IF EXISTS "supplier_quote_lines rbac select" ON public.supplier_quote_lines;
CREATE POLICY "supplier_quote_lines rbac select" ON public.supplier_quote_lines FOR SELECT TO authenticated
  USING (organization_id = (SELECT public.current_user_organization_id()) AND (SELECT public.has_org_role(ARRAY['admin', 'office'])) AND (SELECT public.section_allowed('purchase-orders')));

DROP TRIGGER IF EXISTS zz_same_org_supplier_id ON public.supplier_quotes;
CREATE TRIGGER zz_same_org_supplier_id BEFORE INSERT OR UPDATE ON public.supplier_quotes
  FOR EACH ROW EXECUTE FUNCTION public.enforce_same_org_parent('suppliers', 'supplier_id');
DROP TRIGGER IF EXISTS zz_same_org_job_id ON public.supplier_quotes;
CREATE TRIGGER zz_same_org_job_id BEFORE INSERT OR UPDATE ON public.supplier_quotes
  FOR EACH ROW EXECUTE FUNCTION public.enforce_same_org_parent('jobs', 'job_id');
DROP TRIGGER IF EXISTS zz_same_org_for_purchase_order_id ON public.supplier_quotes;
CREATE TRIGGER zz_same_org_for_purchase_order_id BEFORE INSERT OR UPDATE ON public.supplier_quotes
  FOR EACH ROW EXECUTE FUNCTION public.enforce_same_org_parent('purchase_orders', 'for_purchase_order_id');
DROP TRIGGER IF EXISTS zz_same_org_chosen_po_id ON public.supplier_quotes;
CREATE TRIGGER zz_same_org_chosen_po_id BEFORE INSERT OR UPDATE ON public.supplier_quotes
  FOR EACH ROW EXECUTE FUNCTION public.enforce_same_org_parent('purchase_orders', 'chosen_po_id');
DROP TRIGGER IF EXISTS zz_same_org_filed_document_id ON public.supplier_quotes;
CREATE TRIGGER zz_same_org_filed_document_id BEFORE INSERT OR UPDATE ON public.supplier_quotes
  FOR EACH ROW EXECUTE FUNCTION public.enforce_same_org_parent('filed_documents', 'filed_document_id');
DROP TRIGGER IF EXISTS zz_same_org_inbound_email_id ON public.supplier_quotes;
CREATE TRIGGER zz_same_org_inbound_email_id BEFORE INSERT OR UPDATE ON public.supplier_quotes
  FOR EACH ROW EXECUTE FUNCTION public.enforce_same_org_parent('inbound_emails', 'inbound_email_id');
DROP TRIGGER IF EXISTS zz_same_org_supplier_quote_id ON public.supplier_quote_lines;
CREATE TRIGGER zz_same_org_supplier_quote_id BEFORE INSERT OR UPDATE ON public.supplier_quote_lines
  FOR EACH ROW EXECUTE FUNCTION public.enforce_same_org_parent('supplier_quotes', 'supplier_quote_id');
DROP TRIGGER IF EXISTS support_read_only ON public.supplier_quotes;
CREATE TRIGGER support_read_only BEFORE INSERT OR UPDATE OR DELETE ON public.supplier_quotes
  FOR EACH STATEMENT EXECUTE FUNCTION public.support_readonly_guard();
DROP TRIGGER IF EXISTS support_read_only ON public.supplier_quote_lines;
CREATE TRIGGER support_read_only BEFORE INSERT OR UPDATE OR DELETE ON public.supplier_quote_lines
  FOR EACH STATEMENT EXECUTE FUNCTION public.support_readonly_guard();
DROP TRIGGER IF EXISTS admin_mfa ON public.supplier_quotes;
CREATE TRIGGER admin_mfa BEFORE INSERT OR UPDATE OR DELETE ON public.supplier_quotes
  FOR EACH STATEMENT EXECUTE FUNCTION public.require_admin_mfa_guard();
DROP TRIGGER IF EXISTS admin_mfa ON public.supplier_quote_lines;
CREATE TRIGGER admin_mfa BEFORE INSERT OR UPDATE OR DELETE ON public.supplier_quote_lines
  FOR EACH STATEMENT EXECUTE FUNCTION public.require_admin_mfa_guard();

-- ---- Forward-only guards (every role) -----------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.supplier_quotes_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_links CONSTANT TEXT[] := ARRAY['supplier_id', 'job_id', 'for_purchase_order_id', 'filed_document_id', 'inbound_email_id', 'graph_attachment_id'];
  v_steps CONSTANT TEXT[] := ARRAY['status', 'chosen_po_id', 'chosen_by', 'chosen_at', 'withdrawn_by', 'withdrawn_at', 'withdraw_reason'];
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF coalesce(nullif(current_setting('role', TRUE), 'none'), session_user::TEXT) IN ('anon', 'authenticated') THEN
      RAISE EXCEPTION 'Supplier quotes cannot be deleted; withdraw it instead.' USING ERRCODE = '42501', HINT = 'append_only';
    END IF;
    RETURN OLD;
  END IF;
  -- The email went (inbound_email_id emptied by ON DELETE SET NULL): its Graph attachment id goes with it, so an attachment id is never
  -- kept without its email.
  IF NEW.inbound_email_id IS NULL THEN
    NEW.graph_attachment_id := NULL;
  END IF;
  IF (to_jsonb(NEW) - v_links - v_steps) = (to_jsonb(OLD) - v_links - v_steps)
     AND (NEW.supplier_id IS NOT DISTINCT FROM OLD.supplier_id OR NEW.supplier_id IS NULL)
     AND (NEW.job_id IS NOT DISTINCT FROM OLD.job_id OR NEW.job_id IS NULL)
     AND (NEW.for_purchase_order_id IS NOT DISTINCT FROM OLD.for_purchase_order_id OR NEW.for_purchase_order_id IS NULL)
     AND (NEW.filed_document_id IS NOT DISTINCT FROM OLD.filed_document_id OR NEW.filed_document_id IS NULL)
     AND (NEW.inbound_email_id IS NOT DISTINCT FROM OLD.inbound_email_id OR NEW.inbound_email_id IS NULL)
     AND (NEW.graph_attachment_id IS NOT DISTINCT FROM OLD.graph_attachment_id OR (NEW.graph_attachment_id IS NULL AND NEW.inbound_email_id IS NULL))
     AND (
       -- only a link emptied (ON DELETE SET NULL; a deleted draft PO empties chosen_po_id, the quote stays chosen)
       ((to_jsonb(NEW) - v_links - 'chosen_po_id') = (to_jsonb(OLD) - v_links - 'chosen_po_id') AND NEW.chosen_po_id IS NULL)
       OR (to_jsonb(NEW) - v_links) = (to_jsonb(OLD) - v_links)
       -- open -> chosen (with or without its PO yet)
       OR (OLD.status = 'open' AND NEW.status = 'chosen')
       -- chosen without a PO -> its PO linked (once)
       OR (OLD.status = 'chosen' AND NEW.status = 'chosen' AND OLD.chosen_po_id IS NULL AND NEW.chosen_po_id IS NOT NULL
           AND NEW.chosen_at = OLD.chosen_at AND NEW.chosen_by = OLD.chosen_by)
       -- open, or chosen with no PO, -> withdrawn
       OR (NEW.status = 'withdrawn' AND (OLD.status = 'open' OR (OLD.status = 'chosen' AND OLD.chosen_po_id IS NULL))
           AND NEW.chosen_at IS NOT DISTINCT FROM OLD.chosen_at AND NEW.chosen_by IS NOT DISTINCT FROM OLD.chosen_by AND NEW.chosen_po_id IS NULL)) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'A supplier quote only moves forward (open, chosen, withdrawn) and is never edited.' USING ERRCODE = '42501', HINT = 'append_only';
END
$$;
REVOKE ALL ON FUNCTION public.supplier_quotes_guard() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS supplier_quotes_guard ON public.supplier_quotes;
CREATE TRIGGER supplier_quotes_guard BEFORE UPDATE OR DELETE ON public.supplier_quotes
  FOR EACH ROW EXECUTE FUNCTION public.supplier_quotes_guard();

CREATE OR REPLACE FUNCTION public.supplier_quote_lines_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF TG_OP = 'DELETE' AND coalesce(nullif(current_setting('role', TRUE), 'none'), session_user::TEXT) NOT IN ('anon', 'authenticated') THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'Supplier quote lines are never changed; withdraw the quote and record it again.' USING ERRCODE = '42501', HINT = 'append_only';
END
$$;
REVOKE ALL ON FUNCTION public.supplier_quote_lines_guard() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS supplier_quote_lines_guard ON public.supplier_quote_lines;
CREATE TRIGGER supplier_quote_lines_guard BEFORE UPDATE OR DELETE ON public.supplier_quote_lines
  FOR EACH ROW EXECUTE FUNCTION public.supplier_quote_lines_guard();

-- ---- Caller guard (internal) --------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.supplier_quotes_caller()
RETURNS UUID
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org     UUID := public.current_user_organization_id();
  v_session JSONB;
BEGIN
  PERFORM public.assert_privileged_aal();
  SELECT public.my_session() INTO v_session;
  IF auth.uid() IS NULL OR v_org IS NULL OR NOT public.has_org_role(ARRAY['admin', 'office']) OR NOT public.section_allowed('purchase-orders')
     OR coalesce((v_session ->> 'support')::BOOLEAN, FALSE) OR coalesce((v_session ->> 'read_only')::BOOLEAN, FALSE) THEN
    RAISE EXCEPTION 'Not permitted' USING ERRCODE = '42501';
  END IF;
  IF NOT coalesce((SELECT 'supplier-quotes:on' = ANY (s.hidden_nav) FROM public.organization_settings s WHERE s.organization_id = v_org), FALSE) THEN
    RAISE EXCEPTION 'Supplier quotes is switched off for this company' USING ERRCODE = '42501', HINT = 'switch_off';
  END IF;
  RETURN v_org;
END
$$;
REVOKE ALL ON FUNCTION public.supplier_quotes_caller() FROM PUBLIC, anon, authenticated;

-- ---- Record (a person typed it from the supplier's quote) ---------------------------------------------------------------------------
-- p_lines: [{description: text, qty: "n", unit_price: "n"}] (1 to 50). Line nets are worked out here (qty x price, to the penny).
CREATE OR REPLACE FUNCTION public.record_supplier_quote(p_supplier UUID, p_supplier_name TEXT, p_supplier_ref TEXT, p_quote_date DATE, p_valid_until DATE,
                                                        p_lead_time_days INTEGER, p_need TEXT, p_job UUID, p_po UUID, p_lines JSONB,
                                                        p_filed_document UUID, p_inbound_email UUID, p_graph_attachment TEXT, p_request_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org   UUID := public.supplier_quotes_caller();
  v_uid   UUID := auth.uid();
  v_name  TEXT := nullif(btrim(regexp_replace(coalesce(p_supplier_name, ''), '[[:cntrl:]]+', ' ', 'g')), '');
  v_ref   TEXT := nullif(btrim(regexp_replace(coalesce(p_supplier_ref, ''), '[[:cntrl:]]+', ' ', 'g')), '');
  v_need  TEXT := nullif(btrim(regexp_replace(coalesce(p_need, ''), '[[:cntrl:]]+', ' ', 'g')), '');
  v_row   public.supplier_quotes;
  v_el    JSONB;
  v_desc  TEXT;
  v_valid JSONB := '[]'::JSONB;
  v_n     INTEGER := 0;
BEGIN
  IF p_request_id IS NULL THEN
    RAISE EXCEPTION 'A request id is needed' USING ERRCODE = '22023', HINT = 'request_reused';
  END IF;
  SELECT * INTO v_row FROM public.supplier_quotes q WHERE q.organization_id = v_org AND q.request_id = p_request_id;
  IF FOUND THEN
    IF lower(v_row.need) IS DISTINCT FROM lower(v_need) THEN
      RAISE EXCEPTION 'That request id was used for another quote' USING ERRCODE = '22023', HINT = 'request_reused';
    END IF;
    RETURN jsonb_build_object('supplier_quote_id', v_row.id, 'status', v_row.status, 'repeat', TRUE);
  END IF;
  IF p_supplier IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM public.suppliers s WHERE s.id = p_supplier AND s.organization_id = v_org) THEN
      RAISE EXCEPTION 'Supplier not found' USING ERRCODE = '22023', HINT = 'bad_supplier';
    END IF;
    v_name := coalesce(v_name, (SELECT nullif(btrim(s.name), '') FROM public.suppliers s WHERE s.id = p_supplier));
  END IF;
  IF v_name IS NULL OR char_length(v_name) > 200 THEN
    RAISE EXCEPTION 'Enter the supplier' USING ERRCODE = '22023', HINT = 'bad_supplier';
  END IF;
  IF v_ref IS NOT NULL AND char_length(v_ref) > 100 THEN
    RAISE EXCEPTION 'The supplier''s quote number is too long (100 characters at most)' USING ERRCODE = '22023', HINT = 'bad_ref';
  END IF;
  IF v_need IS NULL OR char_length(v_need) > 300 THEN
    RAISE EXCEPTION 'Say what the quote is for (300 characters at most)' USING ERRCODE = '22023', HINT = 'bad_need';
  END IF;
  IF p_quote_date IS NULL OR p_quote_date > current_date + 1 OR p_quote_date < current_date - 366
     OR (p_valid_until IS NOT NULL AND (p_valid_until < p_quote_date OR p_valid_until > p_quote_date + 366)) THEN
    RAISE EXCEPTION 'Check the dates' USING ERRCODE = '22023', HINT = 'bad_date';
  END IF;
  IF p_lead_time_days IS NOT NULL AND p_lead_time_days NOT BETWEEN 0 AND 365 THEN
    RAISE EXCEPTION 'Lead time is 0 to 365 days' USING ERRCODE = '22023', HINT = 'bad_lead_time';
  END IF;
  IF p_job IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.jobs j WHERE j.id = p_job AND j.organization_id = v_org) THEN
    RAISE EXCEPTION 'Job not found' USING ERRCODE = '22023', HINT = 'bad_job';
  END IF;
  IF p_po IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.purchase_orders p WHERE p.id = p_po AND p.organization_id = v_org) THEN
    RAISE EXCEPTION 'Purchase order not found' USING ERRCODE = '22023', HINT = 'bad_po';
  END IF;
  IF jsonb_typeof(coalesce(p_lines, 'null'::JSONB)) <> 'array' OR jsonb_array_length(p_lines) NOT BETWEEN 1 AND 50 THEN
    RAISE EXCEPTION '1 to 50 lines' USING ERRCODE = '22023', HINT = 'bad_lines';
  END IF;
  FOR v_el IN SELECT v.el FROM jsonb_array_elements(p_lines) AS v(el) LOOP
    v_desc := nullif(btrim(regexp_replace(coalesce(v_el ->> 'description', ''), '[[:cntrl:]]+', ' ', 'g')), '');
    IF jsonb_typeof(v_el) <> 'object' OR v_desc IS NULL OR char_length(v_desc) > 500 THEN
      RAISE EXCEPTION 'Each line needs a description (500 characters at most)' USING ERRCODE = '22023', HINT = 'bad_lines';
    END IF;
    IF coalesce(v_el ->> 'qty', '') !~ '^[0-9]{1,7}(\.[0-9]{1,3})?$' OR (v_el ->> 'qty')::NUMERIC <= 0 OR (v_el ->> 'qty')::NUMERIC > 1000000 THEN
      RAISE EXCEPTION 'Each quantity must be more than 0 (up to 3 decimal places)' USING ERRCODE = '22023', HINT = 'bad_qty';
    END IF;
    IF coalesce(v_el ->> 'unit_price', '') !~ '^[0-9]{1,8}(\.[0-9]{1,4})?$' OR (v_el ->> 'unit_price')::NUMERIC > 10000000 THEN
      RAISE EXCEPTION 'Each unit price must be 0 or more (up to 4 decimal places)' USING ERRCODE = '22023', HINT = 'bad_price';
    END IF;
    v_valid := v_valid || jsonb_build_array(jsonb_build_object('description', v_desc, 'qty', (v_el ->> 'qty')::NUMERIC, 'unit_price', (v_el ->> 'unit_price')::NUMERIC));
  END LOOP;
  IF p_filed_document IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.filed_documents f WHERE f.id = p_filed_document AND f.organization_id = v_org AND f.kind = 'supplier_quote') THEN
    RAISE EXCEPTION 'The file must be a filed supplier quote' USING ERRCODE = '22023', HINT = 'bad_file';
  END IF;
  IF p_inbound_email IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.inbound_emails e WHERE e.id = p_inbound_email AND e.organization_id = v_org) THEN
    RAISE EXCEPTION 'Unknown email' USING ERRCODE = '22023', HINT = 'bad_email';
  END IF;
  -- An email attachment (Track C's Graph id, text up to 1,024) is kept only with an email of this company (checked above). No key yet.
  IF p_graph_attachment IS NOT NULL AND (p_inbound_email IS NULL OR btrim(p_graph_attachment) = '' OR char_length(p_graph_attachment) > 1024) THEN
    RAISE EXCEPTION 'An email attachment needs its email and a Graph id of 1 to 1,024 characters' USING ERRCODE = '22023', HINT = 'bad_attachment';
  END IF;

  INSERT INTO public.supplier_quotes (organization_id, supplier_id, supplier_name, supplier_ref, quote_date, valid_until, lead_time_days, need, job_id,
                                      for_purchase_order_id, filed_document_id, inbound_email_id, graph_attachment_id, status, request_id, recorded_by)
  VALUES (v_org, p_supplier, v_name, v_ref, p_quote_date, p_valid_until, p_lead_time_days, v_need, p_job, p_po, p_filed_document, p_inbound_email,
          p_graph_attachment, 'open', p_request_id, v_uid)
  RETURNING * INTO v_row;
  FOR v_el IN SELECT v.el FROM jsonb_array_elements(v_valid) AS v(el) LOOP
    INSERT INTO public.supplier_quote_lines (organization_id, supplier_quote_id, line_no, description, qty, unit_price, net)
    VALUES (v_org, v_row.id, v_n, v_el ->> 'description', (v_el ->> 'qty')::NUMERIC, (v_el ->> 'unit_price')::NUMERIC,
            round((v_el ->> 'qty')::NUMERIC * (v_el ->> 'unit_price')::NUMERIC, 2));
    v_n := v_n + 1;
  END LOOP;
  INSERT INTO security_audit.audit_log (organization_id, actor_user_id, actor_email, action, entity_table, entity_id, new_data, metadata)
  VALUES (v_org, v_uid, nullif(auth.jwt() ->> 'email', ''), 'supplier_quote.record', 'supplier_quotes', v_row.id::TEXT,
          jsonb_build_object('status', v_row.status, 'job_id', p_job, 'for_purchase_order_id', p_po, 'lines', v_n, 'inbound_email_id', p_inbound_email),
          jsonb_build_object('source', 'supplier_quotes_function'));
  RETURN jsonb_build_object('supplier_quote_id', v_row.id, 'status', v_row.status, 'repeat', FALSE);
END
$$;
REVOKE ALL ON FUNCTION public.record_supplier_quote(UUID, TEXT, TEXT, DATE, DATE, INTEGER, TEXT, UUID, UUID, JSONB, UUID, UUID, TEXT, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_supplier_quote(UUID, TEXT, TEXT, DATE, DATE, INTEGER, TEXT, UUID, UUID, JSONB, UUID, UUID, TEXT, UUID) TO authenticated;

-- ---- Choose, link its PO, withdraw (a person) ---------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.choose_supplier_quote(p_quote UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org UUID := public.supplier_quotes_caller();
  v_uid UUID := auth.uid();
  v_row public.supplier_quotes;
BEGIN
  SELECT * INTO v_row FROM public.supplier_quotes q WHERE q.id = p_quote AND q.organization_id = v_org FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Supplier quote not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_row.status = 'chosen' THEN
    RETURN jsonb_build_object('supplier_quote_id', v_row.id, 'status', v_row.status, 'chosen_po_id', v_row.chosen_po_id, 'repeat', TRUE);
  END IF;
  IF v_row.status <> 'open' THEN
    RAISE EXCEPTION 'Only an open quote can be chosen' USING ERRCODE = '55000', HINT = 'wrong_state';
  END IF;
  UPDATE public.supplier_quotes SET status = 'chosen', chosen_by = v_uid, chosen_at = now() WHERE id = v_row.id RETURNING * INTO v_row;
  INSERT INTO security_audit.audit_log (organization_id, actor_user_id, actor_email, action, entity_table, entity_id, new_data, metadata)
  VALUES (v_org, v_uid, nullif(auth.jwt() ->> 'email', ''), 'supplier_quote.choose', 'supplier_quotes', v_row.id::TEXT,
          jsonb_build_object('status', v_row.status), jsonb_build_object('source', 'supplier_quotes_function'));
  RETURN jsonb_build_object('supplier_quote_id', v_row.id, 'status', v_row.status, 'chosen_po_id', v_row.chosen_po_id, 'repeat', FALSE);
END
$$;
REVOKE ALL ON FUNCTION public.choose_supplier_quote(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.choose_supplier_quote(UUID) TO authenticated;

-- The PO the app saved from this quote (today's path, as a draft). Chooses the quote too if it was still open. The same PO again is a repeat.
CREATE OR REPLACE FUNCTION public.link_supplier_quote_po(p_quote UUID, p_po UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org UUID := public.supplier_quotes_caller();
  v_uid UUID := auth.uid();
  v_row public.supplier_quotes;
BEGIN
  SELECT * INTO v_row FROM public.supplier_quotes q WHERE q.id = p_quote AND q.organization_id = v_org FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Supplier quote not found' USING ERRCODE = 'P0002';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.purchase_orders p WHERE p.id = p_po AND p.organization_id = v_org AND coalesce(p.status, '') <> 'cancelled') THEN
    RAISE EXCEPTION 'Purchase order not found' USING ERRCODE = '22023', HINT = 'bad_po';
  END IF;
  IF v_row.chosen_po_id IS NOT DISTINCT FROM p_po THEN
    RETURN jsonb_build_object('supplier_quote_id', v_row.id, 'status', v_row.status, 'chosen_po_id', v_row.chosen_po_id, 'repeat', TRUE);
  END IF;
  IF v_row.status = 'withdrawn' OR v_row.chosen_po_id IS NOT NULL THEN
    RAISE EXCEPTION 'This quote is withdrawn or already has its purchase order' USING ERRCODE = '55000', HINT = 'wrong_state';
  END IF;
  IF v_row.status = 'open' THEN
    UPDATE public.supplier_quotes SET status = 'chosen', chosen_by = v_uid, chosen_at = now(), chosen_po_id = p_po WHERE id = v_row.id RETURNING * INTO v_row;
  ELSE
    UPDATE public.supplier_quotes SET chosen_po_id = p_po WHERE id = v_row.id RETURNING * INTO v_row;
  END IF;
  INSERT INTO security_audit.audit_log (organization_id, actor_user_id, actor_email, action, entity_table, entity_id, new_data, metadata)
  VALUES (v_org, v_uid, nullif(auth.jwt() ->> 'email', ''), 'supplier_quote.link_po', 'supplier_quotes', v_row.id::TEXT,
          jsonb_build_object('status', v_row.status, 'chosen_po_id', p_po), jsonb_build_object('source', 'supplier_quotes_function'));
  RETURN jsonb_build_object('supplier_quote_id', v_row.id, 'status', v_row.status, 'chosen_po_id', v_row.chosen_po_id, 'repeat', FALSE);
END
$$;
REVOKE ALL ON FUNCTION public.link_supplier_quote_po(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.link_supplier_quote_po(UUID, UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.withdraw_supplier_quote(p_quote UUID, p_reason TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org    UUID := public.supplier_quotes_caller();
  v_uid    UUID := auth.uid();
  v_reason TEXT := nullif(btrim(regexp_replace(coalesce(p_reason, ''), '[[:cntrl:]]+', ' ', 'g')), '');
  v_row    public.supplier_quotes;
BEGIN
  IF v_reason IS NULL OR char_length(v_reason) NOT BETWEEN 3 AND 500 THEN
    RAISE EXCEPTION 'Say why it is withdrawn (3 to 500 characters)' USING ERRCODE = '22023', HINT = 'bad_reason';
  END IF;
  SELECT * INTO v_row FROM public.supplier_quotes q WHERE q.id = p_quote AND q.organization_id = v_org FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Supplier quote not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_row.status = 'withdrawn' OR v_row.chosen_po_id IS NOT NULL THEN
    RAISE EXCEPTION 'This quote is already withdrawn or has its purchase order' USING ERRCODE = '55000', HINT = 'wrong_state';
  END IF;
  UPDATE public.supplier_quotes SET status = 'withdrawn', withdrawn_by = v_uid, withdrawn_at = now(), withdraw_reason = v_reason WHERE id = v_row.id RETURNING * INTO v_row;
  INSERT INTO security_audit.audit_log (organization_id, actor_user_id, actor_email, action, entity_table, entity_id, new_data, metadata)
  VALUES (v_org, v_uid, nullif(auth.jwt() ->> 'email', ''), 'supplier_quote.withdraw', 'supplier_quotes', v_row.id::TEXT,
          jsonb_build_object('status', v_row.status), jsonb_build_object('source', 'supplier_quotes_function'));
  RETURN jsonb_build_object('supplier_quote_id', v_row.id, 'status', v_row.status);
END
$$;
REVOKE ALL ON FUNCTION public.withdraw_supplier_quote(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.withdraw_supplier_quote(UUID, TEXT) TO authenticated;

DO $check$
BEGIN
  IF to_regclass('public.supplier_quotes') IS NULL OR to_regclass('public.supplier_quote_lines') IS NULL
     OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.supplier_quotes'::regclass)
     OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.supplier_quote_lines'::regclass)
     OR (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename IN ('supplier_quotes', 'supplier_quote_lines')) <> 2
     OR has_table_privilege('authenticated', 'public.supplier_quotes', 'INSERT, UPDATE, DELETE, TRUNCATE')
     OR has_table_privilege('authenticated', 'public.supplier_quote_lines', 'INSERT, UPDATE, DELETE, TRUNCATE')
     OR has_table_privilege('anon', 'public.supplier_quotes', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE')
     OR has_table_privilege('anon', 'public.supplier_quote_lines', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE') THEN
    RAISE EXCEPTION 'p194 self-check failed: the supplier quote tables are not as written';
  END IF;
END
$check$;
COMMIT;
