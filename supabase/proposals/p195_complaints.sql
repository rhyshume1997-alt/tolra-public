-- p195 (proposed release 195, Track F): customer complaints and returns, each raising an NCR in the existing register. Design: docs/plans/SUPPLIER_SIDE.md.
-- PROPOSAL ONLY. Not applied to production or to any hosted database. Not yet rehearsed: supabase/proposals/p195_complaints.rehearsal.md is the plan.
-- Rollback: supabase/proposals/p195_complaints.rollback.sql (refuses while any complaint exists).
--
-- WHAT IT IS: a customer's complaint as a person recorded it from their email or call: the customer, when it came in, the job, invoice and
--   delivery note it is about (each from that customer), what is wrong, the qty affected and whether a return is wanted. "Raise NCR" adds a
--   Problem (reason quality) on the job through the existing report_job_problem (117), so it shows on the job and in the NCR register; the
--   Problem's id is kept here. "Close" ends the complaint with a note. Clearing the NCR stays where it is today (resolve_job_problem).
-- INPUTS: none. OUTPUTS (all new):
--   public.customer_complaints          the complaint as recorded, its NCR link, and who did what.
--   public.complaints_caller()          internal guard (also refuses while the company switch complaints:on is off).
--   public.customer_complaints_guard()  trigger function: forward-only (NCR raised once, closed once), never edited.
--   public.record_complaint(...), public.raise_complaint_ncr(complaint, job, request_id), public.close_complaint(complaint, note)
-- WHO: admin and office with the jobs section. Not workshop or viewer, not support, not read-only.
-- NEEDS: 117 (job_problems, report_job_problem) and p196 (filed documents) applied first.
-- MUST NOT CHANGE: any existing table, column, policy, trigger, function or grant. job_problems is written only by calling report_job_problem,
--   exactly as the Problem button does. Nothing is sent to the customer, and no credit, refund or price is made here. The audit rows carry ids,
--   states and flags, never what is wrong, names or notes.
-- NOTE for the data wipe: OPERATIONAL data, deleted before jobs, job_problems, invoices, delivery_notes, customers and filed_documents.

BEGIN;

DO $needs$
BEGIN
  IF to_regclass('public.jobs') IS NULL OR to_regclass('public.customers') IS NULL OR to_regclass('public.invoices') IS NULL
     OR to_regclass('public.delivery_notes') IS NULL OR to_regclass('public.inbound_emails') IS NULL OR to_regclass('public.organization_settings') IS NULL
     OR to_regclass('public.filed_documents') IS NULL OR to_regclass('public.job_problems') IS NULL
     OR to_regprocedure('public.report_job_problem(uuid, text, text, uuid)') IS NULL
     OR to_regprocedure('public.assert_privileged_aal()') IS NULL OR to_regprocedure('public.my_session()') IS NULL
     OR to_regprocedure('public.has_org_role(text[])') IS NULL OR to_regprocedure('public.section_allowed(text)') IS NULL
     OR to_regprocedure('public.enforce_same_org_parent()') IS NULL OR to_regprocedure('public.support_readonly_guard()') IS NULL
     OR to_regprocedure('public.require_admin_mfa_guard()') IS NULL THEN
    RAISE EXCEPTION 'p195 needs jobs, customers, invoices, delivery_notes, inbound_emails (031), 117 job problems, p196 filed documents and the access helpers';
  END IF;
END
$needs$;

