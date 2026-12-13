-- p196 (proposed release 196, Track F reserved 191 to 196): a file box for supplier and quality paperwork that has no purchase order to sit on
-- yet: a supplier bill or credit note, a supplier statement, a supplier quote, or a complaint photo. Design: docs/plans/SUPPLIER_SIDE.md.
-- PROPOSAL ONLY. Not applied to production or to any hosted database. Not yet rehearsed: supabase/proposals/p196_filed_documents.rehearsal.md is the plan.
-- Rollback: supabase/proposals/p196_filed_documents.rollback.sql (refuses while any filed document exists).
--
-- WHAT IT IS: one row per stored file in the new private bucket filed-documents, at <organization_id>/<kind>/<file>. Copied from 067
--   (document_attachments): admin and office of the company read and add; a file is never changed. Unlike 067 a row is never removed by a
--   browser session (a bill or complaint may point at it later: p193, p194, p195); an unregistered upload can still be removed (the app's
--   compensating delete when the row insert fails). A file that came from an email (Track C) is NOT copied here: the screens point at Track C's
--   inbound_email_attachments instead. This box is for files a person uploads by hand.
-- INPUTS: none. OUTPUTS (all new): public.filed_documents, public.filed_documents_kind_allowed(text), the private bucket filed-documents and its
--   six storage policies (select, insert, delete-unregistered, and three RESTRICTIVE ones: no change, no delete of a registered file, no support).
-- WHO: admin and office of the session's company. Not workshop or viewer. Ordinary and elevated support sessions may read own-company row
--   metadata (as 036 gives support the admin role for reading), but may not register a file or read, upload, change or delete any stored object.
--   Second step for admins (the existing admin_mfa trigger).
-- SWITCH IN SQL: adding a row or a file needs the company switch of its kind in organization_settings.hidden_nav (supplier-bill, supplier-credit
--   and supplier-statement: 'supplier-bills:on'; supplier-quote: 'supplier-quotes:on'; complaint: 'complaints:on'), and, for the four supplier kinds,
--   section_allowed('purchase-orders') as 067 and p191 to p194 do. So a company with every switch off can't store files by calling the API directly
--   (which would also block this file's rollback). Reading needs no switch (files stay readable after a switch is turned off). The rows and files
--   are limited to the person's own company and to admin and office. A RESTRICTIVE rule stops any browser session changing a file, and deleting a
--   file that has a row (a registered file); only an unregistered upload can be removed (the app's clean-up).
-- MUST NOT CHANGE: any existing table, policy, bucket, function or grant (the storage policies added are new names and touch only this bucket).
-- NOTE for the data wipe: OPERATIONAL data (organization_id); delete the rows and the bucket's objects for the company together.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $needs$
BEGIN
  IF to_regclass('public.inbound_emails') IS NULL OR to_regprocedure('public.has_org_role(text[])') IS NULL
     OR to_regprocedure('public.enforce_same_org_parent()') IS NULL OR to_regprocedure('public.support_readonly_guard()') IS NULL
     OR to_regprocedure('public.require_admin_mfa_guard()') IS NULL OR to_regprocedure('public.my_session()') IS NULL
     OR to_regprocedure('public.section_allowed(text)') IS NULL OR to_regprocedure('public.current_user_organization_id()') IS NULL
     OR to_regclass('public.organization_settings') IS NULL THEN
    RAISE EXCEPTION 'p196 needs inbound_emails (031), organization_settings and the access helpers';
  END IF;
END
$needs$;

-- May the caller's company add a file of this kind? p_kind is the table value (supplier_bill) or the folder name (supplier-bill). Switch off, a
-- missing settings row, a null list or another marker all mean NO. Unknown kind: NO. Reads nothing but the caller's own company's settings.
CREATE OR REPLACE FUNCTION public.filed_documents_kind_allowed(p_kind TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT CASE
    WHEN replace(p_kind, '-', '_') IN ('supplier_bill', 'supplier_credit', 'supplier_statement')
      THEN public.section_allowed('purchase-orders') AND coalesce((SELECT 'supplier-bills:on' = ANY (s.hidden_nav) FROM public.organization_settings s
                                                                  WHERE s.organization_id = public.current_user_organization_id()), FALSE)
    WHEN replace(p_kind, '-', '_') = 'supplier_quote'
      THEN public.section_allowed('purchase-orders') AND coalesce((SELECT 'supplier-quotes:on' = ANY (s.hidden_nav) FROM public.organization_settings s
                                                                  WHERE s.organization_id = public.current_user_organization_id()), FALSE)
    WHEN replace(p_kind, '-', '_') = 'complaint'
      THEN coalesce((SELECT 'complaints:on' = ANY (s.hidden_nav) FROM public.organization_settings s
                     WHERE s.organization_id = public.current_user_organization_id()), FALSE)
    ELSE FALSE
  END
$$;
REVOKE ALL ON FUNCTION public.filed_documents_kind_allowed(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.filed_documents_kind_allowed(TEXT) TO authenticated;

CREATE TABLE IF NOT EXISTS public.filed_documents (
  id                           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id              UUID NOT NULL REFERENCES public.organizations(id),
  kind                         TEXT NOT NULL CONSTRAINT filed_documents_kind
                                 CHECK (kind IN ('supplier_bill', 'supplier_credit', 'supplier_statement', 'supplier_quote', 'complaint')),
  file_name                    TEXT NOT NULL CONSTRAINT filed_documents_file_name CHECK (char_length(btrim(file_name)) BETWEEN 1 AND 255),
  storage_path                 TEXT NOT NULL UNIQUE CONSTRAINT filed_documents_path_length CHECK (char_length(storage_path) BETWEEN 1 AND 500),
  mime_type                    TEXT CONSTRAINT filed_documents_mime CHECK (mime_type IS NULL OR mime_type IN ('application/pdf', 'image/png', 'image/jpeg', 'image/webp')),
  size_bytes                   BIGINT CONSTRAINT filed_documents_size CHECK (size_bytes IS NULL OR (size_bytes > 0 AND size_bytes <= 20971520)),
  inbound_email_id             UUID REFERENCES public.inbound_emails(id) ON DELETE SET NULL,
  uploaded_by                  UUID NOT NULL DEFAULT auth.uid(),
  created_at                   TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT filed_documents_in_kind_folder CHECK (
    starts_with(storage_path, organization_id::TEXT || '/' || replace(kind, '_', '-') || '/')
    AND char_length(storage_path) > char_length(organization_id::TEXT || '/' || replace(kind, '_', '-') || '/'))
);
CREATE INDEX IF NOT EXISTS idx_filed_documents_org ON public.filed_documents (organization_id, kind, created_at);

ALTER TABLE public.filed_documents ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.filed_documents FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.filed_documents TO authenticated;
DROP POLICY IF EXISTS "filed_documents rbac select" ON public.filed_documents;
CREATE POLICY "filed_documents rbac select" ON public.filed_documents FOR SELECT TO authenticated
  USING (organization_id = (SELECT public.current_user_organization_id()) AND (SELECT public.has_org_role(ARRAY['admin', 'office']))
         AND (kind = 'complaint' OR (SELECT public.section_allowed('purchase-orders'))));
DROP POLICY IF EXISTS "filed_documents rbac insert" ON public.filed_documents;
CREATE POLICY "filed_documents rbac insert" ON public.filed_documents FOR INSERT TO authenticated
  WITH CHECK (organization_id = (SELECT public.current_user_organization_id()) AND uploaded_by = auth.uid() AND (SELECT public.has_org_role(ARRAY['admin', 'office']))
              AND (SELECT public.filed_documents_kind_allowed(kind))
              AND (CASE WHEN auth.uid() IS NULL THEN FALSE ELSE NOT coalesce((public.my_session() ->> 'support')::BOOLEAN, FALSE) END));

DROP TRIGGER IF EXISTS zz_same_org_inbound_email_id ON public.filed_documents;
CREATE TRIGGER zz_same_org_inbound_email_id BEFORE INSERT OR UPDATE ON public.filed_documents
  FOR EACH ROW EXECUTE FUNCTION public.enforce_same_org_parent('inbound_emails', 'inbound_email_id');
DROP TRIGGER IF EXISTS support_read_only ON public.filed_documents;
CREATE TRIGGER support_read_only BEFORE INSERT OR UPDATE OR DELETE ON public.filed_documents
  FOR EACH STATEMENT EXECUTE FUNCTION public.support_readonly_guard();
DROP TRIGGER IF EXISTS admin_mfa ON public.filed_documents;
CREATE TRIGGER admin_mfa BEFORE INSERT OR UPDATE OR DELETE ON public.filed_documents
  FOR EACH STATEMENT EXECUTE FUNCTION public.require_admin_mfa_guard();

-- The bucket and its rules (067's pattern, support-session read aligned with p187). Skipped, with a notice, where there is no storage schema (plain Postgres tests).
DO $do$
BEGIN
  IF to_regclass('storage.objects') IS NULL OR to_regclass('storage.buckets') IS NULL THEN
    RAISE NOTICE 'p196: storage schema not found, skipping the filed-documents bucket';
    RETURN;
  END IF;
  INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  VALUES ('filed-documents', 'filed-documents', FALSE, 20971520, ARRAY['application/pdf', 'image/png', 'image/jpeg', 'image/webp'])
  ON CONFLICT (id) DO UPDATE SET public = FALSE, file_size_limit = 20971520, allowed_mime_types = ARRAY['application/pdf', 'image/png', 'image/jpeg', 'image/webp'];

  DROP POLICY IF EXISTS "filed-documents org select" ON storage.objects;
  CREATE POLICY "filed-documents org select" ON storage.objects FOR SELECT TO authenticated
    USING (bucket_id = 'filed-documents'
           AND (storage.foldername(name))[1] = public.current_user_organization_id()::TEXT
           AND public.has_org_role(ARRAY['admin', 'office'])
           AND ((storage.foldername(name))[2] = 'complaint' OR public.section_allowed('purchase-orders'))
           AND (CASE WHEN auth.uid() IS NULL THEN FALSE ELSE NOT coalesce((public.my_session() ->> 'support')::BOOLEAN, FALSE) END));
  DROP POLICY IF EXISTS "filed-documents org insert" ON storage.objects;
  CREATE POLICY "filed-documents org insert" ON storage.objects FOR INSERT TO authenticated
    WITH CHECK (bucket_id = 'filed-documents'
                AND (storage.foldername(name))[1] = public.current_user_organization_id()::TEXT
                AND (storage.foldername(name))[2] IN ('supplier-bill', 'supplier-credit', 'supplier-statement', 'supplier-quote', 'complaint')
                AND public.has_org_role(ARRAY['admin', 'office'])
                AND public.filed_documents_kind_allowed((storage.foldername(name))[2]));
  -- Only an upload with no row (the app's clean-up when registering it failed). A registered file is never deleted by a browser session.
  DROP POLICY IF EXISTS "filed-documents org delete unregistered" ON storage.objects;
  CREATE POLICY "filed-documents org delete unregistered" ON storage.objects FOR DELETE TO authenticated
    USING (bucket_id = 'filed-documents'
           AND (storage.foldername(name))[1] = public.current_user_organization_id()::TEXT
           AND public.has_org_role(ARRAY['admin', 'office'])
           AND ((storage.foldername(name))[2] = 'complaint' OR public.section_allowed('purchase-orders'))
           AND NOT EXISTS (SELECT 1 FROM public.filed_documents d WHERE d.storage_path = objects.name));
  -- RESTRICTIVE (067 / p187's pattern): whatever permissive rule is added later, a browser session can't change a file here or delete a registered one.
  DROP POLICY IF EXISTS "filed-documents not changed from the browser" ON storage.objects;
  CREATE POLICY "filed-documents not changed from the browser" ON storage.objects AS RESTRICTIVE FOR UPDATE TO authenticated
    USING (bucket_id <> 'filed-documents') WITH CHECK (bucket_id <> 'filed-documents');
  DROP POLICY IF EXISTS "filed-documents registered not deleted from the browser" ON storage.objects;
  CREATE POLICY "filed-documents registered not deleted from the browser" ON storage.objects AS RESTRICTIVE FOR DELETE TO authenticated
    USING (bucket_id <> 'filed-documents' OR NOT EXISTS (SELECT 1 FROM public.filed_documents d WHERE d.storage_path = objects.name));
  -- Restrictive for ALL commands: no other permissive rule can let a support session (ordinary or elevated) read, upload, replace, move or delete
  -- a file here. WITH CHECK also covers moving an object into the bucket.
  DROP POLICY IF EXISTS "filed-documents no support" ON storage.objects;
  CREATE POLICY "filed-documents no support" ON storage.objects AS RESTRICTIVE FOR ALL TO authenticated
    USING (bucket_id IS DISTINCT FROM 'filed-documents' OR (CASE WHEN auth.uid() IS NULL THEN FALSE ELSE NOT coalesce((public.my_session() ->> 'support')::BOOLEAN, FALSE) END))
    WITH CHECK (bucket_id IS DISTINCT FROM 'filed-documents' OR (CASE WHEN auth.uid() IS NULL THEN FALSE ELSE NOT coalesce((public.my_session() ->> 'support')::BOOLEAN, FALSE) END));
END
$do$;

DO $check$
BEGIN
  IF to_regclass('public.filed_documents') IS NULL
     OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.filed_documents'::regclass)
     OR (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'filed_documents') <> 2
     OR has_table_privilege('authenticated', 'public.filed_documents', 'UPDATE, DELETE, TRUNCATE')
     OR has_table_privilege('anon', 'public.filed_documents', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE') THEN
    RAISE EXCEPTION 'p196 self-check failed: public.filed_documents is not as written';
  END IF;
  IF to_regprocedure('public.filed_documents_kind_allowed(text)') IS NULL
     OR has_function_privilege('anon', 'public.filed_documents_kind_allowed(text)', 'EXECUTE')
     OR public.filed_documents_kind_allowed('drawings') THEN
    RAISE EXCEPTION 'p196 self-check failed: public.filed_documents_kind_allowed is not as written';
  END IF;
  -- Where there is a storage schema: the bucket is private with its limits, and all six rules are there (the three RESTRICTIVE ones restrictive).
  IF to_regclass('storage.objects') IS NOT NULL AND to_regclass('storage.buckets') IS NOT NULL THEN
    IF (SELECT count(*) FROM storage.buckets WHERE id = 'filed-documents' AND NOT public AND file_size_limit = 20971520) <> 1
       OR (SELECT count(*) FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects'
             AND policyname IN ('filed-documents org select', 'filed-documents org insert', 'filed-documents org delete unregistered')) <> 3
       OR (SELECT count(*) FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects' AND permissive = 'RESTRICTIVE'
             AND policyname IN ('filed-documents not changed from the browser', 'filed-documents registered not deleted from the browser', 'filed-documents no support')) <> 3 THEN
      RAISE EXCEPTION 'p196 self-check failed: the filed-documents bucket or its storage rules are not as written';
    END IF;
  END IF;
END
$check$;
COMMIT;
