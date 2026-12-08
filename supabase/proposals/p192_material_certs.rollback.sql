-- Rollback of p192 (supabase/proposals/p192_material_certs.sql). Drops ONLY what p192 added: the functions record_material_cert,
-- confirm_material_cert, remove_material_cert, material_cert_number, material_certs_caller, material_certs_guard and the table
-- public.material_certs (its policy, triggers, constraints and indexes go with it). The cert FILES are not touched: they stay on the purchase
-- order (document_attachments) and in the job's cert pack (job_files), where they were uploaded.
-- REFUSES, changing nothing, while any material cert record exists: the confirmed numbers are traceability records and this file never deletes
-- records. Safe to run when p192 is absent and safe to run twice. Inputs: the database. Outputs: seven objects removed.
-- Must not change: anything else. Production only with a separate yes.
BEGIN;
SET LOCAL lock_timeout = '5s';
DO $rollback_guard$
DECLARE
  v_rows BIGINT := 0;
BEGIN
  -- Through EXECUTE, so a second run (table already gone) never plans a query on a missing table. Locked before counting so no insert can race the drop.
  IF to_regclass('public.material_certs') IS NOT NULL THEN
    EXECUTE 'LOCK TABLE public.material_certs IN ACCESS EXCLUSIVE MODE';
    EXECUTE 'SELECT count(*) FROM public.material_certs' INTO v_rows;
    IF v_rows > 0 THEN
      RAISE EXCEPTION 'p192 rollback: % material cert record(s) exist; this file never deletes records, so nothing was changed', v_rows;
    END IF;
  END IF;
END
$rollback_guard$;
DROP FUNCTION IF EXISTS public.record_material_cert(UUID, INTEGER, UUID, UUID, UUID, TEXT, TEXT, TEXT, UUID, TEXT, UUID);
DROP FUNCTION IF EXISTS public.confirm_material_cert(UUID, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.remove_material_cert(UUID, TEXT);
DROP TABLE IF EXISTS public.material_certs;
DROP FUNCTION IF EXISTS public.material_certs_guard();
DROP FUNCTION IF EXISTS public.material_cert_number(TEXT);
DROP FUNCTION IF EXISTS public.material_certs_caller();
DO $check$
BEGIN
  IF to_regclass('public.material_certs') IS NOT NULL OR to_regprocedure('public.material_certs_caller()') IS NOT NULL
     OR to_regprocedure('public.confirm_material_cert(uuid, text, text)') IS NOT NULL THEN
    RAISE EXCEPTION 'p192 rollback self-check failed: something p192 added is still there';
  END IF;
END
$check$;
COMMIT;