CREATE TABLE IF NOT EXISTS public.customer_complaints (
  id                           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id              UUID NOT NULL REFERENCES public.organizations(id),
  customer_id                  UUID REFERENCES public.customers(id) ON DELETE SET NULL,
  customer_name                TEXT NOT NULL CONSTRAINT customer_complaints_customer CHECK (char_length(customer_name) BETWEEN 1 AND 200),
  received_on                  DATE NOT NULL,
  job_id                       UUID REFERENCES public.jobs(id) ON DELETE SET NULL,
  invoice_id                   UUID REFERENCES public.invoices(id) ON DELETE SET NULL,
  delivery_note_id             UUID REFERENCES public.delivery_notes(id) ON DELETE SET NULL,
  what_wrong                   TEXT NOT NULL CONSTRAINT customer_complaints_what CHECK (char_length(what_wrong) BETWEEN 3 AND 2000),
  qty_affected                 NUMERIC(14,3) CONSTRAINT customer_complaints_qty CHECK (qty_affected IS NULL OR (qty_affected > 0 AND qty_affected <= 1000000)),
  return_wanted                BOOLEAN NOT NULL,
  filed_document_id            UUID REFERENCES public.filed_documents(id) ON DELETE SET NULL,
  inbound_email_id             UUID REFERENCES public.inbound_emails(id) ON DELETE SET NULL,
  -- Track C's inbound_email_attachments (not on production yet): a plain uuid until a later proposal adds the key.
  inbound_email_attachment_id  UUID,
  status                       TEXT NOT NULL CONSTRAINT customer_complaints_status CHECK (status IN ('open', 'closed')),
  -- The Problem (117) raised for it. Emptied if the job (and so its Problem) is deleted; ncr_raised_at stays as the record that it was raised.
  ncr_problem_id               UUID REFERENCES public.job_problems(id) ON DELETE SET NULL,
  ncr_raised_by                UUID,
  ncr_raised_at                TIMESTAMPTZ,
  request_id                   UUID NOT NULL,
  recorded_by                  UUID NOT NULL,
  recorded_at                  TIMESTAMPTZ NOT NULL DEFAULT now(),
  closed_by                    UUID,
  closed_at                    TIMESTAMPTZ,
  close_note                   TEXT CONSTRAINT customer_complaints_close_note CHECK (close_note IS NULL OR char_length(close_note) BETWEEN 3 AND 500),
  CONSTRAINT customer_complaints_request_unique UNIQUE (organization_id, request_id),
  CONSTRAINT customer_complaints_who_fits CHECK ((ncr_raised_at IS NULL) = (ncr_raised_by IS NULL)
    AND (ncr_problem_id IS NULL OR ncr_raised_at IS NOT NULL)
    AND (closed_at IS NULL) = (closed_by IS NULL) AND (closed_at IS NULL) = (close_note IS NULL)),
  CONSTRAINT customer_complaints_status_fits CHECK ((status = 'open' AND closed_at IS NULL) OR (status = 'closed' AND closed_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_customer_complaints_open ON public.customer_complaints (organization_id, received_on DESC) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS idx_customer_complaints_job ON public.customer_complaints (job_id) WHERE job_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_customer_complaints_problem ON public.customer_complaints (ncr_problem_id) WHERE ncr_problem_id IS NOT NULL;

ALTER TABLE public.customer_complaints ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.customer_complaints FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.customer_complaints TO authenticated;
DROP POLICY IF EXISTS "customer_complaints rbac select" ON public.customer_complaints;
CREATE POLICY "customer_complaints rbac select" ON public.customer_complaints FOR SELECT TO authenticated
  USING (organization_id = (SELECT public.current_user_organization_id()) AND (SELECT public.has_org_role(ARRAY['admin', 'office'])) AND (SELECT public.section_allowed('jobs')));

DROP TRIGGER IF EXISTS zz_same_org_customer_id ON public.customer_complaints;
CREATE TRIGGER zz_same_org_customer_id BEFORE INSERT OR UPDATE ON public.customer_complaints
  FOR EACH ROW EXECUTE FUNCTION public.enforce_same_org_parent('customers', 'customer_id');
DROP TRIGGER IF EXISTS zz_same_org_job_id ON public.customer_complaints;
CREATE TRIGGER zz_same_org_job_id BEFORE INSERT OR UPDATE ON public.customer_complaints
  FOR EACH ROW EXECUTE FUNCTION public.enforce_same_org_parent('jobs', 'job_id');
DROP TRIGGER IF EXISTS zz_same_org_invoice_id ON public.customer_complaints;
CREATE TRIGGER zz_same_org_invoice_id BEFORE INSERT OR UPDATE ON public.customer_complaints
  FOR EACH ROW EXECUTE FUNCTION public.enforce_same_org_parent('invoices', 'invoice_id');
DROP TRIGGER IF EXISTS zz_same_org_delivery_note_id ON public.customer_complaints;
CREATE TRIGGER zz_same_org_delivery_note_id BEFORE INSERT OR UPDATE ON public.customer_complaints
  FOR EACH ROW EXECUTE FUNCTION public.enforce_same_org_parent('delivery_notes', 'delivery_note_id');
DROP TRIGGER IF EXISTS zz_same_org_filed_document_id ON public.customer_complaints;
CREATE TRIGGER zz_same_org_filed_document_id BEFORE INSERT OR UPDATE ON public.customer_complaints
  FOR EACH ROW EXECUTE FUNCTION public.enforce_same_org_parent('filed_documents', 'filed_document_id');
DROP TRIGGER IF EXISTS zz_same_org_inbound_email_id ON public.customer_complaints;
CREATE TRIGGER zz_same_org_inbound_email_id BEFORE INSERT OR UPDATE ON public.customer_complaints
  FOR EACH ROW EXECUTE FUNCTION public.enforce_same_org_parent('inbound_emails', 'inbound_email_id');
DROP TRIGGER IF EXISTS zz_same_org_ncr_problem_id ON public.customer_complaints;
CREATE TRIGGER zz_same_org_ncr_problem_id BEFORE INSERT OR UPDATE ON public.customer_complaints
  FOR EACH ROW EXECUTE FUNCTION public.enforce_same_org_parent('job_problems', 'ncr_problem_id');
DROP TRIGGER IF EXISTS support_read_only ON public.customer_complaints;
CREATE TRIGGER support_read_only BEFORE INSERT OR UPDATE OR DELETE ON public.customer_complaints
  FOR EACH STATEMENT EXECUTE FUNCTION public.support_readonly_guard();
DROP TRIGGER IF EXISTS admin_mfa ON public.customer_complaints;
CREATE TRIGGER admin_mfa BEFORE INSERT OR UPDATE OR DELETE ON public.customer_complaints
  FOR EACH STATEMENT EXECUTE FUNCTION public.require_admin_mfa_guard();

-- ---- Forward-only guard (every role) ------------------------------------------------------------------------------------------------
-- Allowed: a link emptied (ON DELETE SET NULL); the NCR raised once (it may set the job then, if none was picked); closed once.
CREATE OR REPLACE FUNCTION public.customer_complaints_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_links CONSTANT TEXT[] := ARRAY['customer_id', 'job_id', 'invoice_id', 'delivery_note_id', 'filed_document_id', 'inbound_email_id', 'ncr_problem_id'];
  v_steps CONSTANT TEXT[] := ARRAY['status', 'ncr_raised_by', 'ncr_raised_at', 'closed_by', 'closed_at', 'close_note'];
  v_ncr   BOOLEAN;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF coalesce(nullif(current_setting('role', TRUE), 'none'), session_user::TEXT) IN ('anon', 'authenticated') THEN
      RAISE EXCEPTION 'Complaints cannot be deleted; close it instead.' USING ERRCODE = '42501', HINT = 'append_only';
    END IF;
    RETURN OLD;
  END IF;
  v_ncr := OLD.ncr_raised_at IS NULL AND NEW.ncr_raised_at IS NOT NULL;
  IF (to_jsonb(NEW) - v_links - v_steps) = (to_jsonb(OLD) - v_links - v_steps)
     AND (NEW.customer_id IS NOT DISTINCT FROM OLD.customer_id OR NEW.customer_id IS NULL)
     AND (NEW.invoice_id IS NOT DISTINCT FROM OLD.invoice_id OR NEW.invoice_id IS NULL)
     AND (NEW.delivery_note_id IS NOT DISTINCT FROM OLD.delivery_note_id OR NEW.delivery_note_id IS NULL)
     AND (NEW.filed_document_id IS NOT DISTINCT FROM OLD.filed_document_id OR NEW.filed_document_id IS NULL)
     AND (NEW.inbound_email_id IS NOT DISTINCT FROM OLD.inbound_email_id OR NEW.inbound_email_id IS NULL)
     AND (NEW.job_id IS NOT DISTINCT FROM OLD.job_id OR NEW.job_id IS NULL OR (v_ncr AND OLD.job_id IS NULL))
     AND (NEW.ncr_problem_id IS NOT DISTINCT FROM OLD.ncr_problem_id OR NEW.ncr_problem_id IS NULL OR (v_ncr AND OLD.ncr_problem_id IS NULL))
     AND (
       -- no step taken (only links emptied)
       (to_jsonb(NEW) - v_links) = (to_jsonb(OLD) - v_links)
       -- the NCR raised (once, on an open complaint, with its Problem)
       OR (v_ncr AND NEW.ncr_raised_by IS NOT NULL AND NEW.ncr_problem_id IS NOT NULL AND OLD.status = 'open' AND NEW.status = 'open'
           AND NEW.closed_at IS NULL AND OLD.closed_at IS NULL)
       -- closed (once)
       OR (OLD.status = 'open' AND NEW.status = 'closed' AND NEW.ncr_raised_at IS NOT DISTINCT FROM OLD.ncr_raised_at
           AND NEW.ncr_raised_by IS NOT DISTINCT FROM OLD.ncr_raised_by)) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'A complaint only moves forward (NCR raised, closed) and is never edited.' USING ERRCODE = '42501', HINT = 'append_only';
END
$$;
REVOKE ALL ON FUNCTION public.customer_complaints_guard() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS customer_complaints_guard ON public.customer_complaints;
CREATE TRIGGER customer_complaints_guard BEFORE UPDATE OR DELETE ON public.customer_complaints
  FOR EACH ROW EXECUTE FUNCTION public.customer_complaints_guard();

-- ---- Caller guard (internal) --------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.complaints_caller()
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
  IF auth.uid() IS NULL OR v_org IS NULL OR NOT public.has_org_role(ARRAY['admin', 'office']) OR NOT public.section_allowed('jobs')
     OR coalesce((v_session ->> 'support')::BOOLEAN, FALSE) OR coalesce((v_session ->> 'read_only')::BOOLEAN, FALSE) THEN
    RAISE EXCEPTION 'Not permitted' USING ERRCODE = '42501';
  END IF;
  IF NOT coalesce((SELECT 'complaints:on' = ANY (s.hidden_nav) FROM public.organization_settings s WHERE s.organization_id = v_org), FALSE) THEN
    RAISE EXCEPTION 'Complaints is switched off for this company' USING ERRCODE = '42501', HINT = 'switch_off';
  END IF;
  RETURN v_org;
END
$$;
REVOKE ALL ON FUNCTION public.complaints_caller() FROM PUBLIC, anon, authenticated;

-- ---- Record (a person, from the customer's email or call) ---------------------------------------------------------------------------
-- A job, invoice or delivery note must belong to the company and must not name a different customer (matched on the customer's name, or on
-- the delivery note's customer id).
CREATE OR REPLACE FUNCTION public.record_complaint(p_customer UUID, p_customer_name TEXT, p_received_on DATE, p_job UUID, p_invoice UUID,
                                                   p_delivery_note UUID, p_what_wrong TEXT, p_qty NUMERIC, p_return_wanted BOOLEAN,
                                                   p_filed_document UUID, p_inbound_email UUID, p_inbound_attachment UUID, p_request_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org  UUID := public.complaints_caller();
  v_uid  UUID := auth.uid();
  v_name TEXT := nullif(btrim(regexp_replace(coalesce(p_customer_name, ''), '[[:cntrl:]]+', ' ', 'g')), '');
  v_what TEXT := nullif(btrim(regexp_replace(coalesce(p_what_wrong, ''), '[[:cntrl:]]+', ' ', 'g')), '');
  v_row  public.customer_complaints;
BEGIN
  IF p_request_id IS NULL THEN
    RAISE EXCEPTION 'A request id is needed' USING ERRCODE = '22023', HINT = 'request_reused';
  END IF;
  SELECT * INTO v_row FROM public.customer_complaints c WHERE c.organization_id = v_org AND c.request_id = p_request_id;
  IF FOUND THEN
    IF v_row.what_wrong IS DISTINCT FROM v_what THEN
      RAISE EXCEPTION 'That request id was used for another complaint' USING ERRCODE = '22023', HINT = 'request_reused';
    END IF;
    RETURN jsonb_build_object('complaint_id', v_row.id, 'status', v_row.status, 'repeat', TRUE);
  END IF;
  IF p_customer IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM public.customers c WHERE c.id = p_customer AND c.organization_id = v_org) THEN
      RAISE EXCEPTION 'Customer not found' USING ERRCODE = '22023', HINT = 'bad_customer';
    END IF;
    v_name := coalesce(v_name, (SELECT nullif(btrim(c.name), '') FROM public.customers c WHERE c.id = p_customer));
  END IF;
  IF v_name IS NULL OR char_length(v_name) > 200 THEN
    RAISE EXCEPTION 'Enter the customer' USING ERRCODE = '22023', HINT = 'bad_customer';
  END IF;
  IF p_received_on IS NULL OR p_received_on > current_date + 1 OR p_received_on < current_date - 366 THEN
    RAISE EXCEPTION 'Check the date it came in' USING ERRCODE = '22023', HINT = 'bad_date';
  END IF;
  IF p_job IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.jobs j WHERE j.id = p_job AND j.organization_id = v_org
                                         AND (j.customer IS NULL OR lower(btrim(j.customer)) = lower(v_name))) THEN
    RAISE EXCEPTION 'That job was not found for this customer' USING ERRCODE = '22023', HINT = 'bad_job';
  END IF;
  IF p_invoice IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.invoices i WHERE i.id = p_invoice AND i.organization_id = v_org
                                             AND (i.customer IS NULL OR lower(btrim(i.customer)) = lower(v_name))) THEN
    RAISE EXCEPTION 'That invoice was not found for this customer' USING ERRCODE = '22023', HINT = 'bad_invoice';
  END IF;
  IF p_delivery_note IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.delivery_notes d WHERE d.id = p_delivery_note AND d.organization_id = v_org
                                                   AND ((p_customer IS NOT NULL AND d.customer_id = p_customer) OR d.customer IS NULL
                                                        OR lower(btrim(d.customer)) = lower(v_name))) THEN
    RAISE EXCEPTION 'That delivery note was not found for this customer' USING ERRCODE = '22023', HINT = 'bad_delivery_note';
  END IF;
  IF v_what IS NULL OR char_length(v_what) NOT BETWEEN 3 AND 2000 THEN
    RAISE EXCEPTION 'Say what is wrong (3 to 2000 characters)' USING ERRCODE = '22023', HINT = 'bad_what';
  END IF;
  IF p_qty IS NOT NULL AND (p_qty <= 0 OR p_qty > 1000000 OR p_qty <> round(p_qty, 3)) THEN
    RAISE EXCEPTION 'The qty must be more than 0 (up to 3 decimal places)' USING ERRCODE = '22023', HINT = 'bad_qty';
  END IF;
  IF p_return_wanted IS NULL THEN
    RAISE EXCEPTION 'Say whether a return is wanted' USING ERRCODE = '22023', HINT = 'bad_return';
  END IF;
  IF p_filed_document IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.filed_documents f WHERE f.id = p_filed_document AND f.organization_id = v_org AND f.kind = 'complaint') THEN
    RAISE EXCEPTION 'The file must be a filed complaint document' USING ERRCODE = '22023', HINT = 'bad_file';
  END IF;
  IF p_inbound_email IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.inbound_emails e WHERE e.id = p_inbound_email AND e.organization_id = v_org) THEN
    RAISE EXCEPTION 'Unknown email' USING ERRCODE = '22023', HINT = 'bad_email';
  END IF;
  INSERT INTO public.customer_complaints (organization_id, customer_id, customer_name, received_on, job_id, invoice_id, delivery_note_id, what_wrong,
                                          qty_affected, return_wanted, filed_document_id, inbound_email_id, inbound_email_attachment_id, status,
                                          request_id, recorded_by)
  VALUES (v_org, p_customer, v_name, p_received_on, p_job, p_invoice, p_delivery_note, v_what, p_qty, p_return_wanted, p_filed_document,
          p_inbound_email, p_inbound_attachment, 'open', p_request_id, v_uid)
  RETURNING * INTO v_row;
  INSERT INTO security_audit.audit_log (organization_id, actor_user_id, actor_email, action, entity_table, entity_id, new_data, metadata)
  VALUES (v_org, v_uid, nullif(auth.jwt() ->> 'email', ''), 'complaint.record', 'customer_complaints', v_row.id::TEXT,
          jsonb_build_object('status', v_row.status, 'job_id', p_job, 'invoice_id', p_invoice, 'delivery_note_id', p_delivery_note,
                             'return_wanted', p_return_wanted, 'inbound_email_id', p_inbound_email),
          jsonb_build_object('source', 'complaints_function'));
  RETURN jsonb_build_object('complaint_id', v_row.id, 'status', v_row.status, 'repeat', FALSE);
