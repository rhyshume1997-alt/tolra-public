-- p191 (proposed release 191, Track F reserved 191 to 196): goods in (GRN) against a purchase order, line by line, with partial receipts and the
-- supplier's delivery note filed to the PO. Design: docs/plans/SUPPLIER_SIDE.md.
-- PROPOSAL ONLY. Not applied to production or to any hosted database. Not yet rehearsed: supabase/proposals/p191_goods_in.rehearsal.md is the plan.
-- Rollback: supabase/proposals/p191_goods_in.rollback.sql (refuses while any goods receipt exists).
--
-- WHAT IT IS: a goods received note (GRN) books in some or all of an issued purchase order's lines. A PO line is named by its INDEX in the
--   existing purchase_orders.items JSONB array: an issued PO can't change its items (027/076/124 purchase_order_issue_lock), so the index is stable.
--   The line's description and ordered qty are copied onto the receipt line at the time. After each receipt the PO moves to partial_received, or to
--   received (with received_at) once every line has its ordered qty booked in. "Mark received" stays one click: receive_purchase_order_in_full
--   books in everything still outstanding as one GRN (a legacy lump-sum PO with no lines gets a GRN with no lines and moves to received).
--   A mistaken GRN is VOIDED (never edited or deleted): only the PO's latest GRN, and only while the PO status is still the one that GRN set.
--
-- INPUTS: none. OUTPUTS (all new):
--   public.goods_receipts                   one row per GRN: PO, GRN-0001 number, date, supplier DN ref, DN file (a PO file, 067), email ids, who/when.
--   public.goods_receipt_lines              one row per PO line booked in by a GRN: line index, description and ordered qty at the time, qty received.
--   public.goods_in_caller()                internal guard: the caller's company, or a refusal (also refuses while the company switch is off).
--   public.goods_receipts_guard()           trigger function: append-only header (only the void columns, and the two ON DELETE SET NULL links, change).
--   public.goods_receipt_lines_guard()      trigger function: lines never change; browser sessions never delete.
--   public.goods_in_line_qty(item)          internal: the ordered qty of a stored PO line (missing or unreadable counts as 1).
--   public.goods_in_receive(...)            internal worker shared by the two receive functions.
--   public.receive_purchase_order_lines(po, lines, received_on, supplier_dn_ref, dn_attachment, inbound_email, graph_attachment, accept_over, request_id)
--   public.receive_purchase_order_in_full(po, received_on, supplier_dn_ref, dn_attachment, inbound_email, graph_attachment, request_id)
--   public.void_goods_receipt(grn, reason)
-- ONE EXISTING TABLE'S ROWS ARE WRITTEN (said loudly): the receive and void functions UPDATE public.purchase_orders.status, received_at, updated_at
--   and updated_by of the one PO they act on. These are the progress columns purchase_order_issue_lock already leaves open after issue, and the
--   existing purchase_orders triggers (audit, supplier status, issue lock) run unchanged. No column, constraint, policy, trigger or grant of
--   purchase_orders (or any other existing table) is changed.
-- WHO: admin and office of the session's company (the people who read purchase orders today), with the purchase-orders section allowed. Not
--   workshop or viewer (they read no POs), not a support session, not read-only, second step passed (assert_privileged_aal).
-- SWITCH IN SQL: every writer refuses 42501 hint switch_off unless organization_settings.hidden_nav has 'goods-in:on' (as p180 / p182).
-- EMAIL LINKS: inbound_email_id is a real foreign key to inbound_emails (031, ON DELETE SET NULL). graph_attachment_id is Track C's
--   Microsoft Graph attachment id (TEXT, 1 to 1,024 characters, not a uuid), accepted only together with an email of this company
--   (bad_attachment otherwise). No foreign key yet: Track C's inbound_email_attachments is unique on (inbound_email_id, graph_attachment_id),
--   and a later proposal adds that composite key.
-- REFUSALS: 55000 with a hint for a wrong state (not_receivable, over_received, not_latest, po_changed, already_voided), 22023 for bad input
--   (bad_lines, bad_line, bad_qty, bad_date, bad_ref, bad_attachment, bad_email, bad_reason, request_reused), P0002 for an unknown PO or GRN.
-- AUDIT: one security_audit.audit_log row per receive and void, holding ids, numbers, states and quantities only (never the DN ref or a reason).
-- MUST NOT CHANGE: any existing table's structure, policy, trigger, function or grant. The app treats a missing table or function as
--   "not available yet" and the purchase order page then behaves exactly as today.
-- NOTE for the data wipe: both tables are OPERATIONAL data (organization_id) and are deleted before purchase_orders.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- ---- 0. Needs the PO tables, PO files (067), inbound mail (031) and the access helpers -------------------------------------------------
DO $needs$
BEGIN
  IF to_regclass('public.purchase_orders') IS NULL OR to_regclass('public.document_attachments') IS NULL OR to_regclass('public.inbound_emails') IS NULL
     OR to_regclass('public.organization_settings') IS NULL
     OR to_regprocedure('public.assert_privileged_aal()') IS NULL OR to_regprocedure('public.my_session()') IS NULL
     OR to_regprocedure('public.has_org_role(text[])') IS NULL OR to_regprocedure('public.section_allowed(text)') IS NULL
     OR to_regprocedure('public.enforce_same_org_parent()') IS NULL OR to_regprocedure('public.support_readonly_guard()') IS NULL
     OR to_regprocedure('public.require_admin_mfa_guard()') IS NULL THEN
    RAISE EXCEPTION 'p191 needs purchase_orders, document_attachments (067), inbound_emails (031), organization_settings and the access helpers';
  END IF;
