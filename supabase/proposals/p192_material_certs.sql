-- p192 (proposed release 192, Track F): material certs on a purchase order line and its job, with the cert and heat/cast numbers suggested and
-- confirmed by a person for traceability. Design: docs/plans/SUPPLIER_SIDE.md.
-- PROPOSAL ONLY. Not applied to production or to any hosted database. Not yet rehearsed: supabase/proposals/p192_material_certs.rehearsal.md is the plan.
-- Rollback: supabase/proposals/p192_material_certs.rollback.sql (refuses while any material cert record exists).
--
-- WHAT IT IS: one row links a supplier's material certificate to the PO line it came with (index in purchase_orders.items, as p191) and,
--   optionally, the job it is for. The FILE itself lives where Tolra keeps files today: on the PO (document_attachments, 067) and in the job's
--   cert pack (job_files kind 'cert', 034), uploaded by the app the same way as today's Cert pack upload. This row only names them.
--   The cert number and heat/cast number are SUGGESTED by the app (plain text rules over the file name or the email subject, no AI) and stored
--   as suggestions; only confirm_material_cert, pressed by a person, stores the confirmed numbers (which batch traceability then searches).
--   A wrong record is REMOVED (state removed, with a reason); the files stay where they are.
-- INPUTS: none. OUTPUTS (all new):
--   public.material_certs                   one row per cert per PO line: links, suggestions, confirmed numbers, state, who and when.
--   public.material_certs_caller()          internal guard (also refuses while the company switch material-certs:on is off).
--   public.material_cert_number(text)       internal: a cert or heat number cleaned (trimmed, 1 to 60 of letters, digits, space / . - _), or NULL.
--   public.material_certs_guard()           trigger function: suggested -> confirmed -> removed (or suggested -> removed), nothing else changes.
--   public.record_material_cert(po, line, job, po_attachment, job_file, suggested_cert_no, suggested_heat_no, source, inbound_email, graph_attachment, request_id)
--   public.confirm_material_cert(cert, cert_no, heat_no)
--   public.remove_material_cert(cert, reason)
-- WHO: admin and office with the purchase-orders section (the people who read POs). Not workshop or viewer, not support, not read-only.
-- MUST NOT CHANGE: any existing table, column, policy, trigger, function or grant. jobs.heat_cast_no and jobs.material_cert_no are NOT written:
--   the worksheet fields stay hand-typed, and batch traceability reads both (owner question 3 in the design note).
-- NOTE for the data wipe: OPERATIONAL data, deleted before purchase_orders, jobs, document_attachments and job_files.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $needs$
BEGIN
  IF to_regclass('public.purchase_orders') IS NULL OR to_regclass('public.document_attachments') IS NULL OR to_regclass('public.job_files') IS NULL
     OR to_regclass('public.jobs') IS NULL OR to_regclass('public.inbound_emails') IS NULL OR to_regclass('public.organization_settings') IS NULL
     OR to_regprocedure('public.assert_privileged_aal()') IS NULL OR to_regprocedure('public.my_session()') IS NULL
     OR to_regprocedure('public.has_org_role(text[])') IS NULL OR to_regprocedure('public.section_allowed(text)') IS NULL
     OR to_regprocedure('public.enforce_same_org_parent()') IS NULL OR to_regprocedure('public.support_readonly_guard()') IS NULL
     OR to_regprocedure('public.require_admin_mfa_guard()') IS NULL THEN
    RAISE EXCEPTION 'p192 needs purchase_orders, document_attachments (067), job_files (034), jobs, inbound_emails (031) and the access helpers';
  END IF;
END
$needs$;