END
$$;
REVOKE ALL ON FUNCTION public.record_complaint(UUID, TEXT, DATE, UUID, UUID, UUID, TEXT, NUMERIC, BOOLEAN, UUID, UUID, UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_complaint(UUID, TEXT, DATE, UUID, UUID, UUID, TEXT, NUMERIC, BOOLEAN, UUID, UUID, UUID, UUID) TO authenticated;

-- ---- Raise the NCR (a person) -------------------------------------------------------------------------------------------------------
-- Adds a Problem (reason quality) on the job through report_job_problem, exactly as the Problem button does, and keeps its id. p_job is the
-- job to raise it on when the complaint has none yet (it is then kept on the complaint); it must match the complaint's job if it has one.
-- Raised once: a second press returns the first. The request id is passed to report_job_problem, so a retry never makes a second Problem.
CREATE OR REPLACE FUNCTION public.raise_complaint_ncr(p_complaint UUID, p_job UUID, p_request_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org     UUID := public.complaints_caller();
  v_uid     UUID := auth.uid();
  v_row     public.customer_complaints;
  v_job     UUID;
  v_problem UUID;
  v_note    TEXT;
BEGIN
  SELECT * INTO v_row FROM public.customer_complaints c WHERE c.id = p_complaint AND c.organization_id = v_org FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Complaint not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_row.ncr_raised_at IS NOT NULL THEN
    RETURN jsonb_build_object('complaint_id', v_row.id, 'ncr_problem_id', v_row.ncr_problem_id, 'job_id', v_row.job_id, 'repeat', TRUE);
  END IF;
  IF v_row.status <> 'open' THEN
    RAISE EXCEPTION 'This complaint is closed' USING ERRCODE = '55000', HINT = 'wrong_state';
  END IF;
  IF p_request_id IS NULL THEN
    RAISE EXCEPTION 'A request id is needed' USING ERRCODE = '22023', HINT = 'request_reused';
  END IF;
  IF v_row.job_id IS NOT NULL AND p_job IS NOT NULL AND p_job <> v_row.job_id THEN
    RAISE EXCEPTION 'This complaint is about another job' USING ERRCODE = '22023', HINT = 'bad_job';
  END IF;
  v_job := coalesce(v_row.job_id, p_job);
  IF v_job IS NULL THEN
    RAISE EXCEPTION 'Pick the job to raise the NCR on' USING ERRCODE = '22023', HINT = 'needs_job';
  END IF;
  IF v_row.job_id IS NULL AND NOT EXISTS (SELECT 1 FROM public.jobs j WHERE j.id = v_job AND j.organization_id = v_org
                                            AND (j.customer IS NULL OR lower(btrim(j.customer)) = lower(v_row.customer_name))) THEN
    RAISE EXCEPTION 'That job was not found for this customer' USING ERRCODE = '22023', HINT = 'bad_job';
  END IF;
  v_note := left('Customer complaint' || CASE WHEN v_row.return_wanted THEN ' (return wanted)' ELSE '' END || ': ' || v_row.what_wrong, 500);
  v_problem := public.report_job_problem(v_job, 'quality', v_note, p_request_id);
  UPDATE public.customer_complaints SET job_id = v_job, ncr_problem_id = v_problem, ncr_raised_by = v_uid, ncr_raised_at = now()
   WHERE id = v_row.id RETURNING * INTO v_row;
  INSERT INTO security_audit.audit_log (organization_id, actor_user_id, actor_email, action, entity_table, entity_id, new_data, metadata)
  VALUES (v_org, v_uid, nullif(auth.jwt() ->> 'email', ''), 'complaint.raise_ncr', 'customer_complaints', v_row.id::TEXT,
          jsonb_build_object('status', v_row.status, 'job_id', v_job, 'ncr_problem_id', v_problem), jsonb_build_object('source', 'complaints_function'));
  RETURN jsonb_build_object('complaint_id', v_row.id, 'ncr_problem_id', v_problem, 'job_id', v_job, 'repeat', FALSE);
END
$$;
REVOKE ALL ON FUNCTION public.raise_complaint_ncr(UUID, UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.raise_complaint_ncr(UUID, UUID, UUID) TO authenticated;

-- ---- Close (a person, with a note) --------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.close_complaint(p_complaint UUID, p_note TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org  UUID := public.complaints_caller();
  v_uid  UUID := auth.uid();
  v_note TEXT := nullif(btrim(regexp_replace(coalesce(p_note, ''), '[[:cntrl:]]+', ' ', 'g')), '');
  v_row  public.customer_complaints;
BEGIN
  IF v_note IS NULL OR char_length(v_note) NOT BETWEEN 3 AND 500 THEN
    RAISE EXCEPTION 'Say how it was settled (3 to 500 characters)' USING ERRCODE = '22023', HINT = 'bad_reason';
  END IF;
  SELECT * INTO v_row FROM public.customer_complaints c WHERE c.id = p_complaint AND c.organization_id = v_org FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Complaint not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_row.status <> 'open' THEN
    RAISE EXCEPTION 'This complaint is already closed' USING ERRCODE = '55000', HINT = 'wrong_state';
  END IF;
  UPDATE public.customer_complaints SET status = 'closed', closed_by = v_uid, closed_at = now(), close_note = v_note WHERE id = v_row.id RETURNING * INTO v_row;
  INSERT INTO security_audit.audit_log (organization_id, actor_user_id, actor_email, action, entity_table, entity_id, new_data, metadata)
  VALUES (v_org, v_uid, nullif(auth.jwt() ->> 'email', ''), 'complaint.close', 'customer_complaints', v_row.id::TEXT,
          jsonb_build_object('status', v_row.status, 'ncr_raised', v_row.ncr_raised_at IS NOT NULL), jsonb_build_object('source', 'complaints_function'));
  RETURN jsonb_build_object('complaint_id', v_row.id, 'status', v_row.status);
END
$$;
REVOKE ALL ON FUNCTION public.close_complaint(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.close_complaint(UUID, TEXT) TO authenticated;

DO $check$
BEGIN
  IF to_regclass('public.customer_complaints') IS NULL
     OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.customer_complaints'::regclass)
     OR (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'customer_complaints') <> 1
     OR has_table_privilege('authenticated', 'public.customer_complaints', 'INSERT, UPDATE, DELETE, TRUNCATE')
     OR has_table_privilege('anon', 'public.customer_complaints', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE') THEN
    RAISE EXCEPTION 'p195 self-check failed: the complaints table is not as written';
  END IF;
END
$check$;

COMMIT;
