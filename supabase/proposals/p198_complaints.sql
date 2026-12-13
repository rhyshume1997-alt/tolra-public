-- p198 (proposed release 198; Track F addendum m, built by Track B): customer complaints and returns. Owner: Rhys Hume. PROPOSAL ONLY.
-- Not applied anywhere. Rehearsal note: supabase/proposals/p198_complaints.rehearsal.md. Rollback: supabase/proposals/p198_complaints.rollback.sql.
-- Needs 031 (inbound_emails), 033 (assert_privileged_aal), 034 (delivery_notes), 036 (session_read_only), 067 (document_attachments and its
-- bucket), 117 (job_problems and report_job_problem) and the 033/035/036 helpers; refuses, changing nothing, if they are missing. It does not
-- need p196 (filed documents) or anything in #790.
--
-- WHY: a customer complaint or return is handled today in someone's mailbox and memory. Nothing links it to the customer, the job, the
--   invoice and the delivery note, nothing says whether it is open, and an NCR raised for it is not tied back to it. ISO 9001 (8.2.1, 8.7,
--   9.1.2) asks for all three.
-- WHAT IT ADDS:
--   1. public.complaints_on(): whether the caller's company has the switch 'complaints:on' in organization_settings.hidden_nav (a missing row,
--      a null list or other markers all mean OFF), read the same way p165 reads 'issues:on' and p180 reads 'outsourced-jobs:on'.
--   2. public.complaints: one complaint or return (kind), linked to a customer, a job, an invoice and a delivery note (all optional, all the
--      same company), with a status (open, investigating, resolved, closed), a description, the customer's e-mail, the quantity affected
--      (>= 0), whether a return is wanted, the NCR raised for it (job_problems.id, who and when), the inbox e-mail it came from
--      (inbound_emails.id, at most one complaint per e-mail), the request id it was made with (one complaint per request), and, once closed,
--      when, by whom and the closing note. Admin and office of the company READ them; nobody writes the table directly: every write goes
--      through the functions below. Nobody deletes one (the record is kept). Ordinary and elevated support sessions may read own-company
--      complaints and complaint-file row metadata (036 gives support the admin role for reading), but may not change them or read or change a stored file.
--   3. The writes, each SECURITY DEFINER behind one caller check (admin or office of a company, the admin second step where the company
--      requires it, not any support session, the switch on; otherwise 42501, HINT 'switch_off' for the switch):
--        create_complaint(...)           one complaint per (company, request id) and per inbox e-mail: a repeat returns the first.
--        update_complaint(...)           the links, quantity and return-wanted flag of a complaint that is not closed.
--        set_complaint_status(...)       open / investigating / resolved (closing has its own step, with a note).
--        close_complaint(id, note)       closed, with when, who and a note (3 to 1000 characters).
--        reopen_complaint(id)            ADMIN only: back to investigating (or open with no NCR); the closing details are cleared (the row
--                                        audit keeps them).
--        raise_complaint_ncr(id, req)    one Problem on the complaint's job through 117's report_job_problem (reason 'quality'), linked
--                                        back in the same step; asked again (or with the same request id) it returns the same NCR.
--   4. document_attachments gains complaint_id: a file can belong to a complaint (folder <company>/complaints/<complaint id>/...), read, added
--      and removed by admin and office; added only while the switch is on; removed only while the complaint is not closed (a closed
--      complaint's files are its evidence; 067's row audit records every add and remove). 067's own policies are NOT changed: three new policies cover complaint
--      files only, and four new storage policies cover the complaints folder only (one is a restrictive support exclusion). (An e-mail attachment is never referenced here by a uuid:
--      Graph's attachment ids are text, and files reach a complaint only as document_attachments rows.)
-- NOT CHANGED: any existing table's data, 067's policies, storage policies or guard, 117's functions, inbound_emails, email_history, any grant
--   on an existing object. Idempotent (apply twice = same result), one transaction, self-checked at the end. INPUTS: the database. OUTPUTS: the
--   objects above.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- ---- 0. Needs 031, 034, 067, 117 and the helpers (refuses, changing nothing, otherwise) ------------------------------------------------
DO $needs$
BEGIN
  IF to_regclass('public.customers') IS NULL OR to_regclass('public.jobs') IS NULL OR to_regclass('public.invoices') IS NULL
       OR to_regclass('public.delivery_notes') IS NULL OR to_regclass('public.inbound_emails') IS NULL OR to_regclass('public.job_problems') IS NULL
       OR to_regclass('public.document_attachments') IS NULL OR to_regclass('public.organization_settings') IS NULL
       OR to_regprocedure('public.report_job_problem(uuid,text,text,uuid)') IS NULL
       OR to_regprocedure('public.enforce_same_org_parent()') IS NULL OR to_regprocedure('public.support_readonly_guard()') IS NULL
       OR to_regprocedure('public.require_admin_mfa_guard()') IS NULL OR to_regprocedure('security_audit.log_row_change()') IS NULL
       OR to_regprocedure('public.assert_privileged_aal()') IS NULL OR to_regprocedure('public.session_read_only()') IS NULL
       OR to_regprocedure('public.my_session()') IS NULL
       OR to_regprocedure('public.current_user_organization_id()') IS NULL OR to_regprocedure('public.has_org_role(text[])') IS NULL THEN
    RAISE EXCEPTION 'p198 needs 031, 034, 067, 117 and the 033/035/036 helpers applied first; nothing was changed';
  END IF;
END
$needs$;

-- ---- 1. The company switch, read in SQL ----------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.complaints_on()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT coalesce((SELECT 'complaints:on' = ANY (s.hidden_nav) FROM public.organization_settings s
                   WHERE s.organization_id = public.current_user_organization_id()), FALSE)
$$;
REVOKE ALL ON FUNCTION public.complaints_on() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.complaints_on() TO authenticated;

-- ---- 2. Complaints and returns -----------------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.complaints (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id  UUID NOT NULL REFERENCES public.organizations(id),
  kind             TEXT NOT NULL DEFAULT 'complaint' CHECK (kind IN ('complaint', 'return')),
  status           TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'investigating', 'resolved', 'closed')),
  description      TEXT NOT NULL CHECK (length(btrim(description)) BETWEEN 1 AND 4000),
  customer_email   TEXT CHECK (customer_email IS NULL OR (length(customer_email) <= 254 AND customer_email ~ '^[^@[:space:]]+@[^@[:space:]]+$')),
  customer_id      UUID REFERENCES public.customers(id) ON DELETE SET NULL,
  job_id           UUID REFERENCES public.jobs(id) ON DELETE SET NULL,
  invoice_id       UUID REFERENCES public.invoices(id) ON DELETE SET NULL,
  delivery_note_id UUID REFERENCES public.delivery_notes(id) ON DELETE SET NULL,
  qty_affected     NUMERIC(14,3) CHECK (qty_affected IS NULL OR (qty_affected >= 0 AND qty_affected <= 1000000)),
  return_wanted    BOOLEAN NOT NULL DEFAULT FALSE,
  ncr_problem_id   UUID REFERENCES public.job_problems(id) ON DELETE SET NULL,
  ncr_raised_by    UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ncr_raised_at    TIMESTAMPTZ,
  inbound_email_id UUID REFERENCES public.inbound_emails(id) ON DELETE SET NULL,
  request_id       UUID NOT NULL,
  created_by       UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  closed_at        TIMESTAMPTZ,
  closed_by        UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  close_note       TEXT CHECK (close_note IS NULL OR length(btrim(close_note)) BETWEEN 3 AND 1000),
  CONSTRAINT complaints_request_unique UNIQUE (organization_id, request_id),
  -- Closed means closed_at and a closing note; any other status has neither. (closed_by may be emptied when a login is removed.)
  CONSTRAINT complaints_closed_fits CHECK ((status = 'closed') = (closed_at IS NOT NULL) AND (closed_at IS NULL) = (close_note IS NULL)),
  CONSTRAINT complaints_ncr_fits CHECK (ncr_problem_id IS NULL OR ncr_raised_at IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_complaints_org_created ON public.complaints (organization_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_complaints_org_status ON public.complaints (organization_id, status);
CREATE INDEX IF NOT EXISTS idx_complaints_customer ON public.complaints (customer_id) WHERE customer_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_complaints_job ON public.complaints (job_id) WHERE job_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_complaints_delivery_note ON public.complaints (delivery_note_id) WHERE delivery_note_id IS NOT NULL;
-- One complaint per inbox e-mail: a double click on "New complaint from this email" can't make two.
CREATE UNIQUE INDEX IF NOT EXISTS uq_complaints_inbound_email ON public.complaints (inbound_email_id) WHERE inbound_email_id IS NOT NULL;

ALTER TABLE public.complaints ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "complaints rbac select" ON public.complaints;
CREATE POLICY "complaints rbac select" ON public.complaints FOR SELECT TO authenticated
  USING (organization_id = (SELECT public.current_user_organization_id()) AND (SELECT public.has_org_role(ARRAY['admin', 'office'])));
-- Read only for the browser: no insert, update or delete policy or grant. Every write goes through section 3's functions.
REVOKE ALL ON public.complaints FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.complaints TO authenticated;

-- Forward-only guard (every role, so also inside the functions): the company, request id and creation date never change; the creator, the
-- source e-mail and the NCR, once set, may only be emptied (a foreign key's ON DELETE SET NULL). Tidies the text and keeps updated_at.
CREATE OR REPLACE FUNCTION public.complaints_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
BEGIN
  NEW.customer_email := nullif(lower(btrim(NEW.customer_email)), '');
  NEW.description := btrim(NEW.description);
  NEW.close_note := nullif(btrim(NEW.close_note), '');
  IF TG_OP = 'UPDATE' THEN
    IF NEW.organization_id IS DISTINCT FROM OLD.organization_id OR NEW.request_id IS DISTINCT FROM OLD.request_id
       OR NEW.created_at IS DISTINCT FROM OLD.created_at
       OR (NEW.created_by IS DISTINCT FROM OLD.created_by AND NEW.created_by IS NOT NULL)
       OR (NEW.inbound_email_id IS DISTINCT FROM OLD.inbound_email_id AND NEW.inbound_email_id IS NOT NULL) THEN
      RAISE EXCEPTION 'The company, request, creator, date and source e-mail of a complaint can''t be changed' USING ERRCODE = '42501';
    END IF;
    IF OLD.ncr_problem_id IS NOT NULL AND NEW.ncr_problem_id IS DISTINCT FROM OLD.ncr_problem_id AND NEW.ncr_problem_id IS NOT NULL THEN
      RAISE EXCEPTION 'The NCR raised for this complaint can''t be changed' USING ERRCODE = '42501';
    END IF;
    NEW.updated_at := now();
  ELSE
    NEW.created_at := now();
    NEW.updated_at := NEW.created_at;
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION public.complaints_guard() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS complaints_guard ON public.complaints;
CREATE TRIGGER complaints_guard BEFORE INSERT OR UPDATE ON public.complaints
  FOR EACH ROW EXECUTE FUNCTION public.complaints_guard();

DROP TRIGGER IF EXISTS zz_same_org_customer_id ON public.complaints;
CREATE TRIGGER zz_same_org_customer_id BEFORE INSERT OR UPDATE ON public.complaints
  FOR EACH ROW EXECUTE FUNCTION public.enforce_same_org_parent('customers', 'customer_id');
DROP TRIGGER IF EXISTS zz_same_org_job_id ON public.complaints;
CREATE TRIGGER zz_same_org_job_id BEFORE INSERT OR UPDATE ON public.complaints
  FOR EACH ROW EXECUTE FUNCTION public.enforce_same_org_parent('jobs', 'job_id');
DROP TRIGGER IF EXISTS zz_same_org_invoice_id ON public.complaints;
CREATE TRIGGER zz_same_org_invoice_id BEFORE INSERT OR UPDATE ON public.complaints
  FOR EACH ROW EXECUTE FUNCTION public.enforce_same_org_parent('invoices', 'invoice_id');
DROP TRIGGER IF EXISTS zz_same_org_delivery_note_id ON public.complaints;
CREATE TRIGGER zz_same_org_delivery_note_id BEFORE INSERT OR UPDATE ON public.complaints
  FOR EACH ROW EXECUTE FUNCTION public.enforce_same_org_parent('delivery_notes', 'delivery_note_id');
DROP TRIGGER IF EXISTS zz_same_org_ncr_problem_id ON public.complaints;
CREATE TRIGGER zz_same_org_ncr_problem_id BEFORE INSERT OR UPDATE ON public.complaints
  FOR EACH ROW EXECUTE FUNCTION public.enforce_same_org_parent('job_problems', 'ncr_problem_id');
DROP TRIGGER IF EXISTS zz_same_org_inbound_email_id ON public.complaints;
CREATE TRIGGER zz_same_org_inbound_email_id BEFORE INSERT OR UPDATE ON public.complaints
  FOR EACH ROW EXECUTE FUNCTION public.enforce_same_org_parent('inbound_emails', 'inbound_email_id');
DROP TRIGGER IF EXISTS audit_complaints_changes ON public.complaints;
CREATE TRIGGER audit_complaints_changes AFTER INSERT OR UPDATE OR DELETE ON public.complaints
  FOR EACH ROW EXECUTE FUNCTION security_audit.log_row_change();
DROP TRIGGER IF EXISTS support_read_only ON public.complaints;
CREATE TRIGGER support_read_only BEFORE INSERT OR UPDATE OR DELETE ON public.complaints
  FOR EACH STATEMENT EXECUTE FUNCTION public.support_readonly_guard();
DROP TRIGGER IF EXISTS admin_mfa ON public.complaints;
CREATE TRIGGER admin_mfa BEFORE INSERT OR UPDATE OR DELETE ON public.complaints
  FOR EACH STATEMENT EXECUTE FUNCTION public.require_admin_mfa_guard();

-- ---- 3. The writes ---------------------------------------------------------------------------------------------------------------------
-- The one caller check (internal): returns the company, or refuses.
CREATE OR REPLACE FUNCTION public.complaints_caller()
RETURNS UUID
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org UUID := public.current_user_organization_id();
BEGIN
  IF auth.uid() IS NULL OR v_org IS NULL OR NOT public.has_org_role(ARRAY['admin', 'office']) THEN
    RAISE EXCEPTION 'Not permitted' USING ERRCODE = '42501';
  END IF;
  IF public.session_read_only() THEN
    RAISE EXCEPTION 'Support access is read-only. Ask for write access first.' USING ERRCODE = '42501', HINT = 'support_read_only';
  END IF;
  IF coalesce((public.my_session() ->> 'support')::BOOLEAN, FALSE) THEN
    RAISE EXCEPTION 'Support access cannot change complaints' USING ERRCODE = '42501', HINT = 'support_read_only';
  END IF;
  PERFORM public.assert_privileged_aal();
  IF NOT coalesce((SELECT 'complaints:on' = ANY (s.hidden_nav) FROM public.organization_settings s WHERE s.organization_id = v_org), FALSE) THEN
    RAISE EXCEPTION 'Complaints is switched off for this company' USING ERRCODE = '42501', HINT = 'switch_off';
  END IF;
  RETURN v_org;
END
$$;
REVOKE ALL ON FUNCTION public.complaints_caller() FROM PUBLIC, anon, authenticated;

-- Links (internal): each one must be this company's. The zz_same_org triggers check again on the row.
CREATE OR REPLACE FUNCTION public.complaints_check_links(p_org UUID, p_customer UUID, p_job UUID, p_invoice UUID, p_delivery_note UUID, p_qty NUMERIC)
RETURNS VOID
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF p_customer IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.customers c WHERE c.id = p_customer AND c.organization_id = p_org) THEN
    RAISE EXCEPTION 'That customer was not found' USING ERRCODE = '22023', HINT = 'bad_customer';
  END IF;
  IF p_job IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.jobs j WHERE j.id = p_job AND j.organization_id = p_org) THEN
    RAISE EXCEPTION 'That job was not found' USING ERRCODE = '22023', HINT = 'bad_job';
  END IF;
  IF p_invoice IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.invoices i WHERE i.id = p_invoice AND i.organization_id = p_org) THEN
    RAISE EXCEPTION 'That invoice was not found' USING ERRCODE = '22023', HINT = 'bad_invoice';
  END IF;
  IF p_delivery_note IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.delivery_notes d WHERE d.id = p_delivery_note AND d.organization_id = p_org) THEN
    RAISE EXCEPTION 'That delivery note was not found' USING ERRCODE = '22023', HINT = 'bad_delivery_note';
  END IF;
  IF p_qty IS NOT NULL AND (p_qty < 0 OR p_qty > 1000000 OR p_qty <> round(p_qty, 3)) THEN
    RAISE EXCEPTION 'The quantity must be 0 or more (up to 3 decimal places)' USING ERRCODE = '22023', HINT = 'bad_qty';
  END IF;
