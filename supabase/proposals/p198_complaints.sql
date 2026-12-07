-- p198 (proposed release 198; Track F addendum m, built by Track B): customer complaints and returns. Owner: Rhys Hume. PROPOSAL ONLY.
-- Not applied anywhere. Rehearsal note: supabase/proposals/p198_complaints.rehearsal.md. Rollback: supabase/proposals/p198_complaints.rollback.sql.
-- Needs 031 (inbound_emails), 067 (document_attachments and its bucket), 117 (job_problems and report_job_problem) and the 033/035/036 helpers;
-- refuses, changing nothing, if they are missing.
--
-- WHY: a customer complaint or return is handled today in someone's mailbox and memory. Nothing links it to the customer, the job and the
--   invoice, nothing says whether it is open, and an NCR raised for it is not tied back to it. ISO 9001 (8.2.1, 8.7, 9.1.2) asks for all three.
-- WHAT IT ADDS:
--   1. public.complaints_on(): whether the caller's company has the switch 'complaints:on' in organization_settings.hidden_nav (a missing row,
--      a null list or other markers all mean OFF), read the same way p165 reads 'issues:on' and p180 reads 'outsourced-jobs:on'.
--   2. public.complaints: one complaint or return (kind), linked to a customer, a job and an invoice (all optional, all the same company), with a
--      status (open, investigating, resolved, closed), a description, the customer's e-mail, the NCR raised for it (job_problems.id) and the inbox
--      e-mail it came from (inbound_emails.id, at most one complaint per e-mail). Admin and office of the company read, add and change them;
--      nobody deletes one (the record is kept). Every write is refused with 42501 HINT 'switch_off' while the switch is off (browser roles).
--      Same-company links (enforce_same_org_parent), row audit, support read-only and admin second step, as 067 does.
--   3. public.raise_complaint_ncr(complaint, request id): raises the NCR on the complaint's job through 117's report_job_problem (reason
--      'quality', the description as the note) and stores the problem's id on the complaint in the same transaction. Asked twice, it returns the
--      same NCR. It needs a linked job (an NCR in the register is a job's record).
--   4. document_attachments gains complaint_id: a file can belong to a complaint (folder <company>/complaints/<complaint id>/...), read, added
--      and removed by admin and office; added only while the switch is on. 067's own policies are NOT changed: three new policies cover complaint
--      files only, and three new storage policies cover the complaints folder only.
-- NOT CHANGED: any existing table's data, 067's policies, storage policies or guard, 117's functions, inbound_emails, email_history, any grant
--   on an existing object. Idempotent (apply twice = same result), one transaction, self-checked at the end. INPUTS: the database. OUTPUTS: the
--   objects above.
BEGIN;

-- ---- 0. Needs 031, 067, 117 and the helpers (refuses, changing nothing, otherwise) -------------------------------------------------------
DO $needs$
BEGIN
  IF to_regclass('public.customers') IS NULL OR to_regclass('public.jobs') IS NULL OR to_regclass('public.invoices') IS NULL
       OR to_regclass('public.inbound_emails') IS NULL OR to_regclass('public.job_problems') IS NULL
       OR to_regclass('public.document_attachments') IS NULL OR to_regclass('public.organization_settings') IS NULL
       OR to_regprocedure('public.report_job_problem(uuid,text,text,uuid)') IS NULL
       OR to_regprocedure('public.enforce_same_org_parent()') IS NULL OR to_regprocedure('public.support_readonly_guard()') IS NULL
       OR to_regprocedure('public.require_admin_mfa_guard()') IS NULL OR to_regprocedure('security_audit.log_row_change()') IS NULL
       OR to_regprocedure('public.current_user_organization_id()') IS NULL OR to_regprocedure('public.has_org_role(text[])') IS NULL THEN
    RAISE EXCEPTION 'p198 needs 031, 067, 117 and the 033/035/036 helpers applied first; nothing was changed';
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
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL DEFAULT public.current_user_organization_id() REFERENCES public.organizations(id),
  kind            TEXT NOT NULL DEFAULT 'complaint' CHECK (kind IN ('complaint', 'return')),
  status          TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'investigating', 'resolved', 'closed')),
  description     TEXT NOT NULL CHECK (length(btrim(description)) BETWEEN 1 AND 4000),
  customer_email  TEXT CHECK (customer_email IS NULL OR (length(customer_email) <= 254 AND customer_email ~ '^[^@[:space:]]+@[^@[:space:]]+$')),
  customer_id     UUID REFERENCES public.customers(id) ON DELETE SET NULL,
  job_id          UUID REFERENCES public.jobs(id) ON DELETE SET NULL,
  invoice_id      UUID REFERENCES public.invoices(id) ON DELETE SET NULL,
  ncr_problem_id  UUID REFERENCES public.job_problems(id) ON DELETE SET NULL,
  source_email_id UUID REFERENCES public.inbound_emails(id) ON DELETE SET NULL,
  created_by      UUID DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  closed_at       TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_complaints_org_created ON public.complaints (organization_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_complaints_org_status ON public.complaints (organization_id, status);
CREATE INDEX IF NOT EXISTS idx_complaints_customer ON public.complaints (customer_id) WHERE customer_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_complaints_job ON public.complaints (job_id) WHERE job_id IS NOT NULL;
-- One complaint per inbox e-mail: a double click on "New complaint from this email" can't make two.
CREATE UNIQUE INDEX IF NOT EXISTS uq_complaints_source_email ON public.complaints (source_email_id) WHERE source_email_id IS NOT NULL;

ALTER TABLE public.complaints ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "complaints rbac select" ON public.complaints;
CREATE POLICY "complaints rbac select" ON public.complaints FOR SELECT TO authenticated
  USING (organization_id = (SELECT public.current_user_organization_id()) AND (SELECT public.has_org_role(ARRAY['admin', 'office'])));
DROP POLICY IF EXISTS "complaints rbac insert" ON public.complaints;
CREATE POLICY "complaints rbac insert" ON public.complaints FOR INSERT TO authenticated
  WITH CHECK (organization_id = (SELECT public.current_user_organization_id()) AND created_by = (SELECT auth.uid())
              AND (SELECT public.has_org_role(ARRAY['admin', 'office'])));
DROP POLICY IF EXISTS "complaints rbac update" ON public.complaints;
CREATE POLICY "complaints rbac update" ON public.complaints FOR UPDATE TO authenticated
  USING (organization_id = (SELECT public.current_user_organization_id()) AND (SELECT public.has_org_role(ARRAY['admin', 'office'])))
  WITH CHECK (organization_id = (SELECT public.current_user_organization_id()) AND (SELECT public.has_org_role(ARRAY['admin', 'office'])));
-- No DELETE policy and no DELETE grant: a complaint is kept.
REVOKE ALL ON public.complaints FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.complaints TO authenticated;

-- The switch, the fields that never change, the NCR link set once, and the dates.
CREATE OR REPLACE FUNCTION public.complaints_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF current_user IN ('anon', 'authenticated') AND NOT public.complaints_on() THEN
    RAISE EXCEPTION 'Complaints is switched off for this company' USING ERRCODE = '42501', HINT = 'switch_off';
  END IF;
  NEW.customer_email := nullif(lower(btrim(NEW.customer_email)), '');
  NEW.description := btrim(NEW.description);
  IF TG_OP = 'UPDATE' THEN
    -- Browser roles only: a foreign key's ON DELETE SET NULL (an inbox e-mail, a Problem or a login removed) runs as the table owner and
    -- must still go through.
    IF current_user IN ('anon', 'authenticated') THEN
      IF NEW.organization_id IS DISTINCT FROM OLD.organization_id OR NEW.created_by IS DISTINCT FROM OLD.created_by
         OR NEW.created_at IS DISTINCT FROM OLD.created_at OR NEW.source_email_id IS DISTINCT FROM OLD.source_email_id THEN
        RAISE EXCEPTION 'The company, creator, date and source e-mail of a complaint can''t be changed' USING ERRCODE = '42501';
      END IF;
      IF OLD.ncr_problem_id IS NOT NULL AND NEW.ncr_problem_id IS DISTINCT FROM OLD.ncr_problem_id THEN
        RAISE EXCEPTION 'The NCR raised for this complaint can''t be changed' USING ERRCODE = '42501';
      END IF;
    END IF;
    NEW.updated_at := now();
  ELSE
    NEW.created_at := now();
    NEW.updated_at := NEW.created_at;
  END IF;
  IF NEW.status IN ('resolved', 'closed') THEN
    NEW.closed_at := CASE WHEN TG_OP = 'UPDATE' AND OLD.status IN ('resolved', 'closed') THEN OLD.closed_at ELSE now() END;
  ELSE
    NEW.closed_at := NULL;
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
DROP TRIGGER IF EXISTS zz_same_org_ncr_problem_id ON public.complaints;
CREATE TRIGGER zz_same_org_ncr_problem_id BEFORE INSERT OR UPDATE ON public.complaints
  FOR EACH ROW EXECUTE FUNCTION public.enforce_same_org_parent('job_problems', 'ncr_problem_id');
DROP TRIGGER IF EXISTS zz_same_org_source_email_id ON public.complaints;
CREATE TRIGGER zz_same_org_source_email_id BEFORE INSERT OR UPDATE ON public.complaints
  FOR EACH ROW EXECUTE FUNCTION public.enforce_same_org_parent('inbound_emails', 'source_email_id');
DROP TRIGGER IF EXISTS audit_complaints_changes ON public.complaints;
CREATE TRIGGER audit_complaints_changes AFTER INSERT OR UPDATE OR DELETE ON public.complaints
  FOR EACH ROW EXECUTE FUNCTION security_audit.log_row_change();
DROP TRIGGER IF EXISTS support_read_only ON public.complaints;
CREATE TRIGGER support_read_only BEFORE INSERT OR UPDATE OR DELETE ON public.complaints
  FOR EACH STATEMENT EXECUTE FUNCTION public.support_readonly_guard();
DROP TRIGGER IF EXISTS admin_mfa ON public.complaints;
CREATE TRIGGER admin_mfa BEFORE INSERT OR UPDATE OR DELETE ON public.complaints
  FOR EACH STATEMENT EXECUTE FUNCTION public.require_admin_mfa_guard();

-- ---- 3. Raise NCR: one Problem on the complaint's job, linked back, in one step ----------------------------------------------------------
CREATE OR REPLACE FUNCTION public.raise_complaint_ncr(p_complaint UUID, p_request_id UUID)
RETURNS UUID
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org     UUID := public.current_user_organization_id();
  v_c       public.complaints%ROWTYPE;
  v_problem UUID;
BEGIN
  IF v_org IS NULL OR NOT public.has_org_role(ARRAY['admin', 'office']) THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  IF NOT public.complaints_on() THEN
    RAISE EXCEPTION 'Complaints is switched off for this company' USING ERRCODE = '42501', HINT = 'switch_off';
  END IF;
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
  IF v_c.job_id IS NULL THEN
    RAISE EXCEPTION 'Link the complaint to a job first: an NCR is raised on a job.' USING ERRCODE = '22023';
  END IF;
  v_problem := public.report_job_problem(v_c.job_id, 'quality', left('Customer ' || v_c.kind || ': ' || v_c.description, 500), p_request_id);
  UPDATE public.complaints c SET ncr_problem_id = v_problem, status = CASE WHEN c.status = 'open' THEN 'investigating' ELSE c.status END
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
  CHECK (num_nonnulls(delivery_note_id, purchase_order_id, complaint_id) = 1);
ALTER TABLE public.document_attachments DROP CONSTRAINT IF EXISTS document_attachments_in_parent_folder;
ALTER TABLE public.document_attachments ADD CONSTRAINT document_attachments_in_parent_folder CHECK (
  (delivery_note_id IS NOT NULL AND starts_with(storage_path, organization_id::TEXT || '/delivery-notes/' || delivery_note_id::TEXT || '/')
     AND length(storage_path) > length(organization_id::TEXT || '/delivery-notes/' || delivery_note_id::TEXT || '/'))
  OR (purchase_order_id IS NOT NULL AND starts_with(storage_path, organization_id::TEXT || '/purchase-orders/' || purchase_order_id::TEXT || '/')
     AND length(storage_path) > length(organization_id::TEXT || '/purchase-orders/' || purchase_order_id::TEXT || '/'))
  OR (complaint_id IS NOT NULL AND starts_with(storage_path, organization_id::TEXT || '/complaints/' || complaint_id::TEXT || '/')
     AND length(storage_path) > length(organization_id::TEXT || '/complaints/' || complaint_id::TEXT || '/')));
CREATE INDEX IF NOT EXISTS idx_document_attachments_complaint ON public.document_attachments (complaint_id, created_at) WHERE complaint_id IS NOT NULL;

-- 067's three policies need delivery_note_id or purchase_order_id, so they never cover a complaint's file; these three cover only those.
DROP POLICY IF EXISTS "document_attachments complaint select" ON public.document_attachments;
CREATE POLICY "document_attachments complaint select" ON public.document_attachments FOR SELECT TO authenticated
  USING (complaint_id IS NOT NULL AND organization_id = (SELECT public.current_user_organization_id())
         AND (SELECT public.has_org_role(ARRAY['admin', 'office'])));
DROP POLICY IF EXISTS "document_attachments complaint insert" ON public.document_attachments;
CREATE POLICY "document_attachments complaint insert" ON public.document_attachments FOR INSERT TO authenticated
  WITH CHECK (complaint_id IS NOT NULL AND organization_id = (SELECT public.current_user_organization_id()) AND uploaded_by = (SELECT auth.uid())
              AND (SELECT public.has_org_role(ARRAY['admin', 'office'])) AND (SELECT public.complaints_on()));
DROP POLICY IF EXISTS "document_attachments complaint delete" ON public.document_attachments;
CREATE POLICY "document_attachments complaint delete" ON public.document_attachments FOR DELETE TO authenticated
  USING (complaint_id IS NOT NULL AND organization_id = (SELECT public.current_user_organization_id())
         AND (SELECT public.has_org_role(ARRAY['admin', 'office'])));
DROP TRIGGER IF EXISTS zz_same_org_complaint_id ON public.document_attachments;
CREATE TRIGGER zz_same_org_complaint_id BEFORE INSERT OR UPDATE ON public.document_attachments
  FOR EACH ROW EXECUTE FUNCTION public.enforce_same_org_parent('complaints', 'complaint_id');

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
           AND (storage.foldername(name))[2] = 'complaints' AND public.has_org_role(ARRAY['admin', 'office']));
  DROP POLICY IF EXISTS "document-attachments complaints insert" ON storage.objects;
  CREATE POLICY "document-attachments complaints insert" ON storage.objects FOR INSERT TO authenticated
    WITH CHECK (bucket_id = 'document-attachments' AND (storage.foldername(name))[1] = public.current_user_organization_id()::TEXT
                AND (storage.foldername(name))[2] = 'complaints' AND public.has_org_role(ARRAY['admin', 'office']) AND public.complaints_on()
                AND EXISTS (SELECT 1 FROM public.complaints c
                            WHERE c.id::TEXT = (storage.foldername(name))[3] AND c.organization_id = public.current_user_organization_id()));
  DROP POLICY IF EXISTS "document-attachments complaints delete" ON storage.objects;
  CREATE POLICY "document-attachments complaints delete" ON storage.objects FOR DELETE TO authenticated
    USING (bucket_id = 'document-attachments' AND (storage.foldername(name))[1] = public.current_user_organization_id()::TEXT
           AND (storage.foldername(name))[2] = 'complaints' AND public.has_org_role(ARRAY['admin', 'office'])
           AND NOT EXISTS (SELECT 1 FROM public.document_attachments a WHERE a.storage_path = objects.name));
