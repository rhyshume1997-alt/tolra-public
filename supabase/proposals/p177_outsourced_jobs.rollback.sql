-- Rollback of p177 (supabase/proposals/p177_outsourced_jobs.sql). Drops ONLY what p177 added: the functions mark_job_outsourced, send_out_job,
-- receive_back_job, undo_outsource_job, outsourcing_caller, outsourcing_actor_name, job_outsourcing_guard and the table public.job_outsourcing (its triggers, policy,
-- constraints and index go with it), and puts job_flow_events' kind check back to the 081 list (finish, reopen, put_back, complete, pass_voided,
-- early_release; the constraint keeps the name p177 gave it, the same name Postgres gave 081's unnamed check).
-- REFUSES, changing nothing, while the table holds any row, or while any job_flow_events row of kind sent_out or back_in exists (those rows are
-- immutable and the narrow check could not hold them): the records are the company's own history and exist nowhere else, and this file never
-- deletes records. Safe to run when p177 is absent (nothing to do) and safe to run twice. After it the app treats the table as missing
-- ("not available yet") and the Jobs page behaves as before. Inputs: the database. Outputs: eight objects removed and one check restored.
-- Must not change: anything else. Production only with a separate yes.
BEGIN;
DO $rollback_guard$
BEGIN
  IF to_regclass('public.job_outsourcing') IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM public.job_outsourcing) THEN
      RAISE EXCEPTION 'p177 rollback: % outsourcing record(s) exist; they exist nowhere else and this file never deletes records, so nothing was changed',
        (SELECT count(*) FROM public.job_outsourcing);
    END IF;
  END IF;
  IF to_regclass('public.job_flow_events') IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM public.job_flow_events WHERE kind IN ('sent_out', 'back_in')) THEN
      RAISE EXCEPTION 'p177 rollback: % job history row(s) of kind sent_out or back_in exist; they are immutable and this file never deletes records, so nothing was changed',
        (SELECT count(*) FROM public.job_flow_events WHERE kind IN ('sent_out', 'back_in'));
    END IF;
  END IF;
END
$rollback_guard$;
DROP FUNCTION IF EXISTS public.mark_job_outsourced(UUID);
DROP FUNCTION IF EXISTS public.send_out_job(UUID, UUID, DATE);
DROP FUNCTION IF EXISTS public.receive_back_job(UUID);
DROP FUNCTION IF EXISTS public.undo_outsource_job(UUID);
DROP TABLE IF EXISTS public.job_outsourcing;
DROP FUNCTION IF EXISTS public.job_outsourcing_guard();
DROP FUNCTION IF EXISTS public.outsourcing_actor_name(UUID);
DROP FUNCTION IF EXISTS public.outsourcing_caller(TEXT[]);
DO $kind$
DECLARE
  v_old TEXT;
  v_def TEXT;
BEGIN
  IF to_regclass('public.job_flow_events') IS NULL THEN
    RETURN;
  END IF;
  SELECT c.conname, pg_get_constraintdef(c.oid) INTO v_old, v_def
    FROM pg_constraint c
   WHERE c.conrelid = 'public.job_flow_events'::regclass AND c.contype = 'c'
     AND pg_get_constraintdef(c.oid) LIKE '%kind%' AND pg_get_constraintdef(c.oid) LIKE '%pass_voided%'
   ORDER BY c.conname LIMIT 1;
  IF v_old IS NULL OR v_def NOT LIKE '%sent_out%' THEN
    RETURN; -- p177 never widened it (or it is already narrow)
  END IF;
  EXECUTE format('ALTER TABLE public.job_flow_events DROP CONSTRAINT %I', v_old);
  ALTER TABLE public.job_flow_events ADD CONSTRAINT job_flow_events_kind_check
    CHECK (kind IN ('finish', 'reopen', 'put_back', 'complete', 'pass_voided', 'early_release'));
END
$kind$;
COMMIT;
