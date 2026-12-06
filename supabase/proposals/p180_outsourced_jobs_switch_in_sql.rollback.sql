-- Rollback of p180 (supabase/proposals/p180_outsourced_jobs_switch_in_sql.sql). Puts back the EXACT p177 text of mark_job_outsourced, send_out_job and
-- undo_outsource_job (copied from supabase/proposals/p177_outsourced_jobs.sql; same signatures, SECURITY DEFINER, search_path, grants), i.e. the company
-- switch is no longer checked in the database (the app still checks it). receive_back_job was never changed by p180 and is not touched. Changes no
-- table, record or policy, so it never refuses because of data, and it is safe to run twice or when p180 was never applied (the bodies are simply
-- p177's again). Refuses, changing nothing, if p177 is absent (nothing to restore to). Inputs: the database. Outputs: three function bodies.
-- Must not change: anything else. Production only with a separate yes.
BEGIN;
DO $needs$
BEGIN
  IF to_regclass('public.job_outsourcing') IS NULL OR to_regprocedure('public.outsourcing_caller(text[])') IS NULL THEN
    RAISE EXCEPTION 'p180 rollback needs p177 in place; nothing was changed';
  END IF;
END
$needs$;

-- ---- 1. Mark as outsourced: p177 text ----------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.mark_job_outsourced(p_job UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org UUID := public.outsourcing_caller();
  v_uid UUID := auth.uid();
  v_job public.jobs%ROWTYPE;
  v_row public.job_outsourcing;
BEGIN
  SELECT * INTO v_job FROM public.jobs j WHERE j.id = p_job AND j.organization_id = v_org FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Job not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_job.finished_at IS NOT NULL THEN
    RAISE EXCEPTION 'A finished job cannot be marked as outsourced' USING ERRCODE = '55000', HINT = 'job_finished';
  END IF;
  IF EXISTS (SELECT 1 FROM public.machine_runs r WHERE r.job_id = p_job AND r.organization_id = v_org AND r.ended_at IS NULL) THEN
    RAISE EXCEPTION 'This job is running on a machine; pause it first' USING ERRCODE = '55000', HINT = 'job_running';
  END IF;
  IF EXISTS (SELECT 1 FROM public.job_outsourcing o WHERE o.job_id = p_job) THEN
    RAISE EXCEPTION 'This job is already marked as outsourced' USING ERRCODE = '55000', HINT = 'already_outsourced';
  END IF;
  BEGIN
    INSERT INTO public.job_outsourcing (organization_id, job_id, state, marked_by)
    VALUES (v_org, p_job, 'to_be_sent', v_uid)
    RETURNING * INTO v_row;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'This job is already marked as outsourced' USING ERRCODE = '55000', HINT = 'already_outsourced';
  END;

  INSERT INTO security_audit.audit_log (organization_id, actor_user_id, actor_email, action, entity_table, entity_id, new_data, metadata)
  VALUES (v_org, v_uid, nullif(auth.jwt() ->> 'email', ''), 'outsourcing.mark', 'job_outsourcing', v_row.id::TEXT,
          jsonb_build_object('job_id', v_row.job_id, 'state', v_row.state), jsonb_build_object('source', 'job_outsourcing_function'));

  RETURN jsonb_build_object('job_id', v_row.job_id, 'state', v_row.state, 'marked_at', v_row.marked_at);
END
$$;
REVOKE ALL ON FUNCTION public.mark_job_outsourced(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mark_job_outsourced(UUID) TO authenticated;

-- ---- 2. Send out: p177 text --------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.send_out_job(p_job UUID, p_supplier UUID, p_due_back DATE DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org   UUID := public.outsourcing_caller();
  v_uid   UUID := auth.uid();
  v_today DATE := (now() AT TIME ZONE 'Europe/London')::DATE;
  v_job   public.jobs%ROWTYPE;
  v_row   public.job_outsourcing;
  v_sup   public.suppliers%ROWTYPE;
BEGIN
  SELECT * INTO v_job FROM public.jobs j WHERE j.id = p_job AND j.organization_id = v_org FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Job not found' USING ERRCODE = 'P0002';
  END IF;
  SELECT * INTO v_row FROM public.job_outsourcing o WHERE o.job_id = p_job AND o.organization_id = v_org FOR UPDATE;
  IF NOT FOUND OR v_row.state IS DISTINCT FROM 'to_be_sent' THEN
    RAISE EXCEPTION 'This job is not waiting to be sent out' USING ERRCODE = '55000', HINT = 'wrong_state';
  END IF;
  IF v_job.finished_at IS NOT NULL THEN
    RAISE EXCEPTION 'A finished job cannot be sent out' USING ERRCODE = '55000', HINT = 'job_finished';
  END IF;
  IF p_supplier IS NULL THEN
    RAISE EXCEPTION 'Choose the supplier it is going to' USING ERRCODE = '22023', HINT = 'unknown_supplier';
  END IF;
  SELECT * INTO v_sup FROM public.suppliers s WHERE s.id = p_supplier AND s.organization_id = v_org;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Unknown supplier' USING ERRCODE = '22023', HINT = 'unknown_supplier';
  END IF;
  IF coalesce(to_jsonb(v_sup) ->> 'supplier_status', 'approved') = 'blocked' THEN
    RAISE EXCEPTION 'That supplier is blocked' USING ERRCODE = '22023', HINT = 'supplier_blocked';
  END IF;
  IF nullif(btrim(v_sup.name), '') IS NULL OR char_length(btrim(v_sup.name)) > 200 THEN
    RAISE EXCEPTION 'Unknown supplier' USING ERRCODE = '22023', HINT = 'unknown_supplier';
  END IF;
  IF p_due_back IS NOT NULL AND (p_due_back < v_today OR p_due_back > v_today + 1095) THEN
    RAISE EXCEPTION 'The due-back date must be today or later' USING ERRCODE = '22023', HINT = 'bad_due_back';
  END IF;

  UPDATE public.job_outsourcing
     SET state = 'in_progress', supplier_id = v_sup.id, supplier_name = btrim(v_sup.name), due_back = p_due_back, sent_out_at = now(), sent_out_by = v_uid
   WHERE id = v_row.id
   RETURNING * INTO v_row;

  INSERT INTO public.job_flow_events (organization_id, job_id, kind, actor_user_id, actor_name, worksheet_version, detail)
  VALUES (v_org, p_job, 'sent_out', v_uid, public.outsourcing_actor_name(v_uid), v_job.worksheet_version,
          jsonb_build_object('supplier_id', v_row.supplier_id, 'due_back', v_row.due_back));

  INSERT INTO security_audit.audit_log (organization_id, actor_user_id, actor_email, action, entity_table, entity_id, new_data, metadata)
  VALUES (v_org, v_uid, nullif(auth.jwt() ->> 'email', ''), 'outsourcing.send_out', 'job_outsourcing', v_row.id::TEXT,
          jsonb_build_object('job_id', v_row.job_id, 'state', v_row.state, 'supplier_id', v_row.supplier_id, 'due_back', v_row.due_back),
          jsonb_build_object('source', 'job_outsourcing_function'));

  RETURN jsonb_build_object('job_id', v_row.job_id, 'state', v_row.state, 'supplier_id', v_row.supplier_id, 'supplier_name', v_row.supplier_name,
                            'due_back', v_row.due_back, 'sent_out_at', v_row.sent_out_at);
END
$$;
REVOKE ALL ON FUNCTION public.send_out_job(UUID, UUID, DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.send_out_job(UUID, UUID, DATE) TO authenticated;

-- ---- 3. Undo a mistaken mark: p177 text -----------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.undo_outsource_job(p_job UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org UUID := public.outsourcing_caller();
  v_uid UUID := auth.uid();
  v_row public.job_outsourcing;
BEGIN
  PERFORM 1 FROM public.jobs j WHERE j.id = p_job AND j.organization_id = v_org FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Job not found' USING ERRCODE = 'P0002';
  END IF;
  SELECT * INTO v_row FROM public.job_outsourcing o WHERE o.job_id = p_job AND o.organization_id = v_org FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'This job is not marked as outsourced' USING ERRCODE = '55000', HINT = 'wrong_state';
  END IF;
  IF v_row.state IS DISTINCT FROM 'to_be_sent' THEN
    RAISE EXCEPTION 'This job has already been sent out, so it can no longer be undone' USING ERRCODE = '55000', HINT = 'already_sent';
  END IF;
  PERFORM set_config('p177.undo_row', v_row.id::TEXT, TRUE);
  DELETE FROM public.job_outsourcing WHERE id = v_row.id;
  PERFORM set_config('p177.undo_row', '', TRUE);
  INSERT INTO security_audit.audit_log (organization_id, actor_user_id, actor_email, action, entity_table, entity_id, new_data, metadata)
  VALUES (v_org, v_uid, nullif(auth.jwt() ->> 'email', ''), 'outsourcing.undo', 'job_outsourcing', v_row.id::TEXT,
          jsonb_build_object('job_id', v_row.job_id, 'state', 'not_outsourced', 'previous_state', v_row.state),
          jsonb_build_object('source', 'job_outsourcing_function'));
  RETURN jsonb_build_object('job_id', v_row.job_id, 'state', 'not_outsourced');
END
$$;
REVOKE ALL ON FUNCTION public.undo_outsource_job(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.undo_outsource_job(UUID) TO authenticated;

DO $check$
DECLARE
  v_fn TEXT;
BEGIN
  FOREACH v_fn IN ARRAY ARRAY['public.mark_job_outsourced(uuid)', 'public.send_out_job(uuid,uuid,date)', 'public.undo_outsource_job(uuid)'] LOOP
    IF pg_get_functiondef(to_regprocedure(v_fn)) LIKE '%outsourced-jobs:on%' OR pg_get_functiondef(to_regprocedure(v_fn)) LIKE '%switch_off%' THEN
      RAISE EXCEPTION 'p180 rollback self-check failed: % still checks the switch', v_fn;
    END IF;
  END LOOP;
END
$check$;
COMMIT;
