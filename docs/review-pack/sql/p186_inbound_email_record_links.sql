-- p186 (proposed release 186): an e-mail linked to ANY record (Integrations, module 6; plan "email to invoice, never leave the app", Track A,
-- addendum c; Rhys said yes 7 Dec 2026). Owner: Rhys Hume. PROPOSAL ONLY. Not applied to production or anywhere hosted. Rehearsal record:
-- supabase/proposals/p186_inbound_email_record_links.rehearsal.md. Rollback: supabase/proposals/p186_inbound_email_record_links.rollback.sql (roll back p186 BEFORE p184).
-- Needs p184 (inbox_flow_on, inbound_emails.kind) and 031 / 125 applied first; refuses, changing nothing, if any is missing.
--
-- WHY: 125 and p184 can link an inbound e-mail to an RFQ, a quote, a purchase order or an invoice only (one column each). A complaint belongs
--   on the job and its NCR, a supplier's delivery note on the delivery note, a chaser on the customer's jobs: there is nowhere to put those
--   links. Every record page's "Emails" panel needs one place to read "the e-mails about this record" and one "Link an email..." action.
-- WHAT IT ADDS (nothing existing is changed or removed; 125's and p184's link columns stay as they are and the panel reads both):
--   a. public.inbound_email_record_links: one row per (e-mail, record). record_type is one of rfq, quote, invoice, purchase_order, job,
--      sales_order, delivery_note, credit_note, ncr (a job_rework row: the NCR register's record), customer, supplier; record_id is that
--      record's id. link_status 'manual' (a person linked it) or 'suggested' (the server suggested it; a person confirms or removes it).
--      Same company, enforced by the database itself on every insert and update (review #774 M1): the e-mail by 015's
--      enforce_same_org_parent, the record by inbound_email_record_same_org (it must exist in the row's company), whoever writes the row.
--      Read: admin or office of the company (as 031's inbound_emails). No browser role can write the table directly.
--   b. public.link_inbound_email_record(p_email, p_record_type, p_record_id): a person's "Link to..." (admin or office, second step first,
--      support refused, the record type's section not hidden, the company switch inbox-flow:on). A suggested link becomes manual. Audited.
--   c. public.unlink_inbound_email_record(p_link): a person removes a link (same checks). Audited.
--   d. public.suggest_inbound_email_record(p_org, p_email, p_record_type, p_record_id): service role only; adds a 'suggested' link (for
--      example a chaser to the customer's open jobs); never touches a manual link. A suggestion only: nothing acts on it.
-- NOT CHANGED: 031, 125, p184 (their columns, functions, policies and grants), any record table, any existing row. No e-mail is sent.
-- Idempotent (apply twice = same result), one transaction, self-checked at the end. INPUTS: the database. OUTPUTS: the table and functions.
BEGIN;
SET LOCAL lock_timeout = '5s'; -- CREATE TABLE ... REFERENCES inbound_emails locks it: a busy table fails the apply fast instead of queueing the inbox

-- ---- 0. Needs 031, 125 and p184 (refuses, changing nothing, otherwise) ---------------------------------------------------------------------
DO $needs$
BEGIN
  IF to_regclass('public.inbound_emails') IS NULL OR to_regclass('public.job_rework') IS NULL OR to_regclass('public.credit_notes') IS NULL
     OR to_regprocedure('public.inbox_flow_on(uuid)') IS NULL
     OR to_regprocedure('public.enforce_same_org_parent()') IS NULL OR to_regprocedure('public.assert_privileged_aal()') IS NULL
     OR to_regprocedure('public._session_membership()') IS NULL OR to_regprocedure('public.section_allowed(text)') IS NULL
     OR to_regprocedure('security_audit.log_named_event(uuid,text,text,text,jsonb)') IS NULL THEN
    RAISE EXCEPTION 'p186 needs 031, 125 and p184 applied first; nothing was changed';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'inbound_emails' AND column_name = 'kind') THEN
    RAISE EXCEPTION 'p186 needs p184 (inbound_emails.kind) applied first; nothing was changed';
  END IF;
END
$needs$;

-- ---- 1. The link table ------------------------------------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.inbound_email_record_links (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id  UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  inbound_email_id UUID NOT NULL REFERENCES public.inbound_emails(id) ON DELETE CASCADE,
  record_type      TEXT NOT NULL,
  record_id        UUID NOT NULL,
  link_status      TEXT NOT NULL DEFAULT 'manual',
  created_by       UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT inbound_email_record_links_type_check CHECK (record_type IN ('rfq', 'quote', 'invoice', 'purchase_order', 'job', 'sales_order',
    'delivery_note', 'credit_note', 'ncr', 'customer', 'supplier')),
  CONSTRAINT inbound_email_record_links_status_check CHECK (link_status IN ('manual', 'suggested')),
  CONSTRAINT inbound_email_record_links_unique UNIQUE (inbound_email_id, record_type, record_id)
);
CREATE INDEX IF NOT EXISTS idx_inbound_email_record_links_record ON public.inbound_email_record_links (organization_id, record_type, record_id);
CREATE INDEX IF NOT EXISTS idx_inbound_email_record_links_email ON public.inbound_email_record_links (inbound_email_id);

DROP TRIGGER IF EXISTS inbound_email_record_links_same_org_email ON public.inbound_email_record_links;
CREATE TRIGGER inbound_email_record_links_same_org_email BEFORE INSERT OR UPDATE OF inbound_email_id, organization_id ON public.inbound_email_record_links
  FOR EACH ROW EXECUTE FUNCTION public.enforce_same_org_parent('inbound_emails', 'inbound_email_id');

ALTER TABLE public.inbound_email_record_links ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "inbound_email_record_links rbac select" ON public.inbound_email_record_links;
CREATE POLICY "inbound_email_record_links rbac select" ON public.inbound_email_record_links FOR SELECT TO authenticated
  USING (organization_id = public.current_user_organization_id() AND public.has_org_role(ARRAY['admin', 'office']));
REVOKE ALL ON public.inbound_email_record_links FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.inbound_email_record_links TO authenticated;
GRANT ALL ON public.inbound_email_record_links TO service_role;

-- ---- 2. Record type -> its table and its section (one place) -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.inbound_email_record_target(p_record_type TEXT, OUT tbl TEXT, OUT section TEXT)
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog, public
AS $$
  SELECT t.tbl, t.section FROM (VALUES
    ('rfq', 'rfqs', 'rfq'), ('quote', 'quotes', 'quotes'), ('invoice', 'invoices', 'invoices'), ('credit_note', 'credit_notes', 'invoices'),
    ('purchase_order', 'purchase_orders', 'purchase-orders'), ('job', 'jobs', 'jobs'), ('ncr', 'job_rework', 'jobs'),
    ('sales_order', 'sales_orders', 'sales-orders'), ('delivery_note', 'delivery_notes', 'delivery-notes'), ('customer', 'customers', 'customers'),
    ('supplier', 'suppliers', 'suppliers')
  ) AS t(kind, tbl, section) WHERE t.kind = p_record_type
$$;
REVOKE ALL ON FUNCTION public.inbound_email_record_target(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.inbound_email_record_target(TEXT) TO authenticated, service_role;

-- True when the record exists in that company (the table name comes only from the fixed list above, never from the caller).
CREATE OR REPLACE FUNCTION public.inbound_email_record_exists(p_org UUID, p_record_type TEXT, p_record_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_tbl TEXT := (SELECT t.tbl FROM public.inbound_email_record_target(p_record_type) t);
  v_ok  BOOLEAN;
BEGIN
  IF v_tbl IS NULL OR p_org IS NULL OR p_record_id IS NULL THEN
    RETURN FALSE;
  END IF;
  EXECUTE format('SELECT EXISTS (SELECT 1 FROM public.%I r WHERE r.id = $1 AND r.organization_id = $2)', v_tbl) INTO v_ok USING p_record_id, p_org;
  RETURN coalesce(v_ok, FALSE);
END
$$;
REVOKE ALL ON FUNCTION public.inbound_email_record_exists(UUID, TEXT, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.inbound_email_record_exists(UUID, TEXT, UUID) TO service_role;

-- The record must be the row's own company's, whoever writes the row (a server path, a script, a bug): the database refuses otherwise.
CREATE OR REPLACE FUNCTION public.inbound_email_record_same_org()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NOT public.inbound_email_record_exists(NEW.organization_id, NEW.record_type, NEW.record_id) THEN
    RAISE EXCEPTION 'The linked record is not this company''s' USING ERRCODE = '23503', HINT = 'cross_org_record';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION public.inbound_email_record_same_org() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS inbound_email_record_links_same_org_record ON public.inbound_email_record_links;
CREATE TRIGGER inbound_email_record_links_same_org_record BEFORE INSERT OR UPDATE OF record_type, record_id, organization_id ON public.inbound_email_record_links
  FOR EACH ROW EXECUTE FUNCTION public.inbound_email_record_same_org();

-- ---- 3. A person links an e-mail to a record ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.link_inbound_email_record(p_email UUID, p_record_type TEXT, p_record_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org     UUID := public.current_user_organization_id();
  v_user    UUID := auth.uid();
  v_section TEXT := (SELECT t.section FROM public.inbound_email_record_target(p_record_type) t);
  v_link    UUID;
BEGIN
  PERFORM public.assert_privileged_aal();
  IF v_org IS NULL OR v_user IS NULL OR NOT public.has_org_role(ARRAY['admin', 'office']) THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  IF coalesce((SELECT s.is_support FROM public._session_membership() s LIMIT 1), FALSE) THEN
    RAISE EXCEPTION 'Support access can''t link e-mails.' USING ERRCODE = '42501', HINT = 'support_refused';
  END IF;
  IF NOT public.inbox_flow_on(v_org) THEN
    RAISE EXCEPTION 'The inbox flow is switched off for this company' USING ERRCODE = '42501', HINT = 'switch_off';
  END IF;
  IF p_email IS NULL OR p_record_id IS NULL OR v_section IS NULL THEN
    RAISE EXCEPTION 'Invalid link' USING ERRCODE = '22023';
  END IF;
  IF NOT public.section_allowed(v_section) THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.inbound_emails e WHERE e.id = p_email AND e.organization_id = v_org) THEN
    RAISE EXCEPTION 'E-mail not found' USING ERRCODE = 'P0002';
  END IF;
  IF NOT public.inbound_email_record_exists(v_org, p_record_type, p_record_id) THEN
    RAISE EXCEPTION 'Record not found' USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO public.inbound_email_record_links (organization_id, inbound_email_id, record_type, record_id, link_status, created_by)
  VALUES (v_org, p_email, p_record_type, p_record_id, 'manual', v_user)
  ON CONFLICT (inbound_email_id, record_type, record_id) DO UPDATE SET link_status = 'manual', updated_at = now()
  RETURNING id INTO v_link;

  PERFORM security_audit.log_named_event(v_org, 'LINK_INBOUND_EMAIL_RECORD', 'inbound_email_record_links', v_link::TEXT,
                                         jsonb_build_object('inbound_email_id', p_email, 'record_type', p_record_type, 'record_id', p_record_id));
  RETURN jsonb_build_object('link_id', v_link, 'link_status', 'manual');
END
$$;
REVOKE ALL ON FUNCTION public.link_inbound_email_record(UUID, TEXT, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.link_inbound_email_record(UUID, TEXT, UUID) TO authenticated;

-- ---- 4. A person removes a link ----------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.unlink_inbound_email_record(p_link UUID)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org  UUID := public.current_user_organization_id();
  v_row  public.inbound_email_record_links%ROWTYPE;
BEGIN
  PERFORM public.assert_privileged_aal();
  IF v_org IS NULL OR auth.uid() IS NULL OR NOT public.has_org_role(ARRAY['admin', 'office']) THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  IF coalesce((SELECT s.is_support FROM public._session_membership() s LIMIT 1), FALSE) THEN
    RAISE EXCEPTION 'Support access can''t unlink e-mails.' USING ERRCODE = '42501', HINT = 'support_refused';
  END IF;
  IF NOT public.inbox_flow_on(v_org) THEN
    RAISE EXCEPTION 'The inbox flow is switched off for this company' USING ERRCODE = '42501', HINT = 'switch_off';
  END IF;
  SELECT * INTO v_row FROM public.inbound_email_record_links l WHERE l.id = p_link AND l.organization_id = v_org FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Link not found' USING ERRCODE = 'P0002';
  END IF;
  IF NOT public.section_allowed((SELECT t.section FROM public.inbound_email_record_target(v_row.record_type) t)) THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  DELETE FROM public.inbound_email_record_links WHERE id = p_link;
  PERFORM security_audit.log_named_event(v_org, 'UNLINK_INBOUND_EMAIL_RECORD', 'inbound_email_record_links', p_link::TEXT,
                                         jsonb_build_object('inbound_email_id', v_row.inbound_email_id, 'record_type', v_row.record_type,
                                                            'record_id', v_row.record_id, 'link_status', v_row.link_status));
  RETURN jsonb_build_object('link_id', p_link, 'removed', TRUE);
END
$$;
REVOKE ALL ON FUNCTION public.unlink_inbound_email_record(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.unlink_inbound_email_record(UUID) TO authenticated;

-- ---- 5. The server suggests a link (never touches a person's link) -------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.suggest_inbound_email_record(p_org UUID, p_email UUID, p_record_type TEXT, p_record_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_link UUID;
BEGIN
  IF p_org IS NULL OR NOT public.inbox_flow_on(p_org) THEN
    RAISE EXCEPTION 'The inbox flow is switched off for this company' USING ERRCODE = '42501', HINT = 'switch_off';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.inbound_emails e WHERE e.id = p_email AND e.organization_id = p_org)
     OR NOT public.inbound_email_record_exists(p_org, p_record_type, p_record_id) THEN
    RAISE EXCEPTION 'E-mail or record not found' USING ERRCODE = 'P0002';
  END IF;
  INSERT INTO public.inbound_email_record_links (organization_id, inbound_email_id, record_type, record_id, link_status)
  VALUES (p_org, p_email, p_record_type, p_record_id, 'suggested')
  ON CONFLICT (inbound_email_id, record_type, record_id) DO NOTHING
  RETURNING id INTO v_link;
  RETURN jsonb_build_object('link_id', v_link, 'inserted', v_link IS NOT NULL);
END
$$;
REVOKE ALL ON FUNCTION public.suggest_inbound_email_record(UUID, UUID, TEXT, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.suggest_inbound_email_record(UUID, UUID, TEXT, UUID) TO service_role;

-- ---- 6. Self-check ---------------------------------------------------------------------------------------------------------------------------
DO $check$
BEGIN
  IF to_regclass('public.inbound_email_record_links') IS NULL
     OR to_regprocedure('public.link_inbound_email_record(uuid,text,uuid)') IS NULL
     OR to_regprocedure('public.unlink_inbound_email_record(uuid)') IS NULL
     OR to_regprocedure('public.suggest_inbound_email_record(uuid,uuid,text,uuid)') IS NULL
     OR to_regprocedure('public.inbound_email_record_exists(uuid,text,uuid)') IS NULL
     OR to_regprocedure('public.inbound_email_record_same_org()') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'inbound_email_record_links_same_org_record'
                    AND tgrelid = 'public.inbound_email_record_links'::regclass AND NOT tgisinternal) THEN
    RAISE EXCEPTION 'p186 self-check: an object is missing';
  END IF;
  IF has_function_privilege('authenticated', 'public.suggest_inbound_email_record(uuid,uuid,text,uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.inbound_email_record_exists(uuid,text,uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.link_inbound_email_record(uuid,text,uuid)', 'EXECUTE')
     OR has_table_privilege('authenticated', 'public.inbound_email_record_links', 'INSERT')
     OR has_table_privilege('authenticated', 'public.inbound_email_record_links', 'UPDATE')
     OR has_table_privilege('authenticated', 'public.inbound_email_record_links', 'DELETE') THEN
    RAISE EXCEPTION 'p186 self-check: a browser role can write links directly or run a server-only function';
  END IF;
  IF NOT (SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = 'public.inbound_email_record_links'::regclass) THEN
    RAISE EXCEPTION 'p186 self-check: row level security is off';
  END IF;
  IF (SELECT count(*) FROM (VALUES ('rfq'), ('quote'), ('invoice'), ('purchase_order'), ('job'), ('sales_order'), ('delivery_note'), ('credit_note'),
                                   ('ncr'), ('customer'), ('supplier')) v(k)
      WHERE (SELECT t.tbl FROM public.inbound_email_record_target(v.k) t) IS NULL) <> 0 THEN
    RAISE EXCEPTION 'p186 self-check: a record type has no table';
  END IF;
END
$check$;

COMMIT;
