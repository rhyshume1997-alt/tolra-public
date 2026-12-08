-- p187 (proposed release 187): inbound e-mail attachments kept in Tolra (Integrations, module 6; plan "email to invoice, never leave the
-- app", PR 6, approved by Rhys 7 Dec 2026). Owner: Rhys Hume. PROPOSAL ONLY. Not applied to production or anywhere hosted. Rehearsal
-- record: supabase/proposals/p187_inbound_email_attachments.rehearsal.md. Rollback: supabase/proposals/p187_inbound_email_attachments.rollback.sql.
-- Needs 031 (inbound_emails) and 015 (enforce_same_org_parent) already applied; refuses, changing nothing, if either is missing.
--
-- WHY: an RFQ e-mail's drawings, PDFs, STEP files and customer POs stay in Microsoft 365. Today the app fetches them live from Microsoft
--   each time someone clicks Open or Attach (lib/rfq-intake/attachments-server.ts). If the mail is deleted or moved out of reach, or the
--   connection lapses, the file is gone from the RFQ. This keeps a copy in Tolra the first time it is fetched.
-- WHAT IT ADDS (nothing existing is changed or removed):
--   a. public.inbound_email_attachments: one row per kept attachment of a stored inbound e-mail (its Graph attachment id, name, declared
--      type, size up to 30 MB, the private storage path and the file's SHA-256). Same-company trigger on the e-mail (015's form). One row
--      per (e-mail, attachment). The storage path must sit in the company's own folder.
--   b. Row rules: admin and office of the company READ their own rows (never a support session: p178's condition). The browser roles have
--      no INSERT, UPDATE or DELETE privilege at all: only the server (service role) writes, after it has fetched the file from Microsoft
--      for a signed-in admin or office person of that company.
--   c. The private bucket 'inbound-email-attachments' (30 MB per file; any type, because STEP and other CAD files are kept too; never
--      public). One SELECT rule: admin and office of the company read objects in their own company's folder (not support sessions).
--      RESTRICTIVE rules take INSERT, UPDATE and DELETE away from the browser roles, so a broader rule added later still can't write it.
--      The app serves files through /api/mail/attachments/file (PDF/images inline, everything else as a download, sandboxed).
-- NOT CHANGED: inbound_emails, 031's and 127's functions, the quote-attachments and job-drawings buckets and their rules, any existing
--   policy, grant or row. No e-mail is read or sent by this file. The app keeps working without it (live from Microsoft).
-- Idempotent (apply twice = same result), one transaction, self-checked at the end. INPUTS: the database. OUTPUTS: the table, its rules,
-- the bucket and its rules.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- ---- 0. Needs 031 and 015 (refuses, changing nothing, otherwise) --------------------------------------------------------------------
DO $needs$
BEGIN
  IF to_regclass('public.inbound_emails') IS NULL OR to_regclass('public.organizations') IS NULL
     OR to_regprocedure('public.enforce_same_org_parent()') IS NULL
     OR to_regprocedure('public.current_user_organization_id()') IS NULL OR to_regprocedure('public.has_org_role(text[])') IS NULL
     OR to_regprocedure('public.my_session()') IS NULL THEN
    RAISE EXCEPTION 'p187 needs 015 and 031 applied first; nothing was changed';
  END IF;
END
$needs$;

-- ---- 1. The table -------------------------------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.inbound_email_attachments (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id     UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  inbound_email_id    UUID NOT NULL REFERENCES public.inbound_emails(id) ON DELETE CASCADE,
  graph_attachment_id TEXT NOT NULL CHECK (char_length(graph_attachment_id) BETWEEN 1 AND 1024),
  file_name           TEXT NOT NULL CHECK (char_length(btrim(file_name)) BETWEEN 1 AND 255),
  content_type        TEXT CHECK (content_type IS NULL OR char_length(content_type) <= 255),
  size_bytes          BIGINT NOT NULL CHECK (size_bytes BETWEEN 0 AND 31457280),
  is_inline           BOOLEAN NOT NULL DEFAULT FALSE,
  storage_path        TEXT CHECK (storage_path IS NULL OR char_length(storage_path) BETWEEN 1 AND 500),
  sha256              TEXT CHECK (sha256 IS NULL OR sha256 ~ '^[0-9a-f]{64}$'),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT inbound_email_attachments_one_per_attachment UNIQUE (inbound_email_id, graph_attachment_id),
  CONSTRAINT inbound_email_attachments_in_company_folder CHECK (storage_path IS NULL OR split_part(storage_path, '/', 1) = organization_id::TEXT)
);
CREATE INDEX IF NOT EXISTS idx_inbound_email_attachments_org_email ON public.inbound_email_attachments (organization_id, inbound_email_id);

-- The e-mail must be the same company's (015's form: fires only when the link or the organisation changes).
DROP TRIGGER IF EXISTS zz_same_org_inbound_email_id ON public.inbound_email_attachments;
CREATE TRIGGER zz_same_org_inbound_email_id BEFORE INSERT OR UPDATE OF inbound_email_id, organization_id ON public.inbound_email_attachments
  FOR EACH ROW EXECUTE FUNCTION public.enforce_same_org_parent('inbound_emails', 'inbound_email_id');

-- ---- 2. Row rules: admin and office read their own company's rows; only the server writes ----------------------------------------------
ALTER TABLE public.inbound_email_attachments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.inbound_email_attachments FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.inbound_email_attachments TO authenticated;
GRANT ALL ON public.inbound_email_attachments TO service_role;
DROP POLICY IF EXISTS "inbound email attachments read" ON public.inbound_email_attachments;
CREATE POLICY "inbound email attachments read" ON public.inbound_email_attachments FOR SELECT TO authenticated
  USING (organization_id = (SELECT public.current_user_organization_id())
         AND (SELECT public.has_org_role(ARRAY['admin', 'office']))
         AND (SELECT CASE WHEN auth.uid() IS NULL THEN FALSE ELSE NOT coalesce((public.my_session() ->> 'support')::BOOLEAN, FALSE) END));

-- ---- 3. The private bucket and its rules ------------------------------------------------------------------------------------------------
DO $bucket$
BEGIN
  IF to_regclass('storage.buckets') IS NULL OR to_regclass('storage.objects') IS NULL THEN
    RAISE EXCEPTION 'p187 needs the storage schema; nothing was changed';
  END IF;
  INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  VALUES ('inbound-email-attachments', 'inbound-email-attachments', FALSE, 31457280, NULL)
  ON CONFLICT (id) DO UPDATE SET public = FALSE, file_size_limit = 31457280, allowed_mime_types = NULL;

  DROP POLICY IF EXISTS "inbound email attachments: own company folder read" ON storage.objects;
  CREATE POLICY "inbound email attachments: own company folder read" ON storage.objects FOR SELECT TO authenticated
    USING (bucket_id = 'inbound-email-attachments'
           AND (storage.foldername(name))[1] = public.current_user_organization_id()::TEXT
           AND public.has_org_role(ARRAY['admin', 'office'])
           AND (CASE WHEN auth.uid() IS NULL THEN FALSE ELSE NOT coalesce((public.my_session() ->> 'support')::BOOLEAN, FALSE) END));
  DROP POLICY IF EXISTS "inbound email attachments: not uploaded from the browser" ON storage.objects;
  CREATE POLICY "inbound email attachments: not uploaded from the browser" ON storage.objects AS RESTRICTIVE FOR INSERT TO authenticated
    WITH CHECK (bucket_id <> 'inbound-email-attachments');
  DROP POLICY IF EXISTS "inbound email attachments: not changed from the browser" ON storage.objects;
  CREATE POLICY "inbound email attachments: not changed from the browser" ON storage.objects AS RESTRICTIVE FOR UPDATE TO authenticated
    USING (bucket_id <> 'inbound-email-attachments') WITH CHECK (bucket_id <> 'inbound-email-attachments');
  DROP POLICY IF EXISTS "inbound email attachments: not deleted from the browser" ON storage.objects;
  CREATE POLICY "inbound email attachments: not deleted from the browser" ON storage.objects AS RESTRICTIVE FOR DELETE TO authenticated
    USING (bucket_id <> 'inbound-email-attachments');
END
$bucket$;

COMMENT ON TABLE public.inbound_email_attachments IS
  'p187: attachments of stored inbound e-mails kept in the private bucket inbound-email-attachments; written by the server only; admin and office read their own company''s.';

-- ---- 4. Self-check (anything unexpected stops the release and nothing of p187 is kept) -------------------------------------------------
DO $check$
DECLARE
  v_rel REGCLASS := to_regclass('public.inbound_email_attachments');
BEGIN
  IF v_rel IS NULL OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid = v_rel) THEN
    RAISE EXCEPTION 'p187 self-check: inbound_email_attachments missing or without row security';
  END IF;
  IF has_table_privilege('authenticated', v_rel, 'INSERT') OR has_table_privilege('authenticated', v_rel, 'UPDATE')
     OR has_table_privilege('authenticated', v_rel, 'DELETE') OR has_table_privilege('anon', v_rel, 'SELECT') THEN
    RAISE EXCEPTION 'p187 self-check: the browser roles must only read inbound_email_attachments';
  END IF;
  IF (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'inbound_email_attachments') <> 1 THEN
    RAISE EXCEPTION 'p187 self-check: inbound_email_attachments must have exactly one (read) policy';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM storage.buckets WHERE id = 'inbound-email-attachments' AND public = FALSE AND file_size_limit = 31457280) THEN
    RAISE EXCEPTION 'p187 self-check: the private bucket is missing or public';
  END IF;
  IF (SELECT count(*) FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname LIKE 'inbound email attachments:%') <> 4 THEN
    RAISE EXCEPTION 'p187 self-check: the bucket must have its four rules';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'zz_same_org_inbound_email_id' AND tgrelid = v_rel AND NOT tgisinternal) THEN
    RAISE EXCEPTION 'p187 self-check: the same-company trigger is missing';
  END IF;
END
$check$;

COMMIT;
