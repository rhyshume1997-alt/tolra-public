-- p180 (proposed release 180, after 178 in supabase/release-plan.json): the Outsourced jobs company switch ('outsourced-jobs:on') is enforced IN THE
-- DATABASE, not only in the app (Jobs, module 2; follows p177). Owner: Rhys Hume. PROPOSAL ONLY. Not applied to production. Scratch rehearsal:
-- supabase/proposals/p180_outsourced_jobs_switch_in_sql.rehearsal.md. Rollback: supabase/proposals/p180_outsourced_jobs_switch_in_sql.rollback.sql.
-- Needs p177 (public.job_outsourcing and its functions) already applied; refuses, changing nothing, if they are missing.
--
-- WHY: p177 gates outsourced jobs only by the app marker 'outsourced-jobs:on' in organization_settings.hidden_nav; a signed-in person of ANY company
--   could call the functions directly and use the feature while the company's switch is off. Many companies go live: the switch must hold in SQL.
-- WHAT CHANGES (CREATE OR REPLACE, same signatures, same SECURITY DEFINER, same search_path pg_catalog, public, same grants and revokes; each body is
--   p177's text exactly with ONE block added straight after BEGIN): mark_job_outsourced, send_out_job and undo_outsource_job refuse when the caller's
--   company does not have the marker 'outsourced-jobs:on' in organization_settings.hidden_nav (a missing settings row, a null list or any other markers
--   all mean OFF). The refusal is SQLSTATE 42501 with HINT 'switch_off', raised AFTER outsourcing_caller() (so a person who is not allowed at all still
--   gets the plain permission refusal, and only a permitted caller learns the feature is switched off). The marker is read the same way p165 reads
--   'issues:on': (SELECT 'marker' = ANY (s.hidden_nav) FROM public.organization_settings s WHERE s.organization_id = <session company>).
-- DESIGN DECISION (documented in the rehearsal): receive_back_job is deliberately NOT gated and is NOT redefined here. A job already sent out
--   must always be able to come back in, otherwise switching the feature off would strand it outside the company with no way to record its return.
--   Also not gated: the table reads (the board still shows what exists) and everything else p177 made.
-- NOT CHANGED: any table, column, constraint, policy, trigger, grant, outsourcing_caller, outsourcing_actor_name, job_outsourcing_guard, receive_back_job,
--   job_flow_events or any existing record. No data is read or written by this file. Idempotent (apply twice = same result), one transaction,
--   self-checked at the end. INPUTS: the database. OUTPUTS: three function bodies replaced.
BEGIN;

-- ---- 0. Needs p177 exactly as shipped (refuses, changing nothing, otherwise) ------------------------------------------------------------
DO $needs$
DECLARE
  v_fn TEXT;
  v_def TEXT;
BEGIN
  IF to_regclass('public.job_outsourcing') IS NULL OR to_regclass('public.organization_settings') IS NULL
     OR to_regprocedure('public.outsourcing_caller(text[])') IS NULL OR to_regprocedure('public.receive_back_job(uuid)') IS NULL
     OR to_regprocedure('public.mark_job_outsourced(uuid)') IS NULL OR to_regprocedure('public.send_out_job(uuid,uuid,date)') IS NULL
     OR to_regprocedure('public.undo_outsource_job(uuid)') IS NULL THEN
    RAISE EXCEPTION 'p180 needs p177 (public.job_outsourcing and its functions) applied first; nothing was changed';
  END IF;
  FOREACH v_fn IN ARRAY ARRAY['public.mark_job_outsourced(uuid)', 'public.send_out_job(uuid,uuid,date)', 'public.undo_outsource_job(uuid)'] LOOP
    v_def := pg_get_functiondef(to_regprocedure(v_fn));
    IF v_def NOT LIKE '%public.outsourcing_caller()%' OR v_def NOT LIKE '%public.job_outsourcing%' THEN
      RAISE EXCEPTION 'p180: % is not the p177 function, so nothing was changed', v_fn;
    END IF;
  END LOOP;
END
$needs$;

-- ---- 1. Mark as outsourced: refused while the company switch is off ----------------------------------------------------------------------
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
  IF NOT coalesce((SELECT 'outsourced-jobs:on' = ANY (s.hidden_nav) FROM public.organization_settings s WHERE s.organization_id = v_org), FALSE) THEN
    RAISE EXCEPTION 'Outsourced jobs is switched off for this company' USING ERRCODE = '42501', HINT = 'switch_off';
  END IF;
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

-- ---- 2. Send out: refused while the company switch is off --------------------------------------------------------------------------------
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
  IF NOT coalesce((SELECT 'outsourced-jobs:on' = ANY (s.hidden_nav) FROM public.organization_settings s WHERE s.organization_id = v_org), FALSE) THEN
    RAISE EXCEPTION 'Outsourced jobs is switched off for this company' USING ERRCODE = '42501', HINT = 'switch_off';
  END IF;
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

-- ---- 3. Undo a mistaken mark: refused while the company switch is off -----------------------------------------------------------------------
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
  IF NOT coalesce((SELECT 'outsourced-jobs:on' = ANY (s.hidden_nav) FROM public.organization_settings s WHERE s.organization_id = v_org), FALSE) THEN
    RAISE EXCEPTION 'Outsourced jobs is switched off for this company' USING ERRCODE = '42501', HINT = 'switch_off';
  END IF;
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

-- ---- 4. Self-check: three gated, receive_back_job still ungated, shape and grants as p177 -----------------------------------------------------------
DO $check$
DECLARE
  v_fn TEXT;
BEGIN
  FOREACH v_fn IN ARRAY ARRAY['public.mark_job_outsourced(uuid)', 'public.send_out_job(uuid,uuid,date)', 'public.undo_outsource_job(uuid)'] LOOP
    IF pg_get_functiondef(to_regprocedure(v_fn)) NOT LIKE '%''outsourced-jobs:on'' = ANY (s.hidden_nav)%'
       OR pg_get_functiondef(to_regprocedure(v_fn)) NOT LIKE '%HINT = ''switch_off''%'
       OR NOT (SELECT p.prosecdef FROM pg_proc p WHERE p.oid = to_regprocedure(v_fn))
       OR NOT (SELECT coalesce(p.proconfig, '{}') @> ARRAY['search_path=pg_catalog, public'] FROM pg_proc p WHERE p.oid = to_regprocedure(v_fn))
       OR NOT has_function_privilege('authenticated', to_regprocedure(v_fn), 'EXECUTE')
       OR has_function_privilege('anon', to_regprocedure(v_fn), 'EXECUTE') THEN
      RAISE EXCEPTION 'p180 self-check failed: % is not gated as written', v_fn;
    END IF;
  END LOOP;
  IF pg_get_functiondef(to_regprocedure('public.receive_back_job(uuid)')) LIKE '%outsourced-jobs:on%'
     OR pg_get_functiondef(to_regprocedure('public.receive_back_job(uuid)')) LIKE '%switch_off%' THEN
    RAISE EXCEPTION 'p180 self-check failed: receive_back_job must stay ungated so a job that is out can always come back';
  END IF;
END
$check$;
COMMIT;