CREATE TABLE IF NOT EXISTS public.material_certs (
  id                           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id              UUID NOT NULL REFERENCES public.organizations(id),
  purchase_order_id            UUID NOT NULL REFERENCES public.purchase_orders(id) ON DELETE RESTRICT,
  po_line_index                INTEGER NOT NULL CONSTRAINT material_certs_line CHECK (po_line_index BETWEEN 0 AND 49),
  po_line_description          TEXT NOT NULL CONSTRAINT material_certs_line_description CHECK (char_length(po_line_description) BETWEEN 1 AND 500),
  job_id                       UUID REFERENCES public.jobs(id) ON DELETE RESTRICT,
  po_attachment_id             UUID REFERENCES public.document_attachments(id) ON DELETE SET NULL,
  job_file_id                  UUID REFERENCES public.job_files(id) ON DELETE SET NULL,
  inbound_email_id             UUID REFERENCES public.inbound_emails(id) ON DELETE SET NULL,
  -- Track C's attachment: its Microsoft Graph id (text, up to 1,024), kept only with an email of this company. No key yet: Track C's
  -- inbound_email_attachments is unique on (inbound_email_id, graph_attachment_id), and a later proposal adds that composite key.
  graph_attachment_id          TEXT CONSTRAINT material_certs_graph_attachment CHECK (graph_attachment_id IS NULL OR char_length(graph_attachment_id) BETWEEN 1 AND 1024),
  CONSTRAINT material_certs_attachment_with_email CHECK (graph_attachment_id IS NULL OR inbound_email_id IS NOT NULL),
  suggested_cert_no            TEXT CONSTRAINT material_certs_suggested_cert CHECK (suggested_cert_no IS NULL OR char_length(suggested_cert_no) BETWEEN 1 AND 60),
  suggested_heat_no            TEXT CONSTRAINT material_certs_suggested_heat CHECK (suggested_heat_no IS NULL OR char_length(suggested_heat_no) BETWEEN 1 AND 60),
  suggestion_source            TEXT NOT NULL CONSTRAINT material_certs_source CHECK (suggestion_source IN ('file_name', 'email_subject', 'none')),
  cert_no                      TEXT CONSTRAINT material_certs_cert CHECK (cert_no IS NULL OR char_length(cert_no) BETWEEN 1 AND 60),
  heat_no                      TEXT CONSTRAINT material_certs_heat CHECK (heat_no IS NULL OR char_length(heat_no) BETWEEN 1 AND 60),
  state                        TEXT NOT NULL CONSTRAINT material_certs_state CHECK (state IN ('suggested', 'confirmed', 'removed')),
  request_id                   UUID NOT NULL,
  recorded_by                  UUID NOT NULL,
  recorded_at                  TIMESTAMPTZ NOT NULL DEFAULT now(),
  confirmed_by                 UUID,
  confirmed_at                 TIMESTAMPTZ,
  removed_by                   UUID,
  removed_at                   TIMESTAMPTZ,
  remove_reason                TEXT CONSTRAINT material_certs_remove_reason CHECK (remove_reason IS NULL OR char_length(remove_reason) BETWEEN 3 AND 500),
  CONSTRAINT material_certs_request_unique UNIQUE (organization_id, request_id),
  CONSTRAINT material_certs_confirmed_fits CHECK ((confirmed_at IS NULL) = (confirmed_by IS NULL)
    AND (confirmed_at IS NULL OR cert_no IS NOT NULL OR heat_no IS NOT NULL)
    AND (confirmed_at IS NOT NULL OR (cert_no IS NULL AND heat_no IS NULL))),
  CONSTRAINT material_certs_removed_fits CHECK ((removed_at IS NULL) = (removed_by IS NULL) AND (removed_at IS NULL) = (remove_reason IS NULL)),
  CONSTRAINT material_certs_state_fits CHECK (
    (state = 'suggested' AND confirmed_at IS NULL AND removed_at IS NULL)
    OR (state = 'confirmed' AND confirmed_at IS NOT NULL AND removed_at IS NULL)
    OR (state = 'removed' AND removed_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_material_certs_po ON public.material_certs (purchase_order_id, po_line_index);
CREATE INDEX IF NOT EXISTS idx_material_certs_job ON public.material_certs (job_id) WHERE job_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_material_certs_heat ON public.material_certs (organization_id, lower(heat_no)) WHERE state = 'confirmed';

ALTER TABLE public.material_certs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.material_certs FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.material_certs TO authenticated;
DROP POLICY IF EXISTS "material_certs rbac select" ON public.material_certs;
CREATE POLICY "material_certs rbac select" ON public.material_certs FOR SELECT TO authenticated
  USING (organization_id = (SELECT public.current_user_organization_id()) AND (SELECT public.has_org_role(ARRAY['admin', 'office'])) AND (SELECT public.section_allowed('purchase-orders')));

DROP TRIGGER IF EXISTS zz_same_org_purchase_order_id ON public.material_certs;
CREATE TRIGGER zz_same_org_purchase_order_id BEFORE INSERT OR UPDATE ON public.material_certs
  FOR EACH ROW EXECUTE FUNCTION public.enforce_same_org_parent('purchase_orders', 'purchase_order_id');
DROP TRIGGER IF EXISTS zz_same_org_job_id ON public.material_certs;
CREATE TRIGGER zz_same_org_job_id BEFORE INSERT OR UPDATE ON public.material_certs
  FOR EACH ROW EXECUTE FUNCTION public.enforce_same_org_parent('jobs', 'job_id');
DROP TRIGGER IF EXISTS zz_same_org_po_attachment_id ON public.material_certs;
CREATE TRIGGER zz_same_org_po_attachment_id BEFORE INSERT OR UPDATE ON public.material_certs
  FOR EACH ROW EXECUTE FUNCTION public.enforce_same_org_parent('document_attachments', 'po_attachment_id');
DROP TRIGGER IF EXISTS zz_same_org_job_file_id ON public.material_certs;
CREATE TRIGGER zz_same_org_job_file_id BEFORE INSERT OR UPDATE ON public.material_certs
  FOR EACH ROW EXECUTE FUNCTION public.enforce_same_org_parent('job_files', 'job_file_id');
DROP TRIGGER IF EXISTS zz_same_org_inbound_email_id ON public.material_certs;
CREATE TRIGGER zz_same_org_inbound_email_id BEFORE INSERT OR UPDATE ON public.material_certs
  FOR EACH ROW EXECUTE FUNCTION public.enforce_same_org_parent('inbound_emails', 'inbound_email_id');
DROP TRIGGER IF EXISTS support_read_only ON public.material_certs;
CREATE TRIGGER support_read_only BEFORE INSERT OR UPDATE OR DELETE ON public.material_certs
  FOR EACH STATEMENT EXECUTE FUNCTION public.support_readonly_guard();
DROP TRIGGER IF EXISTS admin_mfa ON public.material_certs;
CREATE TRIGGER admin_mfa BEFORE INSERT OR UPDATE OR DELETE ON public.material_certs
  FOR EACH STATEMENT EXECUTE FUNCTION public.require_admin_mfa_guard();

-- ---- Forward-only guard (every role) ------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.material_certs_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_links CONSTANT TEXT[] := ARRAY['po_attachment_id', 'job_file_id', 'inbound_email_id', 'graph_attachment_id'];
  v_steps CONSTANT TEXT[] := ARRAY['state', 'cert_no', 'heat_no', 'confirmed_by', 'confirmed_at', 'removed_by', 'removed_at', 'remove_reason'];
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF coalesce(nullif(current_setting('role', TRUE), 'none'), session_user::TEXT) IN ('anon', 'authenticated') THEN
      RAISE EXCEPTION 'Material cert records cannot be deleted; remove it instead.' USING ERRCODE = '42501', HINT = 'append_only';
    END IF;
    RETURN OLD;
  END IF;
  -- The email went (inbound_email_id emptied by ON DELETE SET NULL): its Graph attachment id goes with it, so an attachment id is never
  -- kept without its email.
  IF NEW.inbound_email_id IS NULL THEN
    NEW.graph_attachment_id := NULL;
  END IF;
  IF (to_jsonb(NEW) - v_links - v_steps) = (to_jsonb(OLD) - v_links - v_steps)
     AND (NEW.po_attachment_id IS NOT DISTINCT FROM OLD.po_attachment_id OR NEW.po_attachment_id IS NULL)
     AND (NEW.job_file_id IS NOT DISTINCT FROM OLD.job_file_id OR NEW.job_file_id IS NULL)
     AND (NEW.inbound_email_id IS NOT DISTINCT FROM OLD.inbound_email_id OR NEW.inbound_email_id IS NULL)
     AND (NEW.graph_attachment_id IS NOT DISTINCT FROM OLD.graph_attachment_id OR (NEW.graph_attachment_id IS NULL AND NEW.inbound_email_id IS NULL))
     AND (
       -- only a link emptied (ON DELETE SET NULL)
       (to_jsonb(NEW) - v_links) = (to_jsonb(OLD) - v_links)
       -- suggested -> confirmed (numbers set once)
       OR (OLD.state = 'suggested' AND NEW.state = 'confirmed' AND NEW.removed_at IS NULL)
       -- suggested or confirmed -> removed (the confirmed numbers are kept)
       OR (OLD.state IN ('suggested', 'confirmed') AND NEW.state = 'removed' AND NEW.cert_no IS NOT DISTINCT FROM OLD.cert_no
           AND NEW.heat_no IS NOT DISTINCT FROM OLD.heat_no AND NEW.confirmed_at IS NOT DISTINCT FROM OLD.confirmed_at
           AND NEW.confirmed_by IS NOT DISTINCT FROM OLD.confirmed_by)) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'A material cert record only moves forward (suggested, confirmed, removed) and is never edited.' USING ERRCODE = '42501', HINT = 'append_only';
END
$$;
REVOKE ALL ON FUNCTION public.material_certs_guard() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS material_certs_guard ON public.material_certs;
CREATE TRIGGER material_certs_guard BEFORE UPDATE OR DELETE ON public.material_certs
  FOR EACH ROW EXECUTE FUNCTION public.material_certs_guard();

-- ---- Caller guard and the number cleaner (internal) ----------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.material_certs_caller()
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
  IF NOT coalesce((SELECT 'material-certs:on' = ANY (s.hidden_nav) FROM public.organization_settings s WHERE s.organization_id = v_org), FALSE) THEN
    RAISE EXCEPTION 'Material certs is switched off for this company' USING ERRCODE = '42501', HINT = 'switch_off';
  END IF;
  RETURN v_org;
END
$$;
REVOKE ALL ON FUNCTION public.material_certs_caller() FROM PUBLIC, anon, authenticated;

-- The same rule as lib/material-certs/suggest.ts cleanNumber: trimmed, inner spaces collapsed, 1 to 60 of letters, digits, space / . - _.
CREATE OR REPLACE FUNCTION public.material_cert_number(p_value TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT CASE WHEN v ~ '^[A-Za-z0-9][A-Za-z0-9 /._-]{0,59}$' THEN v ELSE NULL END
    FROM (SELECT nullif(btrim(regexp_replace(coalesce(p_value, ''), '\s+', ' ', 'g')), '') AS v) x
$$;
REVOKE ALL ON FUNCTION public.material_cert_number(TEXT) FROM PUBLIC, anon, authenticated;

-- ---- Record (suggested) -------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.record_material_cert(p_po UUID, p_line INTEGER, p_job UUID, p_po_attachment UUID, p_job_file UUID,
                                                       p_suggested_cert_no TEXT, p_suggested_heat_no TEXT, p_source TEXT,
                                                       p_inbound_email UUID, p_graph_attachment TEXT, p_request_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org   UUID := public.material_certs_caller();
  v_uid   UUID := auth.uid();
  v_po    public.purchase_orders%ROWTYPE;
  v_item  JSONB;
  v_row   public.material_certs;
BEGIN
  IF p_request_id IS NULL THEN
    RAISE EXCEPTION 'A request id is needed' USING ERRCODE = '22023', HINT = 'request_reused';
  END IF;
  SELECT * INTO v_row FROM public.material_certs m WHERE m.organization_id = v_org AND m.request_id = p_request_id;
  IF FOUND THEN
    -- The same press again: the same PO, line, job and files (a changed form is a new press with a new id, never this record).
    IF v_row.purchase_order_id IS DISTINCT FROM p_po OR v_row.po_line_index IS DISTINCT FROM p_line OR v_row.job_id IS DISTINCT FROM p_job
       OR v_row.po_attachment_id IS DISTINCT FROM p_po_attachment OR v_row.job_file_id IS DISTINCT FROM p_job_file THEN
      RAISE EXCEPTION 'That request id was used for another cert' USING ERRCODE = '22023', HINT = 'request_reused';
    END IF;
    RETURN jsonb_build_object('material_cert_id', v_row.id, 'state', v_row.state, 'repeat', TRUE);
  END IF;
  SELECT * INTO v_po FROM public.purchase_orders p WHERE p.id = p_po AND p.organization_id = v_org;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Purchase order not found' USING ERRCODE = 'P0002';
  END IF;
  IF coalesce(v_po.status, 'draft') IN ('draft', 'cancelled') THEN
    RAISE EXCEPTION 'A cert can only go on an issued purchase order' USING ERRCODE = '55000', HINT = 'po_not_issued';
  END IF;
  v_item := CASE WHEN jsonb_typeof(v_po.items) = 'array' AND p_line BETWEEN 0 AND 49 THEN v_po.items -> p_line END;
  IF v_item IS NULL OR nullif(btrim(coalesce(v_item ->> 'description', '')), '') IS NULL THEN
    RAISE EXCEPTION 'That line is not on this purchase order' USING ERRCODE = '22023', HINT = 'bad_line';
  END IF;
  IF p_job IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.jobs j WHERE j.id = p_job AND j.organization_id = v_org) THEN
    RAISE EXCEPTION 'Job not found' USING ERRCODE = '22023', HINT = 'bad_job';
  END IF;
  IF p_po_attachment IS NULL AND p_job_file IS NULL AND p_graph_attachment IS NULL THEN
    RAISE EXCEPTION 'Attach the cert file' USING ERRCODE = '22023', HINT = 'no_file';
  END IF;
  IF p_po_attachment IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.document_attachments a
                                                  WHERE a.id = p_po_attachment AND a.organization_id = v_org AND a.purchase_order_id = p_po) THEN
    RAISE EXCEPTION 'The cert file must be one of this purchase order''s files' USING ERRCODE = '22023', HINT = 'bad_attachment';
  END IF;
  IF p_job_file IS NOT NULL AND (p_job IS NULL OR NOT EXISTS (SELECT 1 FROM public.job_files f
                                  WHERE f.id = p_job_file AND f.organization_id = v_org AND f.job_id = p_job AND f.kind = 'cert')) THEN
    RAISE EXCEPTION 'The job file must be a cert in that job''s cert pack' USING ERRCODE = '22023', HINT = 'bad_job_file';
  END IF;
  IF p_inbound_email IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.inbound_emails e WHERE e.id = p_inbound_email AND e.organization_id = v_org) THEN
    RAISE EXCEPTION 'Unknown email' USING ERRCODE = '22023', HINT = 'bad_email';
  END IF;
  -- An email attachment (Track C's Graph id, text up to 1,024) is kept only with an email of this company (checked above). No key yet.
  IF p_graph_attachment IS NOT NULL AND (p_inbound_email IS NULL OR btrim(p_graph_attachment) = '' OR char_length(p_graph_attachment) > 1024) THEN
    RAISE EXCEPTION 'An email attachment needs its email and a Graph id of 1 to 1,024 characters' USING ERRCODE = '22023', HINT = 'bad_attachment';
  END IF;
  IF coalesce(p_source, '') NOT IN ('file_name', 'email_subject', 'none') THEN
    RAISE EXCEPTION 'Unknown suggestion source' USING ERRCODE = '22023', HINT = 'bad_source';
  END IF;

  INSERT INTO public.material_certs (organization_id, purchase_order_id, po_line_index, po_line_description, job_id, po_attachment_id, job_file_id,
                                     inbound_email_id, graph_attachment_id, suggested_cert_no, suggested_heat_no, suggestion_source, state,
                                     request_id, recorded_by)
  VALUES (v_org, p_po, p_line, left(btrim(v_item ->> 'description'), 500), p_job, p_po_attachment, p_job_file, p_inbound_email, p_graph_attachment,
          public.material_cert_number(p_suggested_cert_no), public.material_cert_number(p_suggested_heat_no), p_source, 'suggested', p_request_id, v_uid)
  RETURNING * INTO v_row;

  INSERT INTO security_audit.audit_log (organization_id, actor_user_id, actor_email, action, entity_table, entity_id, new_data, metadata)
  VALUES (v_org, v_uid, nullif(auth.jwt() ->> 'email', ''), 'material_cert.record', 'material_certs', v_row.id::TEXT,
          jsonb_build_object('purchase_order_id', p_po, 'po_line_index', p_line, 'job_id', p_job, 'state', v_row.state, 'inbound_email_id', p_inbound_email),
          jsonb_build_object('source', 'material_certs_function'));
  RETURN jsonb_build_object('material_cert_id', v_row.id, 'state', v_row.state, 'repeat', FALSE);
END
$$;
REVOKE ALL ON FUNCTION public.record_material_cert(UUID, INTEGER, UUID, UUID, UUID, TEXT, TEXT, TEXT, UUID, TEXT, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_material_cert(UUID, INTEGER, UUID, UUID, UUID, TEXT, TEXT, TEXT, UUID, TEXT, UUID) TO authenticated;

-- ---- Confirm (a person) --------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.confirm_material_cert(p_cert UUID, p_cert_no TEXT, p_heat_no TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org  UUID := public.material_certs_caller();
  v_uid  UUID := auth.uid();
  v_cert TEXT := public.material_cert_number(p_cert_no);
  v_heat TEXT := public.material_cert_number(p_heat_no);
  v_row  public.material_certs;
BEGIN
  IF (nullif(btrim(coalesce(p_cert_no, '')), '') IS NOT NULL AND v_cert IS NULL) OR (nullif(btrim(coalesce(p_heat_no, '')), '') IS NOT NULL AND v_heat IS NULL) THEN
    RAISE EXCEPTION 'A number may only use letters, digits, spaces and / . - _ (60 at most)' USING ERRCODE = '22023', HINT = 'bad_number';
  END IF;
  IF v_cert IS NULL AND v_heat IS NULL THEN
    RAISE EXCEPTION 'Enter the cert number or the heat/cast number' USING ERRCODE = '22023', HINT = 'no_number';
  END IF;
  SELECT * INTO v_row FROM public.material_certs m WHERE m.id = p_cert AND m.organization_id = v_org FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Material cert not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_row.state <> 'suggested' THEN
    RAISE EXCEPTION 'This cert is already confirmed or removed' USING ERRCODE = '55000', HINT = 'wrong_state';
  END IF;
  UPDATE public.material_certs SET state = 'confirmed', cert_no = v_cert, heat_no = v_heat, confirmed_by = v_uid, confirmed_at = now()
   WHERE id = v_row.id RETURNING * INTO v_row;
  INSERT INTO security_audit.audit_log (organization_id, actor_user_id, actor_email, action, entity_table, entity_id, new_data, metadata)
  VALUES (v_org, v_uid, nullif(auth.jwt() ->> 'email', ''), 'material_cert.confirm', 'material_certs', v_row.id::TEXT,
          jsonb_build_object('purchase_order_id', v_row.purchase_order_id, 'job_id', v_row.job_id, 'state', v_row.state,
                             'matches_suggestion', v_row.cert_no IS NOT DISTINCT FROM v_row.suggested_cert_no AND v_row.heat_no IS NOT DISTINCT FROM v_row.suggested_heat_no),
          jsonb_build_object('source', 'material_certs_function'));
  RETURN jsonb_build_object('material_cert_id', v_row.id, 'state', v_row.state, 'cert_no', v_row.cert_no, 'heat_no', v_row.heat_no);
END
$$;
REVOKE ALL ON FUNCTION public.confirm_material_cert(UUID, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.confirm_material_cert(UUID, TEXT, TEXT) TO authenticated;

-- ---- Remove (a mistake; files stay where they are) -----------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.remove_material_cert(p_cert UUID, p_reason TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org    UUID := public.material_certs_caller();
  v_uid    UUID := auth.uid();
  v_reason TEXT := nullif(btrim(regexp_replace(coalesce(p_reason, ''), '[[:cntrl:]]+', ' ', 'g')), '');
  v_row    public.material_certs;
BEGIN
  IF v_reason IS NULL OR char_length(v_reason) NOT BETWEEN 3 AND 500 THEN
    RAISE EXCEPTION 'Say why it is being removed (3 to 500 characters)' USING ERRCODE = '22023', HINT = 'bad_reason';
  END IF;
  SELECT * INTO v_row FROM public.material_certs m WHERE m.id = p_cert AND m.organization_id = v_org FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Material cert not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_row.state = 'removed' THEN
    RAISE EXCEPTION 'This cert is already removed' USING ERRCODE = '55000', HINT = 'wrong_state';
  END IF;
  UPDATE public.material_certs SET state = 'removed', removed_by = v_uid, removed_at = now(), remove_reason = v_reason WHERE id = v_row.id RETURNING * INTO v_row;
  INSERT INTO security_audit.audit_log (organization_id, actor_user_id, actor_email, action, entity_table, entity_id, new_data, metadata)
  VALUES (v_org, v_uid, nullif(auth.jwt() ->> 'email', ''), 'material_cert.remove', 'material_certs', v_row.id::TEXT,
          jsonb_build_object('purchase_order_id', v_row.purchase_order_id, 'job_id', v_row.job_id, 'state', v_row.state),
          jsonb_build_object('source', 'material_certs_function'));
  RETURN jsonb_build_object('material_cert_id', v_row.id, 'state', v_row.state);
END
$$;
REVOKE ALL ON FUNCTION public.remove_material_cert(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.remove_material_cert(UUID, TEXT) TO authenticated;

DO $check$
BEGIN
  IF to_regclass('public.material_certs') IS NULL
     OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.material_certs'::regclass)
     OR (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'material_certs') <> 1
     OR has_table_privilege('authenticated', 'public.material_certs', 'INSERT, UPDATE, DELETE, TRUNCATE')
     OR has_table_privilege('anon', 'public.material_certs', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE') THEN
    RAISE EXCEPTION 'p192 self-check failed: public.material_certs is not as written';
  END IF;
END
$check$;
COMMIT;
