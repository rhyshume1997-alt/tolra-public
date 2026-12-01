-- p177 (proposed release 177, after 175 in supabase/release-plan.json): outsourced jobs (Jobs, module 2; owner-approved 26 Nov, "migration allowed" 1 Dec
-- for this proposal and a scratch rehearsal only).
-- PROPOSAL ONLY. Not applied to production. Rehearsed on the scratch database only: supabase/proposals/p177_outsourced_jobs.rehearsal.md.
-- Rollback: supabase/proposals/p177_outsourced_jobs.rollback.sql (refuses while any outsourcing record exists).
--
-- WHAT IT IS: a job can be passed to another company to do instead of us. Three states in one row per job (and a mistaken mark can be undone
--   before it is sent out):
--   to_be_sent (marked, not gone yet)  ->  in_progress (sent out to a supplier, optional due-back date)  ->  complete (back in).
--   The screen words are "Outsourced (To be sent)" grey, "Outsourced (In progress)" amber, "Outsourced (Complete)" green (lib/jobs/outsourced-state.ts).
--   After Back in the job carries on exactly as today (finish, inspection, delivery note, draft invoice): finish_job and every invoice function are
--   NOT touched, and nothing here reads or writes the job's own row.
--
-- INPUTS: none. OUTPUTS (all new unless stated):
--   public.job_outsourcing                one row per job (UNIQUE job_id): state, supplier (id + name at the time), due-back date, who and when.
--   public.outsourcing_caller(roles)      internal guard (no grant to any browser role): the caller's company, or a refusal. Default roles admin, office.
--   public.job_outsourcing_guard()        trigger function: forward-only state changes, nothing else may change, browser sessions can never delete.
--   public.mark_job_outsourced(job)                    admin or office: to_be_sent.
--   public.send_out_job(job, supplier, due_back)       admin or office: to_be_sent -> in_progress (writes job_flow_events kind sent_out).
--   public.receive_back_job(job)                       admin, office or workshop: in_progress -> complete (writes job_flow_events kind back_in).
--   public.undo_outsource_job(job)                     admin or office: removes a to_be_sent record (a mistaken mark); refused once sent out.
-- ONE EXISTING OBJECT IS CHANGED (said loudly): the CHECK constraint on public.job_flow_events.kind (081, unnamed, so Postgres named it
--   job_flow_events_kind_check) is replaced by the same list plus 'sent_out' and 'back_in'. Nothing else about that table changes: no column,
--   index, policy, grant, trigger (the immutability, same-company, audit, support and 2-step triggers stay), and no existing row (every existing kind
--   is still in the list; the new constraint is validated against all existing rows before it is kept). No function that reads job_flow_events
--   filters on a kind that was added (they name finish, reopen, put_back, complete, pass_voided, early_release). It is the ONLY way to write the two
--   kinds; the rollback puts the old list back (and refuses while a sent_out or back_in row exists, because those rows are immutable).
-- DESIGN (why a new table and not columns on jobs): jobs carries the 157 integrity guard, the internal-job and finish locks and a long list of
--   triggers; a nullable column there would be touched by every one of them and widens what the jobs policies and the god page read. A side table
--   leaves jobs completely untouched, rolls back by dropping one table, and holds history-shaped facts (who marked, who sent, who received) that do
--   not belong on the job row. The supplier NAME is stored beside the supplier id on purpose: workshop and viewer can read jobs but not suppliers
--   (suppliers are admin and office only), and they must still see "Outsourced (In progress): ACME Plating, due back 02/12". The name is the
--   supplier's business name at the time it was sent, so a later rename does not rewrite what happened.
-- WHO CAN DO WHAT:
--   * READ (row-level security): exactly the roles and company that can read jobs today (admin, office, workshop, viewer of the session's company),
--     select wrapped (SELECT ...) so it is evaluated once per statement (as 131 does). Nothing wider than jobs: a support session reads jobs, so it
--     reads this the same way; it cannot write (below). Anon and every other company get nothing.
--   * WRITE: no INSERT/UPDATE/DELETE/TRUNCATE grant for any browser role and no write policy. Only the three functions write, as SECURITY DEFINER
--     with search_path pg_catalog, public. Each: signed in, passed the second step (assert_privileged_aal), a session company, role admin or
--     office (primary or secondary, has_org_role), NOT a support session, NOT read-only. Company and person always come from the session.
--   * Workshop may take work BACK IN (owner decision 1 Dec, read as "Back in only": the people at the bench are the ones who see the parcel
--     arrive) but may NOT mark as outsourced, send out, undo or add suppliers: those stay office decisions (they choose the supplier and drive
--     the overdue list). receive_back_job asks outsourcing_caller for admin, office and workshop; every other function asks for admin and office.
--     Viewer, a support session and a read-only session still cannot do anything.
--   * undo (owner decision 1 Dec): only while the record is to_be_sent (a mistaken "Mark as outsourced"). It DELETES that row (a to_be_sent row
--     holds no supplier, date or history of its own: only who marked it and when, which the audit row below keeps), so the job is exactly as before
--     it was marked and can be marked again. Reset-in-place was rejected: the forward-only guard forbids moving backwards, and keeping a dead row
--     would leave the unique row per job blocking the next mark. The guard lets this one delete through only for a to_be_sent row and only while
--     this function has said so (a transaction-local setting only the function sets); browser sessions still cannot delete by any other route.
--     Once sent out (in_progress or complete) it is refused 55000 hint already_sent. It never touches job_flow_events (a to_be_sent record has
--     written no history, and history is immutable), and it works on a job finished meanwhile (a mistaken mark can still be cleared).
--   * mark: the job is in the caller's company, not finished, has no open machine run (pause it first), and has no outsourcing row yet.
--   * send out: state is to_be_sent; the supplier belongs to the caller's company and is not Blocked; due back (optional) is today or later (UK date)
--     and within 3 years. A second send out is refused (state is no longer to_be_sent). The job must not be finished.
--   * back in: state is in_progress (so not before it was sent, and not twice). Allowed even if someone already finished the job meanwhile
--     (it records what happened). Finishing a job that is still out is only WARNED about on screen; the database does not block it (finish_job is untouched).
--   * Every wrong move is refused with SQLSTATE 55000 and a hint (wrong_state, already_outsourced, job_finished, job_running), an unknown job or
--     supplier with P0002 / 22023, a blocked supplier 22023 hint supplier_blocked, a bad date 22023 hint bad_due_back.
-- AUDIT: send out and back in write one job_flow_events row each (the job's immutable history; its existing audit trigger records it); all four
--   functions also write one security_audit.audit_log row from inside the function. The audit trigger that records to_jsonb(NEW) was deliberately
--   NOT attached to job_outsourcing (it would copy the supplier name); the rows hold ids, states and dates only, never free text. The flow event's
--   detail holds the supplier id and the due-back date only.
-- MUST NOT CHANGE: any existing table other than the one constraint above, column, policy, trigger, function or grant. Nothing is gated here (the
--   app keeps it behind the outsourced-jobs:on company switch and treats a missing table or function as "not available yet").
-- NOTE for the data wipe (supabase/cutover/wipe_operational_data.sql is not on main): public.job_outsourcing has an organization_id and is
--   OPERATIONAL data (jobs' state), so it belongs on the WIPE list, not the KEPT list (company records), and must be deleted before the jobs and
--   suppliers it references. Its job_flow_events rows are immutable and are handled as that script already treats job_flow_events.
BEGIN;

-- ---- 0. Needs release 081 (job flow history) and the access helpers ---------------------------------------------------------------
DO $needs$
BEGIN
  IF to_regclass('public.job_flow_events') IS NULL OR to_regclass('public.jobs') IS NULL OR to_regclass('public.suppliers') IS NULL
     OR to_regprocedure('public.assert_privileged_aal()') IS NULL OR to_regprocedure('public.my_session()') IS NULL
     OR to_regprocedure('public.has_org_role(text[])') IS NULL OR to_regprocedure('public.enforce_same_org_parent()') IS NULL
     OR to_regprocedure('public.support_readonly_guard()') IS NULL OR to_regprocedure('public.require_admin_mfa_guard()') IS NULL THEN
    RAISE EXCEPTION 'p177 needs release 081 (job_flow_events) and the access helpers of 036 and 033';
  END IF;
END
$needs$;

-- ---- 1. job_flow_events.kind: the same list plus sent_out and back_in -------------------------------------------------------------
DO $kind$
DECLARE
  v_old TEXT;
  v_def TEXT;
BEGIN
  SELECT c.conname, pg_get_constraintdef(c.oid) INTO v_old, v_def
    FROM pg_constraint c
   WHERE c.conrelid = 'public.job_flow_events'::regclass AND c.contype = 'c'
     AND pg_get_constraintdef(c.oid) LIKE '%kind%' AND pg_get_constraintdef(c.oid) LIKE '%pass_voided%'
   ORDER BY c.conname LIMIT 1;
  IF v_old IS NULL THEN
    RAISE EXCEPTION 'p177: the kind check of job_flow_events was not found, so nothing was changed';
  END IF;
  IF v_def LIKE '%sent_out%' AND v_def LIKE '%back_in%' THEN
    RETURN; -- already widened (re-apply)
  END IF;
  EXECUTE format('ALTER TABLE public.job_flow_events DROP CONSTRAINT %I', v_old);
  ALTER TABLE public.job_flow_events ADD CONSTRAINT job_flow_events_kind_check
    CHECK (kind IN ('finish', 'reopen', 'put_back', 'complete', 'pass_voided', 'early_release', 'sent_out', 'back_in'));
END
$kind$;

-- ---- 2. The table -----------------------------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.job_outsourcing (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id  UUID NOT NULL REFERENCES public.organizations(id),
  job_id           UUID NOT NULL REFERENCES public.jobs(id) ON DELETE RESTRICT,
  state            TEXT NOT NULL CONSTRAINT job_outsourcing_state CHECK (state IN ('to_be_sent', 'in_progress', 'complete')),
  supplier_id      UUID REFERENCES public.suppliers(id) ON DELETE RESTRICT,
  supplier_name    TEXT CONSTRAINT job_outsourcing_supplier_name CHECK (supplier_name IS NULL OR char_length(btrim(supplier_name)) BETWEEN 1 AND 200),
  due_back         DATE,
  marked_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Plain uuids, no foreign key: removing a login must never rewrite (or be blocked by) the record.
  marked_by        UUID NOT NULL,
  sent_out_at      TIMESTAMPTZ,
  sent_out_by      UUID,
  back_in_at       TIMESTAMPTZ,
  back_in_by       UUID,
  CONSTRAINT job_outsourcing_one_per_job UNIQUE (job_id),
  CONSTRAINT job_outsourcing_state_fits CHECK (
    (state = 'to_be_sent' AND supplier_id IS NULL AND supplier_name IS NULL AND due_back IS NULL AND sent_out_at IS NULL AND sent_out_by IS NULL AND back_in_at IS NULL AND back_in_by IS NULL)
    OR (state = 'in_progress' AND supplier_id IS NOT NULL AND supplier_name IS NOT NULL AND sent_out_at IS NOT NULL AND sent_out_by IS NOT NULL AND back_in_at IS NULL AND back_in_by IS NULL)
    OR (state = 'complete' AND supplier_id IS NOT NULL AND supplier_name IS NOT NULL AND sent_out_at IS NOT NULL AND sent_out_by IS NOT NULL AND back_in_at IS NOT NULL AND back_in_by IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_job_outsourcing_org ON public.job_outsourcing (organization_id, state);

-- ---- 3. Row security and grants (reads exactly as wide as the jobs reads) ---------------------------------------------------------
ALTER TABLE public.job_outsourcing ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.job_outsourcing FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.job_outsourcing TO authenticated;
DROP POLICY IF EXISTS "job_outsourcing rbac select" ON public.job_outsourcing;
CREATE POLICY "job_outsourcing rbac select" ON public.job_outsourcing FOR SELECT TO authenticated
  USING (organization_id = (SELECT public.current_user_organization_id()) AND (SELECT public.has_org_role(ARRAY['admin', 'office', 'workshop', 'viewer'])));

DROP TRIGGER IF EXISTS zz_same_org_job_id ON public.job_outsourcing;
CREATE TRIGGER zz_same_org_job_id BEFORE INSERT OR UPDATE ON public.job_outsourcing
  FOR EACH ROW EXECUTE FUNCTION public.enforce_same_org_parent('jobs', 'job_id');
DROP TRIGGER IF EXISTS zz_same_org_supplier_id ON public.job_outsourcing;
CREATE TRIGGER zz_same_org_supplier_id BEFORE INSERT OR UPDATE ON public.job_outsourcing
  FOR EACH ROW EXECUTE FUNCTION public.enforce_same_org_parent('suppliers', 'supplier_id');
DROP TRIGGER IF EXISTS support_read_only ON public.job_outsourcing;
CREATE TRIGGER support_read_only BEFORE INSERT OR UPDATE OR DELETE ON public.job_outsourcing
  FOR EACH STATEMENT EXECUTE FUNCTION public.support_readonly_guard();
DROP TRIGGER IF EXISTS admin_mfa ON public.job_outsourcing;
CREATE TRIGGER admin_mfa BEFORE INSERT OR UPDATE OR DELETE ON public.job_outsourcing
  FOR EACH STATEMENT EXECUTE FUNCTION public.require_admin_mfa_guard();

-- ---- 4. Forward-only guard (every role) -------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.job_outsourcing_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- Browser sessions can never delete (except the undo below). Removing a whole company (service role / owner) stays possible.
    -- The one exception: undo_outsource_job removing a to_be_sent record, which names the row in a transaction-local setting just before.
    IF coalesce(nullif(current_setting('role', TRUE), 'none'), session_user::TEXT) IN ('anon', 'authenticated')
       AND NOT (OLD.state = 'to_be_sent' AND coalesce(current_setting('p177.undo_row', TRUE), '') = OLD.id::TEXT) THEN
      RAISE EXCEPTION 'Outsourcing records cannot be deleted.' USING ERRCODE = '42501', HINT = 'append_only';
    END IF;
    RETURN OLD;
  END IF;
  -- UPDATE: only to_be_sent -> in_progress -> complete, and the facts already recorded never change.
  IF NEW.id = OLD.id AND NEW.organization_id = OLD.organization_id AND NEW.job_id = OLD.job_id
     AND NEW.marked_at = OLD.marked_at AND NEW.marked_by = OLD.marked_by
     AND ((OLD.state = 'to_be_sent' AND NEW.state = 'in_progress')
       OR (OLD.state = 'in_progress' AND NEW.state = 'complete'
           AND NEW.supplier_id = OLD.supplier_id AND NEW.supplier_name = OLD.supplier_name AND NEW.due_back IS NOT DISTINCT FROM OLD.due_back
           AND NEW.sent_out_at = OLD.sent_out_at AND NEW.sent_out_by = OLD.sent_out_by)) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'An outsourcing record only moves forward (to be sent, in progress, complete) and is never edited.' USING ERRCODE = '42501', HINT = 'append_only';
END
$$;
REVOKE ALL ON FUNCTION public.job_outsourcing_guard() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS job_outsourcing_guard ON public.job_outsourcing;
CREATE TRIGGER job_outsourcing_guard BEFORE UPDATE OR DELETE ON public.job_outsourcing
  FOR EACH ROW EXECUTE FUNCTION public.job_outsourcing_guard();

-- ---- 5. Caller guard (internal) ---------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.outsourcing_caller(p_roles TEXT[] DEFAULT ARRAY['admin', 'office'])
RETURNS UUID
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org     UUID := public.current_user_organization_id();
  v_session JSONB;
BEGIN
  PERFORM public.assert_privileged_aal();
  SELECT public.my_session() INTO v_session;
  IF auth.uid() IS NULL OR v_org IS NULL OR NOT public.has_org_role(p_roles)
     OR coalesce((v_session ->> 'support')::BOOLEAN, FALSE) OR coalesce((v_session ->> 'read_only')::BOOLEAN, FALSE) THEN
    RAISE EXCEPTION 'Not permitted' USING ERRCODE = '42501';
  END IF;
  RETURN v_org;
END
$$;
REVOKE ALL ON FUNCTION public.outsourcing_caller(TEXT[]) FROM PUBLIC, anon, authenticated;

-- The signed-in person's display name for the job's history: the profile's full name, never an e-mail address (job_flow_events refuses an '@').
CREATE OR REPLACE FUNCTION public.outsourcing_actor_name(p_uid UUID)
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT CASE WHEN n IS NULL OR position('@' IN n) > 0 THEN NULL ELSE left(n, 100) END
    FROM (SELECT nullif(btrim(regexp_replace(coalesce(p.full_name, ''), '[[:cntrl:]]+', ' ', 'g')), '') AS n FROM public.user_profiles p WHERE p.id = p_uid) x
$$;
REVOKE ALL ON FUNCTION public.outsourcing_actor_name(UUID) FROM PUBLIC, anon, authenticated;

-- ---- 6. Mark as outsourced ----------------------------------------------------------------------------------------------------------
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

-- ---- 7. Send out ----------------------------------------------------------------------------------------------------------------------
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

-- ---- 8. Back in ------------------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.receive_back_job(p_job UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org UUID := public.outsourcing_caller(ARRAY['admin', 'office', 'workshop']);
  v_uid UUID := auth.uid();
  v_job public.jobs%ROWTYPE;
  v_row public.job_outsourcing;
BEGIN
  SELECT * INTO v_job FROM public.jobs j WHERE j.id = p_job AND j.organization_id = v_org FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Job not found' USING ERRCODE = 'P0002';
  END IF;
  SELECT * INTO v_row FROM public.job_outsourcing o WHERE o.job_id = p_job AND o.organization_id = v_org FOR UPDATE;
  IF NOT FOUND OR v_row.state IS DISTINCT FROM 'in_progress' THEN
    RAISE EXCEPTION 'This job has not been sent out, or is already back in' USING ERRCODE = '55000', HINT = 'wrong_state';
  END IF;

  UPDATE public.job_outsourcing SET state = 'complete', back_in_at = now(), back_in_by = v_uid WHERE id = v_row.id RETURNING * INTO v_row;

  INSERT INTO public.job_flow_events (organization_id, job_id, kind, actor_user_id, actor_name, worksheet_version, detail)
  VALUES (v_org, p_job, 'back_in', v_uid, public.outsourcing_actor_name(v_uid), v_job.worksheet_version,
          jsonb_build_object('supplier_id', v_row.supplier_id, 'sent_out_at', v_row.sent_out_at));

  INSERT INTO security_audit.audit_log (organization_id, actor_user_id, actor_email, action, entity_table, entity_id, new_data, metadata)
  VALUES (v_org, v_uid, nullif(auth.jwt() ->> 'email', ''), 'outsourcing.back_in', 'job_outsourcing', v_row.id::TEXT,
          jsonb_build_object('job_id', v_row.job_id, 'state', v_row.state, 'supplier_id', v_row.supplier_id),
          jsonb_build_object('source', 'job_outsourcing_function'));

  RETURN jsonb_build_object('job_id', v_row.job_id, 'state', v_row.state, 'back_in_at', v_row.back_in_at);
END
$$;
REVOKE ALL ON FUNCTION public.receive_back_job(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.receive_back_job(UUID) TO authenticated;

-- ---- 8b. Undo a mistaken mark (only before Send out) ------------------------------------------------------------------------------------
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

-- ---- 9. Self-check: the table, its one read policy, no write grant to any API role ----------------------------------------------------------
DO $check$
BEGIN
  IF to_regclass('public.job_outsourcing') IS NULL
     OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.job_outsourcing'::regclass)
     OR (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'job_outsourcing') <> 1
     OR has_table_privilege('authenticated', 'public.job_outsourcing', 'INSERT, UPDATE, DELETE, TRUNCATE')
     OR has_table_privilege('anon', 'public.job_outsourcing', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE')
     OR NOT EXISTS (SELECT 1 FROM pg_constraint c WHERE c.conrelid = 'public.job_flow_events'::regclass AND c.conname = 'job_flow_events_kind_check'
                     AND pg_get_constraintdef(c.oid) LIKE '%sent_out%' AND pg_get_constraintdef(c.oid) LIKE '%back_in%' AND pg_get_constraintdef(c.oid) LIKE '%early_release%') THEN
    RAISE EXCEPTION 'p177 self-check failed: public.job_outsourcing or the job_flow_events kind check is not as written';
  END IF;
END
$check$;
COMMIT;