END
$$;
REVOKE ALL ON FUNCTION public.complaints_check_links(UUID, UUID, UUID, UUID, UUID, NUMERIC) FROM PUBLIC, anon, authenticated;

-- Create. One complaint per (company, request id): the same request again returns the first (a different description with a used request
-- id is refused). One complaint per inbox e-mail: "New complaint from this email" again returns the first. A race on either key is caught.
CREATE OR REPLACE FUNCTION public.create_complaint(p_kind TEXT, p_description TEXT, p_customer_email TEXT, p_customer UUID, p_job UUID,
                                                   p_invoice UUID, p_delivery_note UUID, p_qty NUMERIC, p_return_wanted BOOLEAN,
                                                   p_inbound_email UUID, p_request_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org  UUID := public.complaints_caller();
  v_desc TEXT := nullif(btrim(coalesce(p_description, '')), '');
  v_row  public.complaints;
BEGIN
  IF p_request_id IS NULL THEN
    RAISE EXCEPTION 'A request id is needed' USING ERRCODE = '22023', HINT = 'request_reused';
  END IF;
  SELECT * INTO v_row FROM public.complaints c WHERE c.organization_id = v_org AND c.request_id = p_request_id;
  IF FOUND THEN
    IF v_row.description IS DISTINCT FROM v_desc THEN
      RAISE EXCEPTION 'That request id was used for another complaint' USING ERRCODE = '22023', HINT = 'request_reused';
    END IF;
    RETURN jsonb_build_object('complaint_id', v_row.id, 'repeat', TRUE);
  END IF;
  IF p_inbound_email IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM public.inbound_emails e WHERE e.id = p_inbound_email AND e.organization_id = v_org) THEN
      RAISE EXCEPTION 'That e-mail was not found' USING ERRCODE = '22023', HINT = 'bad_email';
    END IF;
    SELECT * INTO v_row FROM public.complaints c WHERE c.inbound_email_id = p_inbound_email AND c.organization_id = v_org;
    IF FOUND THEN
      RETURN jsonb_build_object('complaint_id', v_row.id, 'repeat', TRUE);
    END IF;
  END IF;
  IF v_desc IS NULL OR length(v_desc) > 4000 THEN
    RAISE EXCEPTION 'Say what the complaint is about (up to 4000 characters)' USING ERRCODE = '22023', HINT = 'bad_description';
  END IF;
  IF coalesce(p_kind, 'complaint') NOT IN ('complaint', 'return') THEN
    RAISE EXCEPTION 'A complaint or a return' USING ERRCODE = '22023', HINT = 'bad_kind';
  END IF;
  PERFORM public.complaints_check_links(v_org, p_customer, p_job, p_invoice, p_delivery_note, p_qty);
  BEGIN
    INSERT INTO public.complaints (organization_id, kind, status, description, customer_email, customer_id, job_id, invoice_id, delivery_note_id,
                                   qty_affected, return_wanted, inbound_email_id, request_id, created_by)
    VALUES (v_org, coalesce(p_kind, 'complaint'), 'open', v_desc, p_customer_email, p_customer, p_job, p_invoice, p_delivery_note,
            p_qty, coalesce(p_return_wanted, FALSE), p_inbound_email, p_request_id, auth.uid())
    RETURNING * INTO v_row;
  EXCEPTION WHEN unique_violation THEN
    -- The same request (or e-mail) arrived twice at once: the other one made it. A request id the other one used for a different
    -- complaint is refused here exactly as in the check above (its description is compared again).
    SELECT * INTO v_row FROM public.complaints c WHERE c.organization_id = v_org AND c.request_id = p_request_id;
    IF FOUND THEN
      IF v_row.description IS DISTINCT FROM v_desc THEN
        RAISE EXCEPTION 'That request id was used for another complaint' USING ERRCODE = '22023', HINT = 'request_reused';
      END IF;
      RETURN jsonb_build_object('complaint_id', v_row.id, 'repeat', TRUE);
    END IF;
    SELECT * INTO v_row FROM public.complaints c WHERE c.organization_id = v_org AND p_inbound_email IS NOT NULL AND c.inbound_email_id = p_inbound_email;
    IF NOT FOUND THEN
      RAISE;
    END IF;
    RETURN jsonb_build_object('complaint_id', v_row.id, 'repeat', TRUE);
  END;
  RETURN jsonb_build_object('complaint_id', v_row.id, 'repeat', FALSE);