END
$needs$;

-- ---- 1. The tables ------------------------------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.goods_receipts (
  id                           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id              UUID NOT NULL REFERENCES public.organizations(id),
  purchase_order_id            UUID NOT NULL REFERENCES public.purchase_orders(id) ON DELETE RESTRICT,
  grn_no                       TEXT NOT NULL CONSTRAINT goods_receipts_grn_no CHECK (grn_no ~ '^GRN-[0-9]{4,9}$'),
  received_on                  DATE NOT NULL,
  supplier_dn_ref              TEXT CONSTRAINT goods_receipts_dn_ref CHECK (supplier_dn_ref IS NULL OR char_length(supplier_dn_ref) BETWEEN 1 AND 100),
  supplier_dn_attachment_id    UUID REFERENCES public.document_attachments(id) ON DELETE SET NULL,
  inbound_email_id             UUID REFERENCES public.inbound_emails(id) ON DELETE SET NULL,
  -- Track C's attachment: its Microsoft Graph id (text, up to 1,024), kept only with an email of this company. No key yet: Track C's
  -- inbound_email_attachments is unique on (inbound_email_id, graph_attachment_id), and a later proposal adds that composite key.
  graph_attachment_id          TEXT CONSTRAINT goods_receipts_graph_attachment CHECK (graph_attachment_id IS NULL OR char_length(graph_attachment_id) BETWEEN 1 AND 1024),
  CONSTRAINT goods_receipts_attachment_with_email CHECK (graph_attachment_id IS NULL OR inbound_email_id IS NOT NULL),
  in_full                      BOOLEAN NOT NULL DEFAULT FALSE,
  over_delivery_accepted       BOOLEAN NOT NULL DEFAULT FALSE,
  po_status_before             TEXT NOT NULL CONSTRAINT goods_receipts_before CHECK (po_status_before IN ('issued', 'sent', 'confirmed', 'partial_received')),
  po_status_after              TEXT NOT NULL CONSTRAINT goods_receipts_after CHECK (po_status_after IN ('partial_received', 'received')),
  request_id                   UUID NOT NULL,
  -- Plain uuids, no foreign key: removing a login must never rewrite (or be blocked by) the record.
  received_by                  UUID NOT NULL,
  received_at                  TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  voided_at                    TIMESTAMPTZ,
  voided_by                    UUID,
  void_reason                  TEXT CONSTRAINT goods_receipts_void_reason CHECK (void_reason IS NULL OR char_length(void_reason) BETWEEN 3 AND 500),
  CONSTRAINT goods_receipts_grn_unique UNIQUE (organization_id, grn_no),
  CONSTRAINT goods_receipts_request_unique UNIQUE (organization_id, request_id),
  CONSTRAINT goods_receipts_void_fits CHECK ((voided_at IS NULL) = (voided_by IS NULL) AND (voided_at IS NULL) = (void_reason IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_goods_receipts_po ON public.goods_receipts (purchase_order_id, received_at);

CREATE TABLE IF NOT EXISTS public.goods_receipt_lines (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id    UUID NOT NULL REFERENCES public.organizations(id),
  goods_receipt_id   UUID NOT NULL REFERENCES public.goods_receipts(id) ON DELETE RESTRICT,
  purchase_order_id  UUID NOT NULL REFERENCES public.purchase_orders(id) ON DELETE RESTRICT,
  po_line_index      INTEGER NOT NULL CONSTRAINT goods_receipt_lines_index CHECK (po_line_index BETWEEN 0 AND 49),
  description        TEXT NOT NULL CONSTRAINT goods_receipt_lines_description CHECK (char_length(description) BETWEEN 1 AND 500),
  qty_ordered        NUMERIC(14,3) NOT NULL CONSTRAINT goods_receipt_lines_ordered CHECK (qty_ordered >= 0),
  qty_received       NUMERIC(14,3) NOT NULL CONSTRAINT goods_receipt_lines_received CHECK (qty_received > 0 AND qty_received <= 1000000),
  CONSTRAINT goods_receipt_lines_one_per_line UNIQUE (goods_receipt_id, po_line_index)
);
CREATE INDEX IF NOT EXISTS idx_goods_receipt_lines_po ON public.goods_receipt_lines (purchase_order_id, po_line_index);

-- ---- 2. Row security and grants (reads exactly as wide as a PO's files, 067) --------------------------------------------------------
ALTER TABLE public.goods_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.goods_receipt_lines ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.goods_receipts FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.goods_receipt_lines FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.goods_receipts TO authenticated;
GRANT SELECT ON public.goods_receipt_lines TO authenticated;
DROP POLICY IF EXISTS "goods_receipts rbac select" ON public.goods_receipts;
CREATE POLICY "goods_receipts rbac select" ON public.goods_receipts FOR SELECT TO authenticated
  USING (organization_id = (SELECT public.current_user_organization_id()) AND (SELECT public.has_org_role(ARRAY['admin', 'office'])) AND (SELECT public.section_allowed('purchase-orders')));
DROP POLICY IF EXISTS "goods_receipt_lines rbac select" ON public.goods_receipt_lines;
CREATE POLICY "goods_receipt_lines rbac select" ON public.goods_receipt_lines FOR SELECT TO authenticated
  USING (organization_id = (SELECT public.current_user_organization_id()) AND (SELECT public.has_org_role(ARRAY['admin', 'office'])) AND (SELECT public.section_allowed('purchase-orders')));

DROP TRIGGER IF EXISTS zz_same_org_purchase_order_id ON public.goods_receipts;
CREATE TRIGGER zz_same_org_purchase_order_id BEFORE INSERT OR UPDATE ON public.goods_receipts
  FOR EACH ROW EXECUTE FUNCTION public.enforce_same_org_parent('purchase_orders', 'purchase_order_id');
DROP TRIGGER IF EXISTS zz_same_org_supplier_dn_attachment_id ON public.goods_receipts;
CREATE TRIGGER zz_same_org_supplier_dn_attachment_id BEFORE INSERT OR UPDATE ON public.goods_receipts
  FOR EACH ROW EXECUTE FUNCTION public.enforce_same_org_parent('document_attachments', 'supplier_dn_attachment_id');
DROP TRIGGER IF EXISTS zz_same_org_inbound_email_id ON public.goods_receipts;
CREATE TRIGGER zz_same_org_inbound_email_id BEFORE INSERT OR UPDATE ON public.goods_receipts
  FOR EACH ROW EXECUTE FUNCTION public.enforce_same_org_parent('inbound_emails', 'inbound_email_id');
DROP TRIGGER IF EXISTS zz_same_org_goods_receipt_id ON public.goods_receipt_lines;
CREATE TRIGGER zz_same_org_goods_receipt_id BEFORE INSERT OR UPDATE ON public.goods_receipt_lines
  FOR EACH ROW EXECUTE FUNCTION public.enforce_same_org_parent('goods_receipts', 'goods_receipt_id');
DROP TRIGGER IF EXISTS zz_same_org_purchase_order_id ON public.goods_receipt_lines;
CREATE TRIGGER zz_same_org_purchase_order_id BEFORE INSERT OR UPDATE ON public.goods_receipt_lines
  FOR EACH ROW EXECUTE FUNCTION public.enforce_same_org_parent('purchase_orders', 'purchase_order_id');
DROP TRIGGER IF EXISTS support_read_only ON public.goods_receipts;
CREATE TRIGGER support_read_only BEFORE INSERT OR UPDATE OR DELETE ON public.goods_receipts
  FOR EACH STATEMENT EXECUTE FUNCTION public.support_readonly_guard();
DROP TRIGGER IF EXISTS support_read_only ON public.goods_receipt_lines;
CREATE TRIGGER support_read_only BEFORE INSERT OR UPDATE OR DELETE ON public.goods_receipt_lines
  FOR EACH STATEMENT EXECUTE FUNCTION public.support_readonly_guard();
DROP TRIGGER IF EXISTS admin_mfa ON public.goods_receipts;
CREATE TRIGGER admin_mfa BEFORE INSERT OR UPDATE OR DELETE ON public.goods_receipts
  FOR EACH STATEMENT EXECUTE FUNCTION public.require_admin_mfa_guard();
DROP TRIGGER IF EXISTS admin_mfa ON public.goods_receipt_lines;
CREATE TRIGGER admin_mfa BEFORE INSERT OR UPDATE OR DELETE ON public.goods_receipt_lines
  FOR EACH STATEMENT EXECUTE FUNCTION public.require_admin_mfa_guard();

-- ---- 3. Append-only guards (every role) ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.goods_receipts_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_open CONSTANT TEXT[] := ARRAY['voided_at', 'voided_by', 'void_reason', 'supplier_dn_attachment_id', 'inbound_email_id', 'graph_attachment_id'];
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- Browser sessions never delete a GRN. Removing a whole company (service role / owner) stays possible.
    IF coalesce(nullif(current_setting('role', TRUE), 'none'), session_user::TEXT) IN ('anon', 'authenticated') THEN
      RAISE EXCEPTION 'Goods receipts cannot be deleted; void it instead.' USING ERRCODE = '42501', HINT = 'append_only';
    END IF;
    RETURN OLD;
  END IF;
  -- The email went (inbound_email_id emptied by ON DELETE SET NULL): its Graph attachment id goes with it, so an attachment id is never
  -- kept without its email.
  IF NEW.inbound_email_id IS NULL THEN
    NEW.graph_attachment_id := NULL;
  END IF;
  -- UPDATE: everything recorded stays; a void is set once and never cleared; the two links may only be emptied (ON DELETE SET NULL).
  IF (to_jsonb(NEW) - v_open) = (to_jsonb(OLD) - v_open)
     AND (NEW.supplier_dn_attachment_id IS NOT DISTINCT FROM OLD.supplier_dn_attachment_id OR NEW.supplier_dn_attachment_id IS NULL)
     AND (NEW.inbound_email_id IS NOT DISTINCT FROM OLD.inbound_email_id OR NEW.inbound_email_id IS NULL)
     AND (NEW.graph_attachment_id IS NOT DISTINCT FROM OLD.graph_attachment_id OR (NEW.graph_attachment_id IS NULL AND NEW.inbound_email_id IS NULL))
     AND (OLD.voided_at IS NULL
          OR (NEW.voided_at = OLD.voided_at AND NEW.voided_by = OLD.voided_by AND NEW.void_reason = OLD.void_reason)) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'A goods receipt is never edited; void it and book in again.' USING ERRCODE = '42501', HINT = 'append_only';
END
$$;
REVOKE ALL ON FUNCTION public.goods_receipts_guard() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS goods_receipts_guard ON public.goods_receipts;
CREATE TRIGGER goods_receipts_guard BEFORE UPDATE OR DELETE ON public.goods_receipts
  FOR EACH ROW EXECUTE FUNCTION public.goods_receipts_guard();

CREATE OR REPLACE FUNCTION public.goods_receipt_lines_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF TG_OP = 'DELETE' AND coalesce(nullif(current_setting('role', TRUE), 'none'), session_user::TEXT) NOT IN ('anon', 'authenticated') THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'A goods receipt line is never edited or deleted.' USING ERRCODE = '42501', HINT = 'append_only';
END
$$;
REVOKE ALL ON FUNCTION public.goods_receipt_lines_guard() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS goods_receipt_lines_guard ON public.goods_receipt_lines;
CREATE TRIGGER goods_receipt_lines_guard BEFORE UPDATE OR DELETE ON public.goods_receipt_lines
  FOR EACH ROW EXECUTE FUNCTION public.goods_receipt_lines_guard();

-- ---- 4. Caller guard (internal) -----------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.goods_in_caller()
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
  IF NOT coalesce((SELECT 'goods-in:on' = ANY (s.hidden_nav) FROM public.organization_settings s WHERE s.organization_id = v_org), FALSE) THEN
    RAISE EXCEPTION 'Goods in is switched off for this company' USING ERRCODE = '42501', HINT = 'switch_off';
  END IF;
  RETURN v_org;
END
$$;
REVOKE ALL ON FUNCTION public.goods_in_caller() FROM PUBLIC, anon, authenticated;

-- ---- 5. The ordered qty of a stored PO line (internal) ---------------------------------------------------------------------------------
-- purchase_orders.items keeps qty as a JSON number (lib/purchase-order-lines.ts). A missing or unreadable qty counts as 1, as the PO form shows it.
CREATE OR REPLACE FUNCTION public.goods_in_line_qty(p_item JSONB)
RETURNS NUMERIC
LANGUAGE sql
IMMUTABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT CASE WHEN coalesce(p_item ->> 'qty', '') ~ '^[0-9]{1,10}(\.[0-9]{1,6})?$' THEN round((p_item ->> 'qty')::NUMERIC, 3) ELSE 1 END
$$;
REVOKE ALL ON FUNCTION public.goods_in_line_qty(JSONB) FROM PUBLIC, anon, authenticated;

-- ---- 6. The worker (internal): one GRN for the given lines, then the PO's status ----------------------------------------------------
-- p_lines: a JSON array of {"line": <index in purchase_orders.items>, "qty": <number>}, or NULL with p_in_full to book in everything outstanding.
CREATE OR REPLACE FUNCTION public.goods_in_receive(p_po UUID, p_lines JSONB, p_in_full BOOLEAN, p_received_on DATE, p_supplier_dn_ref TEXT,
                                                   p_dn_attachment UUID, p_inbound_email UUID, p_graph_attachment TEXT, p_accept_over BOOLEAN,
                                                   p_request_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org      UUID := public.goods_in_caller();
  v_uid      UUID := auth.uid();
  v_today    DATE := (now() AT TIME ZONE 'Europe/London')::DATE;
  v_on       DATE := coalesce(p_received_on, (now() AT TIME ZONE 'Europe/London')::DATE);
  v_ref      TEXT := nullif(btrim(regexp_replace(coalesce(p_supplier_dn_ref, ''), '[[:cntrl:]]+', ' ', 'g')), '');
  v_po       public.purchase_orders%ROWTYPE;
  v_items    JSONB;
  v_count    INTEGER;
  v_grn      public.goods_receipts;
  v_existing public.goods_receipts;
  v_wanted   JSONB := '[]'::JSONB;
  v_el       JSONB;
  v_idx      INTEGER;
  v_qty      NUMERIC;
  v_item     JSONB;
  v_ordered  NUMERIC;
  v_already  NUMERIC;
  v_over     BOOLEAN := FALSE;
  v_after    TEXT;
  v_next     INTEGER;
  v_lines    INTEGER := 0;
  v_seen     INTEGER[] := ARRAY[]::INTEGER[];
  v_valid    JSONB := '[]'::JSONB;
BEGIN
  IF p_request_id IS NULL THEN
    RAISE EXCEPTION 'A request id is needed' USING ERRCODE = '22023', HINT = 'request_reused';
  END IF;
  SELECT * INTO v_po FROM public.purchase_orders p WHERE p.id = p_po AND p.organization_id = v_org FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Purchase order not found' USING ERRCODE = 'P0002';
  END IF;
  -- The same request again (a double click or a retry): the GRN it made, nothing new.
  SELECT * INTO v_existing FROM public.goods_receipts g WHERE g.organization_id = v_org AND g.request_id = p_request_id;
  IF FOUND THEN
    IF v_existing.purchase_order_id IS DISTINCT FROM p_po THEN
      RAISE EXCEPTION 'That request id was used for another purchase order' USING ERRCODE = '22023', HINT = 'request_reused';
    END IF;
    RETURN jsonb_build_object('goods_receipt_id', v_existing.id, 'grn_no', v_existing.grn_no, 'po_status', v_existing.po_status_after, 'repeat', TRUE);
  END IF;
  IF coalesce(v_po.status, 'draft') NOT IN ('issued', 'sent', 'confirmed', 'partial_received') THEN
    RAISE EXCEPTION 'Only an issued purchase order that is not yet fully received can be booked in' USING ERRCODE = '55000', HINT = 'not_receivable';
  END IF;
  IF v_on > v_today OR v_on < v_today - 366 THEN
    RAISE EXCEPTION 'The received date must be today or within the last year' USING ERRCODE = '22023', HINT = 'bad_date';
  END IF;
  IF v_ref IS NOT NULL AND char_length(v_ref) > 100 THEN
    RAISE EXCEPTION 'The delivery note number is too long' USING ERRCODE = '22023', HINT = 'bad_ref';
  END IF;
  IF p_dn_attachment IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.document_attachments a
                                                  WHERE a.id = p_dn_attachment AND a.organization_id = v_org AND a.purchase_order_id = p_po) THEN
    RAISE EXCEPTION 'The delivery note file must be one of this purchase order''s files' USING ERRCODE = '22023', HINT = 'bad_attachment';
  END IF;
  IF p_inbound_email IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.inbound_emails e WHERE e.id = p_inbound_email AND e.organization_id = v_org) THEN
    RAISE EXCEPTION 'Unknown email' USING ERRCODE = '22023', HINT = 'bad_email';
  END IF;
  -- An email attachment (Track C's Graph id, text up to 1,024) is kept only with an email of this company (checked above). No key yet.
  IF p_graph_attachment IS NOT NULL AND (p_inbound_email IS NULL OR btrim(p_graph_attachment) = '' OR char_length(p_graph_attachment) > 1024) THEN
    RAISE EXCEPTION 'An email attachment needs its email and a Graph id of 1 to 1,024 characters' USING ERRCODE = '22023', HINT = 'bad_attachment';
  END IF;

  v_items := CASE WHEN jsonb_typeof(v_po.items) = 'array' THEN v_po.items ELSE '[]'::JSONB END;
  v_count := least(jsonb_array_length(v_items), 50);

  IF p_in_full THEN
    -- Everything still outstanding on every line that has a description.
    FOR v_idx IN 0 .. v_count - 1 LOOP
      v_item := v_items -> v_idx;
      CONTINUE WHEN nullif(btrim(coalesce(v_item ->> 'description', '')), '') IS NULL;
      v_ordered := public.goods_in_line_qty(v_item);
      SELECT coalesce(sum(l.qty_received), 0) INTO v_already
        FROM public.goods_receipt_lines l JOIN public.goods_receipts g ON g.id = l.goods_receipt_id
       WHERE l.purchase_order_id = p_po AND l.po_line_index = v_idx AND g.voided_at IS NULL;
      IF v_ordered - v_already > 0 THEN
        v_wanted := v_wanted || jsonb_build_object('line', v_idx, 'qty', round(v_ordered - v_already, 3));
      END IF;
    END LOOP;
  ELSE
    IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array' OR jsonb_array_length(p_lines) NOT BETWEEN 1 AND 50 THEN
      RAISE EXCEPTION 'Book in at least one line' USING ERRCODE = '22023', HINT = 'bad_lines';
    END IF;
    v_wanted := p_lines;
  END IF;

  -- Check every line first (nothing is written until all of them pass), keeping what will be stored.
  FOR v_el IN SELECT value FROM jsonb_array_elements(v_wanted) LOOP
    IF jsonb_typeof(v_el) <> 'object' OR coalesce(v_el ->> 'line', '') !~ '^[0-9]{1,2}$' THEN
      RAISE EXCEPTION 'A line is not one of this purchase order''s lines' USING ERRCODE = '22023', HINT = 'bad_line';
    END IF;
    v_idx := (v_el ->> 'line')::INTEGER;
    v_item := v_items -> v_idx;
    IF v_idx >= v_count OR v_item IS NULL OR nullif(btrim(coalesce(v_item ->> 'description', '')), '') IS NULL OR v_idx = ANY (v_seen) THEN
      RAISE EXCEPTION 'A line is not one of this purchase order''s lines' USING ERRCODE = '22023', HINT = 'bad_line';
    END IF;
    v_seen := v_seen || v_idx;
    IF coalesce(v_el ->> 'qty', '') !~ '^[0-9]{1,7}(\.[0-9]{1,3})?$' OR (v_el ->> 'qty')::NUMERIC <= 0 OR (v_el ->> 'qty')::NUMERIC > 1000000 THEN
      RAISE EXCEPTION 'Each quantity must be more than 0 (up to 3 decimal places)' USING ERRCODE = '22023', HINT = 'bad_qty';
    END IF;
    v_qty := (v_el ->> 'qty')::NUMERIC;
    v_ordered := public.goods_in_line_qty(v_item);
    SELECT coalesce(sum(l.qty_received), 0) INTO v_already
      FROM public.goods_receipt_lines l JOIN public.goods_receipts g ON g.id = l.goods_receipt_id
     WHERE l.purchase_order_id = p_po AND l.po_line_index = v_idx AND g.voided_at IS NULL;
    IF v_already + v_qty > v_ordered THEN
      IF NOT coalesce(p_accept_over, FALSE) THEN
        RAISE EXCEPTION 'More than ordered on line %: tick "accept over-delivery" to book it in', v_idx + 1 USING ERRCODE = '55000', HINT = 'over_received';
      END IF;
      v_over := TRUE;
    END IF;
    v_valid := v_valid || jsonb_build_object('line', v_idx, 'qty', v_qty, 'ordered', v_ordered, 'description', left(btrim(v_item ->> 'description'), 500));
  END LOOP;
  IF NOT coalesce(p_in_full, FALSE) AND jsonb_array_length(v_valid) = 0 THEN
    RAISE EXCEPTION 'Book in at least one line' USING ERRCODE = '22023', HINT = 'bad_lines';
  END IF;

  -- Fully received when every described line has its ordered qty booked in, counting this receipt (a PO with no lines: when booked in full).
  SELECT CASE WHEN bool_and(r.got >= r.ordered) IS NOT FALSE THEN 'received' ELSE 'partial_received' END INTO v_after
    FROM (SELECT public.goods_in_line_qty(i.item) AS ordered,
                 coalesce((SELECT sum(l.qty_received) FROM public.goods_receipt_lines l JOIN public.goods_receipts g ON g.id = l.goods_receipt_id
                            WHERE l.purchase_order_id = p_po AND l.po_line_index = (i.n - 1)::INTEGER AND g.voided_at IS NULL), 0)
                 + coalesce((SELECT sum((v.el ->> 'qty')::NUMERIC) FROM jsonb_array_elements(v_valid) AS v(el) WHERE (v.el ->> 'line')::INTEGER = (i.n - 1)::INTEGER), 0) AS got
            FROM jsonb_array_elements(v_items) WITH ORDINALITY AS i(item, n)
           WHERE i.n <= 50 AND nullif(btrim(coalesce(i.item ->> 'description', '')), '') IS NOT NULL) r;

  -- The GRN number: the company's next, under a per-company lock so two people never get the same one.
  PERFORM pg_advisory_xact_lock(hashtextextended('goods_receipts:' || v_org::TEXT, 0));
  SELECT coalesce(max(substring(g.grn_no FROM 5)::INTEGER), 0) + 1 INTO v_next FROM public.goods_receipts g WHERE g.organization_id = v_org;

  INSERT INTO public.goods_receipts (organization_id, purchase_order_id, grn_no, received_on, supplier_dn_ref, supplier_dn_attachment_id, inbound_email_id,
                                     graph_attachment_id, in_full, over_delivery_accepted, po_status_before, po_status_after, request_id, received_by)
  VALUES (v_org, p_po, 'GRN-' || lpad(v_next::TEXT, greatest(4, length(v_next::TEXT)), '0'), v_on, v_ref, p_dn_attachment, p_inbound_email, p_graph_attachment, coalesce(p_in_full, FALSE),
          v_over, v_po.status, v_after, p_request_id, v_uid)
  RETURNING * INTO v_grn;

  INSERT INTO public.goods_receipt_lines (organization_id, goods_receipt_id, purchase_order_id, po_line_index, description, qty_ordered, qty_received)
  SELECT v_org, v_grn.id, p_po, (v.el ->> 'line')::INTEGER, v.el ->> 'description', (v.el ->> 'ordered')::NUMERIC, (v.el ->> 'qty')::NUMERIC
    FROM jsonb_array_elements(v_valid) AS v(el);
  v_lines := jsonb_array_length(v_valid);

  UPDATE public.purchase_orders
     SET status = v_after,
         received_at = CASE WHEN v_after = 'received' THEN now() ELSE received_at END,
         updated_at = now(),
         updated_by = v_uid
   WHERE id = p_po;

  INSERT INTO security_audit.audit_log (organization_id, actor_user_id, actor_email, action, entity_table, entity_id, new_data, metadata)
  VALUES (v_org, v_uid, nullif(auth.jwt() ->> 'email', ''), CASE WHEN coalesce(p_in_full, FALSE) THEN 'goods_in.receive_in_full' ELSE 'goods_in.receive' END,
          'goods_receipts', v_grn.id::TEXT,
          jsonb_build_object('purchase_order_id', p_po, 'grn_no', v_grn.grn_no, 'lines', v_lines, 'po_status_before', v_po.status, 'po_status_after', v_after,
                             'over_delivery_accepted', v_over, 'inbound_email_id', p_inbound_email),
          jsonb_build_object('source', 'goods_in_function'));

  RETURN jsonb_build_object('goods_receipt_id', v_grn.id, 'grn_no', v_grn.grn_no, 'po_status', v_after, 'lines', v_lines, 'repeat', FALSE);
END
$$;
REVOKE ALL ON FUNCTION public.goods_in_receive(UUID, JSONB, BOOLEAN, DATE, TEXT, UUID, UUID, TEXT, BOOLEAN, UUID) FROM PUBLIC, anon, authenticated;

-- ---- 7. The two receive functions the browser calls ---------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.receive_purchase_order_lines(p_po UUID, p_lines JSONB, p_received_on DATE, p_supplier_dn_ref TEXT, p_dn_attachment UUID,
                                                              p_inbound_email UUID, p_graph_attachment TEXT, p_accept_over BOOLEAN, p_request_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  RETURN public.goods_in_receive(p_po, p_lines, FALSE, p_received_on, p_supplier_dn_ref, p_dn_attachment, p_inbound_email, p_graph_attachment,
                                 coalesce(p_accept_over, FALSE), p_request_id);
END
$$;
REVOKE ALL ON FUNCTION public.receive_purchase_order_lines(UUID, JSONB, DATE, TEXT, UUID, UUID, TEXT, BOOLEAN, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.receive_purchase_order_lines(UUID, JSONB, DATE, TEXT, UUID, UUID, TEXT, BOOLEAN, UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.receive_purchase_order_in_full(p_po UUID, p_received_on DATE, p_supplier_dn_ref TEXT, p_dn_attachment UUID,
                                                                p_inbound_email UUID, p_graph_attachment TEXT, p_request_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  RETURN public.goods_in_receive(p_po, NULL, TRUE, p_received_on, p_supplier_dn_ref, p_dn_attachment, p_inbound_email, p_graph_attachment, FALSE, p_request_id);
END
$$;
REVOKE ALL ON FUNCTION public.receive_purchase_order_in_full(UUID, DATE, TEXT, UUID, UUID, TEXT, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.receive_purchase_order_in_full(UUID, DATE, TEXT, UUID, UUID, TEXT, UUID) TO authenticated;

-- ---- 8. Void a mistaken GRN (the PO's latest only, while the PO still shows what it set) ---------------------------------------------
CREATE OR REPLACE FUNCTION public.void_goods_receipt(p_grn UUID, p_reason TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org    UUID := public.goods_in_caller();
  v_uid    UUID := auth.uid();
  v_reason TEXT := nullif(btrim(regexp_replace(coalesce(p_reason, ''), '[[:cntrl:]]+', ' ', 'g')), '');
  v_grn    public.goods_receipts;
  v_po     public.purchase_orders%ROWTYPE;
BEGIN
  IF v_reason IS NULL OR char_length(v_reason) NOT BETWEEN 3 AND 500 THEN
    RAISE EXCEPTION 'Say why it is being voided (3 to 500 characters)' USING ERRCODE = '22023', HINT = 'bad_reason';
  END IF;
  SELECT * INTO v_grn FROM public.goods_receipts g WHERE g.id = p_grn AND g.organization_id = v_org;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Goods receipt not found' USING ERRCODE = 'P0002';
  END IF;
  SELECT * INTO v_po FROM public.purchase_orders p WHERE p.id = v_grn.purchase_order_id AND p.organization_id = v_org FOR UPDATE;
  SELECT * INTO v_grn FROM public.goods_receipts g WHERE g.id = p_grn FOR UPDATE;
  IF v_grn.voided_at IS NOT NULL THEN
    RAISE EXCEPTION 'This goods receipt is already void' USING ERRCODE = '55000', HINT = 'already_voided';
  END IF;
  IF EXISTS (SELECT 1 FROM public.goods_receipts g WHERE g.purchase_order_id = v_grn.purchase_order_id AND g.voided_at IS NULL AND g.id <> v_grn.id
               AND (g.received_at, g.id) > (v_grn.received_at, v_grn.id)) THEN
    RAISE EXCEPTION 'Only the latest goods receipt on this purchase order can be voided' USING ERRCODE = '55000', HINT = 'not_latest';
  END IF;
  IF v_po.status IS DISTINCT FROM v_grn.po_status_after THEN
    RAISE EXCEPTION 'The purchase order has changed since this goods receipt' USING ERRCODE = '55000', HINT = 'po_changed';
  END IF;

  UPDATE public.goods_receipts SET voided_at = now(), voided_by = v_uid, void_reason = v_reason WHERE id = v_grn.id;
  UPDATE public.purchase_orders
     SET status = v_grn.po_status_before,
         received_at = CASE WHEN v_grn.po_status_after = 'received' THEN NULL ELSE received_at END,
         updated_at = now(),
         updated_by = v_uid
   WHERE id = v_grn.purchase_order_id;

  INSERT INTO security_audit.audit_log (organization_id, actor_user_id, actor_email, action, entity_table, entity_id, new_data, metadata)
  VALUES (v_org, v_uid, nullif(auth.jwt() ->> 'email', ''), 'goods_in.void', 'goods_receipts', v_grn.id::TEXT,
          jsonb_build_object('purchase_order_id', v_grn.purchase_order_id, 'grn_no', v_grn.grn_no, 'po_status_before', v_grn.po_status_after,
                             'po_status_after', v_grn.po_status_before),
          jsonb_build_object('source', 'goods_in_function'));

  RETURN jsonb_build_object('goods_receipt_id', v_grn.id, 'grn_no', v_grn.grn_no, 'po_status', v_grn.po_status_before);
END
$$;
REVOKE ALL ON FUNCTION public.void_goods_receipt(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.void_goods_receipt(UUID, TEXT) TO authenticated;

-- ---- 9. Self-check: the tables, one read policy each, no write grant to any API role -------------------------------------------------
DO $check$
BEGIN
  IF to_regclass('public.goods_receipts') IS NULL OR to_regclass('public.goods_receipt_lines') IS NULL
     OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.goods_receipts'::regclass)
     OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.goods_receipt_lines'::regclass)
     OR (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename IN ('goods_receipts', 'goods_receipt_lines')) <> 2
     OR has_table_privilege('authenticated', 'public.goods_receipts', 'INSERT, UPDATE, DELETE, TRUNCATE')
     OR has_table_privilege('authenticated', 'public.goods_receipt_lines', 'INSERT, UPDATE, DELETE, TRUNCATE')
     OR has_table_privilege('anon', 'public.goods_receipts', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE')
     OR has_table_privilege('anon', 'public.goods_receipt_lines', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE') THEN
    RAISE EXCEPTION 'p191 self-check failed: the goods receipt tables are not as written';
  END IF;
END
$check$;
COMMIT;
