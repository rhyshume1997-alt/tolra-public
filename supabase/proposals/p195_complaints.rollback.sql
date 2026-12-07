-- p195 rollback (Track F customer complaints). ROLLBACK ONLY: never forward release input. Not applied anywhere.
-- Refuses, changing nothing, while any complaint exists: this file never deletes records. The Problems (job_problems, 117) raised from
-- complaints are not touched: they stay on their jobs and in the NCR register.
-- Safe to run twice.

BEGIN;

DO $rollback_guard$
DECLARE
  v_rows BIGINT := 0;
BEGIN
  -- Through EXECUTE, so a second run (table already gone) never plans a query on a missing table.
  IF to_regclass('public.customer_complaints') IS NOT NULL THEN
    EXECUTE 'SELECT count(*) FROM public.customer_complaints' INTO v_rows;
    IF v_rows > 0 THEN
      RAISE EXCEPTION 'p195 rollback: % complaint(s) exist; this file never deletes records, so nothing was changed', v_rows;
    END IF;
  END IF;
END
$rollback_guard$;

DROP FUNCTION IF EXISTS public.record_complaint(UUID, TEXT, DATE, UUID, UUID, UUID, TEXT, NUMERIC, BOOLEAN, UUID, UUID, UUID, UUID);
DROP FUNCTION IF EXISTS public.raise_complaint_ncr(UUID, UUID, UUID);
DROP FUNCTION IF EXISTS public.close_complaint(UUID, TEXT);
DROP TABLE IF EXISTS public.customer_complaints;
DROP FUNCTION IF EXISTS public.customer_complaints_guard();
DROP FUNCTION IF EXISTS public.complaints_caller();

DO $check$
BEGIN
  IF to_regclass('public.customer_complaints') IS NOT NULL OR to_regprocedure('public.complaints_caller()') IS NOT NULL
     OR to_regprocedure('public.raise_complaint_ncr(uuid, uuid, uuid)') IS NOT NULL THEN
    RAISE EXCEPTION 'p195 rollback self-check failed: something p195 added is still there';
  END IF;
END
$check$;

COMMIT;
