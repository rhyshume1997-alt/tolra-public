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
  v_dep TEXT;
BEGIN
  -- Dependants first, named by release, changing nothing: p193 and p194 each hold a foreign key to public.filed_documents, so dropping the table
  -- would fail (this file never uses CASCADE) or, worse, be forced. to_regclass/to_regprocedure never raise when the object is absent. There is
  -- no p195 file in supabase/proposals; the foreign-key check below also names any other table that points at filed_documents.
  IF to_regclass('public.supplier_bills') IS NOT NULL OR to_regclass('public.supplier_bill_lines') IS NOT NULL
     OR to_regprocedure('public.enter_supplier_bill(text, uuid, text, text, date, date, uuid, uuid, numeric, numeric, numeric, jsonb, uuid, uuid, uuid, text, uuid)') IS NOT NULL THEN
    RAISE EXCEPTION 'p196 rollback: p193 (supplier bills) is still installed and its supplier_bills table points at filed_documents; roll back p193 first (p193_supplier_bills.rollback.sql), then p191, then run this. Nothing was changed'
      USING ERRCODE = '55000', HINT = 'rollback_p193_first';
  END IF;
  IF to_regclass('public.supplier_quotes') IS NOT NULL OR to_regclass('public.supplier_quote_lines') IS NOT NULL
     OR to_regprocedure('public.record_supplier_quote(uuid, text, text, date, date, integer, text, uuid, uuid, jsonb, uuid, uuid, text, uuid)') IS NOT NULL THEN
    RAISE EXCEPTION 'p196 rollback: p194 (supplier quotes) is still installed and its supplier_quotes table points at filed_documents; roll back p194 first (p194_supplier_quotes.rollback.sql), then run this. Nothing was changed'
      USING ERRCODE = '55000', HINT = 'rollback_p194_first';
  END IF;
  IF to_regclass('public.filed_documents') IS NOT NULL THEN
    EXECUTE 'SELECT string_agg(DISTINCT k.conrelid::regclass::text, '', '') FROM pg_constraint k WHERE k.contype = ''f'' AND k.confrelid = ''public.filed_documents''::regclass'
      INTO v_dep;
    IF v_dep IS NOT NULL THEN
      RAISE EXCEPTION 'p196 rollback: other table(s) still point at filed_documents (%): roll back the release that added them first (p193, p194 or p195). Nothing was changed', v_dep
        USING ERRCODE = '55000', HINT = 'rollback_dependants_first';
    END IF;
  END IF;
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