END
$storage$;

-- ---- 5. Self-check -------------------------------------------------------------------------------------------------------------------
DO $check$
DECLARE
  v_n INT;
BEGIN
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.complaints'::regclass) THEN
    RAISE EXCEPTION 'p198 self-check: row level security is not on for complaints';
  END IF;
  SELECT count(*) INTO v_n FROM pg_policies WHERE schemaname = 'public' AND tablename = 'complaints';
  IF v_n <> 3 THEN
    RAISE EXCEPTION 'p198 self-check: complaints has % policies, expected 3', v_n;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'complaints' AND cmd IN ('DELETE', 'ALL')) THEN
    RAISE EXCEPTION 'p198 self-check: complaints must have no delete policy';
  END IF;
  IF has_table_privilege('authenticated', 'public.complaints', 'DELETE') OR has_table_privilege('anon', 'public.complaints', 'SELECT') THEN
    RAISE EXCEPTION 'p198 self-check: complaints grants are wider than select, insert and update for authenticated';
  END IF;
  SELECT count(*) INTO v_n FROM pg_trigger WHERE tgrelid = 'public.complaints'::regclass AND NOT tgisinternal
     AND tgname IN ('complaints_guard', 'zz_same_org_customer_id', 'zz_same_org_job_id', 'zz_same_org_invoice_id', 'zz_same_org_ncr_problem_id',
                    'zz_same_org_source_email_id', 'audit_complaints_changes', 'support_read_only', 'admin_mfa');
  IF v_n <> 9 THEN
    RAISE EXCEPTION 'p198 self-check: complaints has % of its 9 triggers', v_n;
  END IF;
  IF pg_get_constraintdef((SELECT oid FROM pg_constraint WHERE conrelid = 'public.document_attachments'::regclass
                            AND conname = 'document_attachments_one_parent')) NOT LIKE '%complaint_id%' THEN
    RAISE EXCEPTION 'p198 self-check: document_attachments_one_parent does not include complaint_id';
  END IF;
  SELECT count(*) INTO v_n FROM pg_policies WHERE schemaname = 'public' AND tablename = 'document_attachments' AND policyname LIKE 'document_attachments complaint %';
  IF v_n <> 3 THEN
    RAISE EXCEPTION 'p198 self-check: document_attachments has % complaint policies, expected 3', v_n;
  END IF;
  IF has_function_privilege('anon', 'public.raise_complaint_ncr(uuid,uuid)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.raise_complaint_ncr(uuid,uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'p198 self-check: raise_complaint_ncr grants are wrong';
  END IF;
END
$check$;

COMMIT;
