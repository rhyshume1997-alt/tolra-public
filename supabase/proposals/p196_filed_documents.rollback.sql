-- Rollback of p196 (supabase/proposals/p196_filed_documents.sql). Drops ONLY what p196 added: the table public.filed_documents (its policies,
-- triggers, constraints and index go with it), the three storage policies on the filed-documents bucket, and the bucket itself when it is empty.
-- REFUSES, changing nothing, while any filed document row exists, or while the bucket holds any object: the files are the company's own paperwork
-- and this file never deletes records or files. Run p193, p194 and p195's rollbacks first if applied (they may point at filed documents).
-- Safe to run when p196 is absent and safe to run twice. Inputs: the database. Outputs: one table, three policies and one bucket removed.
-- Must not change: anything else. Production only with a separate yes.
BEGIN;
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
  DELETE FROM storage.buckets WHERE id = 'filed-documents';
END
$do$;
DROP TABLE IF EXISTS public.filed_documents;
COMMIT;