END
$$;
REVOKE ALL ON FUNCTION public.create_complaint(TEXT, TEXT, TEXT, UUID, UUID, UUID, UUID, NUMERIC, BOOLEAN, UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_complaint(TEXT, TEXT, TEXT, UUID, UUID, UUID, UUID, NUMERIC, BOOLEAN, UUID, UUID) TO authenticated;

-- The links, quantity and return-wanted flag of a complaint that isn't closed (null links are "none"; the NCR keeps its own job).
CREATE OR REPLACE FUNCTION public.update_complaint(p_complaint UUID, p_customer UUID, p_job UUID, p_invoice UUID, p_delivery_note UUID,
                                                   p_qty NUMERIC, p_return_wanted BOOLEAN)
RETURNS VOID
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org UUID := public.complaints_caller();
  v_row public.complaints;
BEGIN
  SELECT * INTO v_row FROM public.complaints c WHERE c.id = p_complaint AND c.organization_id = v_org FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Complaint not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_row.status = 'closed' THEN
    RAISE EXCEPTION 'This complaint is closed' USING ERRCODE = '55000', HINT = 'wrong_state';
  END IF;
  PERFORM public.complaints_check_links(v_org, p_customer, p_job, p_invoice, p_delivery_note, p_qty);
  UPDATE public.complaints SET customer_id = p_customer, job_id = p_job, invoice_id = p_invoice, delivery_note_id = p_delivery_note,
         qty_affected = p_qty, return_wanted = coalesce(p_return_wanted, v_row.return_wanted)
   WHERE id = v_row.id;
END
$$;
REVOKE ALL ON FUNCTION public.update_complaint(UUID, UUID, UUID, UUID, UUID, NUMERIC, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_complaint(UUID, UUID, UUID, UUID, UUID, NUMERIC, BOOLEAN) TO authenticated;

-- Open, investigating or resolved. Closing is close_complaint (with a note); a closed one comes back only through reopen_complaint.
CREATE OR REPLACE FUNCTION public.set_complaint_status(p_complaint UUID, p_status TEXT)
RETURNS VOID
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org UUID := public.complaints_caller();
  v_row public.complaints;
BEGIN
  IF p_status IS NULL OR p_status NOT IN ('open', 'investigating', 'resolved') THEN
    RAISE EXCEPTION 'Open, investigating or resolved (close it with a note)' USING ERRCODE = '22023', HINT = 'bad_status';
  END IF;
  SELECT * INTO v_row FROM public.complaints c WHERE c.id = p_complaint AND c.organization_id = v_org FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Complaint not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_row.status = 'closed' THEN
    RAISE EXCEPTION 'This complaint is closed: an admin can reopen it' USING ERRCODE = '55000', HINT = 'wrong_state';
  END IF;
  UPDATE public.complaints SET status = p_status WHERE id = v_row.id AND status IS DISTINCT FROM p_status;
END
$$;
REVOKE ALL ON FUNCTION public.set_complaint_status(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_complaint_status(UUID, TEXT) TO authenticated;

-- Close, with when, who and a note. Closing a closed one again changes nothing and says so.
CREATE OR REPLACE FUNCTION public.close_complaint(p_complaint UUID, p_note TEXT)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org  UUID := public.complaints_caller();
  v_note TEXT := nullif(btrim(regexp_replace(coalesce(p_note, ''), '[[:cntrl:]]+', ' ', 'g')), '');
  v_row  public.complaints;
BEGIN
  SELECT * INTO v_row FROM public.complaints c WHERE c.id = p_complaint AND c.organization_id = v_org FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Complaint not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_row.status = 'closed' THEN
    RETURN jsonb_build_object('complaint_id', v_row.id, 'repeat', TRUE);
  END IF;
  IF v_note IS NULL OR length(v_note) NOT BETWEEN 3 AND 1000 THEN
    RAISE EXCEPTION 'Say how it was settled (3 to 1000 characters)' USING ERRCODE = '22023', HINT = 'bad_note';
  END IF;
  UPDATE public.complaints SET status = 'closed', closed_at = now(), closed_by = auth.uid(), close_note = v_note WHERE id = v_row.id;
  RETURN jsonb_build_object('complaint_id', v_row.id, 'repeat', FALSE);
END
$$;
REVOKE ALL ON FUNCTION public.close_complaint(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.close_complaint(UUID, TEXT) TO authenticated;

-- Reopen (an ADMIN only): back to investigating when an NCR was raised, else open; the closing details are cleared here and kept by the
-- row audit (audit_complaints_changes records the old row).
CREATE OR REPLACE FUNCTION public.reopen_complaint(p_complaint UUID)
RETURNS VOID
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org UUID := public.complaints_caller();
  v_row public.complaints;
BEGIN
  IF NOT public.has_org_role(ARRAY['admin']) THEN
    RAISE EXCEPTION 'Only an admin can reopen a closed complaint' USING ERRCODE = '42501', HINT = 'admin_only';
  END IF;
  SELECT * INTO v_row FROM public.complaints c WHERE c.id = p_complaint AND c.organization_id = v_org FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Complaint not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_row.status <> 'closed' THEN
    RETURN;
  END IF;
  UPDATE public.complaints SET status = CASE WHEN ncr_problem_id IS NOT NULL THEN 'investigating' ELSE 'open' END,
         closed_at = NULL, closed_by = NULL, close_note = NULL
   WHERE id = v_row.id;
END
$$;
REVOKE ALL ON FUNCTION public.reopen_complaint(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reopen_complaint(UUID) TO authenticated;

-- Raise NCR: one Problem on the complaint's job, linked back, in one step. The row is locked first, so two clicks at once make one NCR; the
-- request id goes to report_job_problem, so a retry after a lost answer is the same Problem too. Asked again it returns the same NCR.
CREATE OR REPLACE FUNCTION public.raise_complaint_ncr(p_complaint UUID, p_request_id UUID)
RETURNS UUID
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org     UUID := public.complaints_caller();
  v_c       public.complaints%ROWTYPE;
  v_problem UUID;
BEGIN
  IF p_complaint IS NULL OR p_request_id IS NULL THEN
    RAISE EXCEPTION 'Invalid request' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_c FROM public.complaints c WHERE c.id = p_complaint AND c.organization_id = v_org FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Complaint not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_c.ncr_problem_id IS NOT NULL THEN
    RETURN v_c.ncr_problem_id;
  END IF;
  IF v_c.status = 'closed' THEN
    RAISE EXCEPTION 'This complaint is closed' USING ERRCODE = '55000', HINT = 'wrong_state';
  END IF;
  IF v_c.job_id IS NULL THEN
    RAISE EXCEPTION 'Link the complaint to a job first: an NCR is raised on a job.' USING ERRCODE = '22023', HINT = 'needs_job';
  END IF;
  v_problem := public.report_job_problem(v_c.job_id, 'quality',
    left('Customer ' || v_c.kind || CASE WHEN v_c.return_wanted THEN ' (return wanted)' ELSE '' END || ': ' || v_c.description, 500), p_request_id);
  UPDATE public.complaints c SET ncr_problem_id = v_problem, ncr_raised_by = auth.uid(), ncr_raised_at = now(),
         status = CASE WHEN c.status = 'open' THEN 'investigating' ELSE c.status END
   WHERE c.id = v_c.id;
  RETURN v_problem;
END
$$;
REVOKE ALL ON FUNCTION public.raise_complaint_ncr(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.raise_complaint_ncr(UUID, UUID) TO authenticated;

-- ---- 4. Files on a complaint (067's table gains a third parent) ------------------------------------------------------------------------
ALTER TABLE public.document_attachments ADD COLUMN IF NOT EXISTS complaint_id UUID REFERENCES public.complaints(id) ON DELETE CASCADE;
ALTER TABLE public.document_attachments DROP CONSTRAINT IF EXISTS document_attachments_one_parent;
ALTER TABLE public.document_attachments ADD CONSTRAINT document_attachments_one_parent
  CHECK (num_nonnulls(delivery_note_id, purchase_order_id, complaint_id) = 1) NOT VALID;
ALTER TABLE public.document_attachments DROP CONSTRAINT IF EXISTS document_attachments_in_parent_folder;
ALTER TABLE public.document_attachments ADD CONSTRAINT document_attachments_in_parent_folder CHECK (
  (delivery_note_id IS NOT NULL AND starts_with(storage_path, organization_id::TEXT || '/delivery-notes/' || delivery_note_id::TEXT || '/')
     AND length(storage_path) > length(organization_id::TEXT || '/delivery-notes/' || delivery_note_id::TEXT || '/'))
  OR (purchase_order_id IS NOT NULL AND starts_with(storage_path, organization_id::TEXT || '/purchase-orders/' || purchase_order_id::TEXT || '/')
     AND length(storage_path) > length(organization_id::TEXT || '/purchase-orders/' || purchase_order_id::TEXT || '/'))
  OR (complaint_id IS NOT NULL AND starts_with(storage_path, organization_id::TEXT || '/complaints/' || complaint_id::TEXT || '/')
     AND length(storage_path) > length(organization_id::TEXT || '/complaints/' || complaint_id::TEXT || '/'))) NOT VALID;

-- 067's three policies need delivery_note_id or purchase_order_id, so they never cover a complaint's file; these three cover only those.
DROP POLICY IF EXISTS "document_attachments complaint select" ON public.document_attachments;
CREATE POLICY "document_attachments complaint select" ON public.document_attachments FOR SELECT TO authenticated
  USING (complaint_id IS NOT NULL AND organization_id = (SELECT public.current_user_organization_id())
         AND (SELECT public.has_org_role(ARRAY['admin', 'office'])));
DROP POLICY IF EXISTS "document_attachments complaint insert" ON public.document_attachments;
CREATE POLICY "document_attachments complaint insert" ON public.document_attachments FOR INSERT TO authenticated
  WITH CHECK (complaint_id IS NOT NULL AND organization_id = (SELECT public.current_user_organization_id()) AND uploaded_by = (SELECT auth.uid())
              AND (SELECT public.has_org_role(ARRAY['admin', 'office'])) AND (SELECT public.complaints_on())
              AND (CASE WHEN auth.uid() IS NULL THEN FALSE ELSE NOT coalesce((public.my_session() ->> 'support')::BOOLEAN, FALSE) END));
DROP POLICY IF EXISTS "document_attachments complaint delete" ON public.document_attachments;
-- A closed complaint's files are kept: no row can be removed until an admin reopens it (and 067's restrictive storage policy keeps the file
-- while its row exists).
CREATE POLICY "document_attachments complaint delete" ON public.document_attachments FOR DELETE TO authenticated
  USING (complaint_id IS NOT NULL AND organization_id = (SELECT public.current_user_organization_id())
         AND (SELECT public.has_org_role(ARRAY['admin', 'office'])) AND (SELECT public.complaints_on())
         AND (CASE WHEN auth.uid() IS NULL THEN FALSE ELSE NOT coalesce((public.my_session() ->> 'support')::BOOLEAN, FALSE) END)
         AND NOT EXISTS (SELECT 1 FROM public.complaints c WHERE c.id = document_attachments.complaint_id AND c.status = 'closed'));
DROP TRIGGER IF EXISTS zz_same_org_complaint_id ON public.document_attachments;
CREATE TRIGGER zz_same_org_complaint_id BEFORE INSERT OR UPDATE ON public.document_attachments
  FOR EACH ROW EXECUTE FUNCTION public.enforce_same_org_parent('complaints', 'complaint_id');

-- The delete policy above is judged on the statement's snapshot, so a delete racing a close could slip through. This trigger takes a share lock
-- on the complaint row first: a close (which updates that row) waits for the delete to finish, and a delete that starts after a close has
-- committed sees it closed and is refused. The row audit (067) still records every file removed.
CREATE OR REPLACE FUNCTION public.complaint_files_kept_when_closed()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_status TEXT;
BEGIN
  SELECT c.status INTO v_status FROM public.complaints c WHERE c.id = OLD.complaint_id FOR SHARE;
  IF v_status = 'closed' THEN
    RAISE EXCEPTION 'This complaint is closed, so its files are kept. An admin can reopen it.' USING ERRCODE = '55000', HINT = 'complaint_closed';
  END IF;
  RETURN OLD;
END
$$;
REVOKE ALL ON FUNCTION public.complaint_files_kept_when_closed() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS zz_complaint_files_kept_when_closed ON public.document_attachments;
CREATE TRIGGER zz_complaint_files_kept_when_closed BEFORE DELETE ON public.document_attachments
  FOR EACH ROW WHEN (OLD.complaint_id IS NOT NULL) EXECUTE FUNCTION public.complaint_files_kept_when_closed();

-- The complaints folder of the existing private bucket (067's storage policies are not touched; its RESTRICTIVE "not deleted while listed"
-- policy already covers these files). A plain Postgres without Storage skips this part, as 067 does.
DO $storage$
BEGIN
  IF to_regclass('storage.objects') IS NULL THEN
    RAISE NOTICE 'p198: storage schema not found, skipping the complaints folder policies';
    RETURN;
  END IF;
  DROP POLICY IF EXISTS "document-attachments complaints select" ON storage.objects;
  CREATE POLICY "document-attachments complaints select" ON storage.objects FOR SELECT TO authenticated
    USING (bucket_id = 'document-attachments' AND (storage.foldername(name))[1] = public.current_user_organization_id()::TEXT
           AND (storage.foldername(name))[2] = 'complaints' AND public.has_org_role(ARRAY['admin', 'office'])
           AND (CASE WHEN auth.uid() IS NULL THEN FALSE ELSE NOT coalesce((public.my_session() ->> 'support')::BOOLEAN, FALSE) END));
  DROP POLICY IF EXISTS "document-attachments complaints insert" ON storage.objects;
  CREATE POLICY "document-attachments complaints insert" ON storage.objects FOR INSERT TO authenticated
    WITH CHECK (bucket_id = 'document-attachments' AND (storage.foldername(name))[1] = public.current_user_organization_id()::TEXT
                AND (storage.foldername(name))[2] = 'complaints' AND public.has_org_role(ARRAY['admin', 'office']) AND public.complaints_on()
                AND EXISTS (SELECT 1 FROM public.complaints c
                            WHERE c.id::TEXT = (storage.foldername(name))[3] AND c.organization_id = public.current_user_organization_id()));
  DROP POLICY IF EXISTS "document-attachments complaints delete" ON storage.objects;
  CREATE POLICY "document-attachments complaints delete" ON storage.objects FOR DELETE TO authenticated
    USING (bucket_id = 'document-attachments' AND (storage.foldername(name))[1] = public.current_user_organization_id()::TEXT
           AND (storage.foldername(name))[2] = 'complaints' AND public.has_org_role(ARRAY['admin', 'office']) AND public.complaints_on()
           AND NOT EXISTS (SELECT 1 FROM public.document_attachments a WHERE a.storage_path = objects.name));
  -- Restrictive for ALL commands, on the old and the new object (WITH CHECK): no support session, ordinary or elevated, can read, add, change,
  -- move or delete a file in the complaints folder, whatever other permissive rule exists.
  DROP POLICY IF EXISTS "document-attachments complaints no support" ON storage.objects;
  CREATE POLICY "document-attachments complaints no support" ON storage.objects AS RESTRICTIVE FOR ALL TO authenticated
    USING (bucket_id IS DISTINCT FROM 'document-attachments' OR (storage.foldername(name))[2] IS DISTINCT FROM 'complaints'
           OR (CASE WHEN auth.uid() IS NULL THEN FALSE ELSE NOT coalesce((public.my_session() ->> 'support')::BOOLEAN, FALSE) END))
    WITH CHECK (bucket_id IS DISTINCT FROM 'document-attachments' OR (storage.foldername(name))[2] IS DISTINCT FROM 'complaints'
                OR (CASE WHEN auth.uid() IS NULL THEN FALSE ELSE NOT coalesce((public.my_session() ->> 'support')::BOOLEAN, FALSE) END));
END
$storage$;

-- ---- 5. Self-check -------------------------------------------------------------------------------------------------------------------
DO $check$
DECLARE
  v_n  INT;
  v_fn TEXT;
BEGIN
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.complaints'::regclass) THEN
    RAISE EXCEPTION 'p198 self-check: row level security is not on for complaints';
  END IF;
  SELECT count(*) INTO v_n FROM pg_policies WHERE schemaname = 'public' AND tablename = 'complaints';
  IF v_n <> 1 OR EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'complaints' AND cmd <> 'SELECT') THEN
    RAISE EXCEPTION 'p198 self-check: complaints must have exactly one policy, for select (it has %)', v_n;
  END IF;
  IF has_table_privilege('authenticated', 'public.complaints', 'INSERT, UPDATE, DELETE, TRUNCATE')
     OR has_table_privilege('anon', 'public.complaints', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE')
     OR NOT has_table_privilege('authenticated', 'public.complaints', 'SELECT') THEN
    RAISE EXCEPTION 'p198 self-check: complaints grants must be select only, for authenticated';
  END IF;
  SELECT count(*) INTO v_n FROM pg_trigger WHERE tgrelid = 'public.complaints'::regclass AND NOT tgisinternal
     AND tgname IN ('complaints_guard', 'zz_same_org_customer_id', 'zz_same_org_job_id', 'zz_same_org_invoice_id', 'zz_same_org_delivery_note_id',
                    'zz_same_org_ncr_problem_id', 'zz_same_org_inbound_email_id', 'audit_complaints_changes', 'support_read_only', 'admin_mfa');
  IF v_n <> 10 THEN
    RAISE EXCEPTION 'p198 self-check: complaints has % of its 10 triggers', v_n;
  END IF;
  IF pg_get_constraintdef((SELECT oid FROM pg_constraint WHERE conrelid = 'public.document_attachments'::regclass
                            AND conname = 'document_attachments_one_parent')) NOT LIKE '%complaint_id%' THEN
    RAISE EXCEPTION 'p198 self-check: document_attachments_one_parent does not include complaint_id';
  END IF;
  SELECT count(*) INTO v_n FROM pg_policies WHERE schemaname = 'public' AND tablename = 'document_attachments' AND policyname LIKE 'document_attachments complaint %';
  IF v_n <> 3 THEN
    RAISE EXCEPTION 'p198 self-check: document_attachments has % complaint policies, expected 3', v_n;
  END IF;
  IF to_regclass('storage.objects') IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects'
      AND policyname = 'document-attachments complaints no support' AND permissive = 'RESTRICTIVE' AND cmd = 'ALL') THEN
    RAISE EXCEPTION 'p198 self-check: the complaints storage support restriction is missing';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.document_attachments'::regclass AND tgname = 'zz_complaint_files_kept_when_closed' AND NOT tgisinternal) THEN
    RAISE EXCEPTION 'p198 self-check: document_attachments has no closed-complaint file trigger';
  END IF;
  FOREACH v_fn IN ARRAY ARRAY['public.create_complaint(text,text,text,uuid,uuid,uuid,uuid,numeric,boolean,uuid,uuid)',
                              'public.update_complaint(uuid,uuid,uuid,uuid,uuid,numeric,boolean)', 'public.set_complaint_status(uuid,text)',
                              'public.close_complaint(uuid,text)', 'public.reopen_complaint(uuid)', 'public.raise_complaint_ncr(uuid,uuid)'] LOOP
    IF has_function_privilege('anon', v_fn, 'EXECUTE') OR NOT has_function_privilege('authenticated', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION 'p198 self-check: % grants are wrong', v_fn;
    END IF;
  END LOOP;
  FOREACH v_fn IN ARRAY ARRAY['public.complaints_caller()', 'public.complaints_check_links(uuid,uuid,uuid,uuid,uuid,numeric)', 'public.complaint_files_kept_when_closed()'] LOOP
    IF has_function_privilege('authenticated', v_fn, 'EXECUTE') OR has_function_privilege('anon', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION 'p198 self-check: % must not be callable from the browser', v_fn;
    END IF;
  END LOOP;
END
$check$;

COMMIT;

-- Validate the two document_attachments CHECKs under SHARE UPDATE EXCLUSIVE (allowing concurrent reads/writes) and create the partial index
-- outside the main DDL transaction (CONCURRENTLY cannot be used because tests/db/complaints-198.test.ts strips BEGIN/COMMIT into one tx).
SET lock_timeout = '5s';
ALTER TABLE public.document_attachments VALIDATE CONSTRAINT document_attachments_one_parent;
ALTER TABLE public.document_attachments VALIDATE CONSTRAINT document_attachments_in_parent_folder;
CREATE INDEX IF NOT EXISTS idx_document_attachments_complaint ON public.document_attachments (complaint_id, created_at) WHERE complaint_id IS NOT NULL;
RESET lock_timeout;
