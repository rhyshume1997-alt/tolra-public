-- Rollback of p196 (supabase/proposals/p196_filed_documents.sql). Drops ONLY what p196 added: the table public.filed_documents (its policies,
-- triggers, constraints and index go with it), public.filed_documents_kind_allowed(text), and the six storage policies on the filed-documents bucket.
-- The BUCKET ITSELF IS NOT DELETED HERE: a row in storage.buckets removed by SQL leaves the Storage service out of step on hosted Supabase (as p187's
-- rollback says). Once this has run, delete the empty bucket through the Storage API or the dashboard (Storage > filed-documents > Delete bucket).
-- REFUSES, changing nothing, while any filed document row exists, or while the bucket holds any object: the files are the company's own paperwork
-- and this file never deletes records or files. Run p193, p194 and p195's rollbacks first if applied (they may point at filed documents).
-- Safe to run when p196 is absent and safe to run twice. Inputs: the database. Outputs: one table, one function and six storage policies removed.
-- Must not change: anything else. Production only with a separate yes.
BEGIN;
SET LOCAL lock_timeout = '5s';
DO $rollback_guard$
DECLARE
  v_rows BIGINT := 0;
  v_files BOOLEAN := false;
BEGIN
  -- Both checks run through EXECUTE, so a database where p196 or the storage schema is absent never plans a query on a missing table.
  IF to_regclass('public.filed_documents') IS NOT NULL THEN
    EXECUTE 'LOCK TABLE public.filed_documents IN ACCESS EXCLUSIVE MODE';
    EXECUTE 'SELECT count(*) FROM public.filed_documents' INTO v_rows;
    IF v_rows > 0 THEN
      RAISE EXCEPTION 'p196 rollback: % filed document(s) exist; this file never deletes records, so nothing was changed', v_rows;
    END IF;
  END IF;
  IF to_regclass('storage.objects') IS NOT NULL THEN
    EXECUTE 'SELECT EXISTS (SELECT 1 FROM storage.objects WHERE bucket_id = $1)' INTO v_files USING 'filed-documents';
    IF v_files THEN
      RAISE EXCEPTION 'p196 rollback: the filed-documents bucket still holds files, so nothing was changed';
    END IF;
  END IF;
END
$rollback_guard$;
-- The storage policies first: "delete unregistered" reads public.filed_documents, so the table can't be dropped while it exists (no CASCADE).
DO $do$
BEGIN
  IF to_regclass('storage.objects') IS NULL OR to_regclass('storage.buckets') IS NULL THEN
    RETURN;
  END IF;
  DROP POLICY IF EXISTS "filed-documents org select" ON storage.objects;
  DROP POLICY IF EXISTS "filed-documents org insert" ON storage.objects;
  DROP POLICY IF EXISTS "filed-documents org delete unregistered" ON storage.objects;
  DROP POLICY IF EXISTS "filed-documents not changed from the browser" ON storage.objects;
  DROP POLICY IF EXISTS "filed-documents registered not deleted from the browser" ON storage.objects;
  DROP POLICY IF EXISTS "filed-documents no support" ON storage.objects;
END
$do$;
DROP TABLE IF EXISTS public.filed_documents;
DROP FUNCTION IF EXISTS public.filed_documents_kind_allowed(TEXT);
COMMIT;
