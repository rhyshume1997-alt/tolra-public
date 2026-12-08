-- Rollback of p183 (supabase/proposals/p183_rollouts_new_design.sql). Puts back the EXACT release 167 text of platform_rollout_overview and
-- platform_rollout_apply (copied from supabase/proposals/p167_roadmap_rollouts.sql; same signatures, SECURITY DEFINER, search_path, grants), so the
-- Rollouts screen again accepts only 167's six switches. Changes no table, record, policy or company setting, so it never refuses because of data, and
-- it is safe to run twice or when p183 was never applied (the bodies are simply 167's again). Refuses, changing nothing, if 167 is absent or the
-- rollout functions are neither 167's nor p183's.
-- BEFORE RUNNING: turn "New design (all screens)" off everywhere on Platform > Rollouts first if the old look is wanted back. This file does NOT
-- remove any 'ui-<screen>-v2:on' marker a rollout set (it never changes company settings), and after it the Rollouts screen can no longer change
-- those markers. It raises a NOTICE naming every company that still has one (name and id). Log rows for 'ui-v2:all' stay (the log is append-only).
-- STATE: 167's bodies (ec318b0a...) or p183's (6da2d1bb...): restored to 167's. Anything else: REFUSES. Inputs: the database. Outputs: two
-- function bodies. Must not change: anything else. Production only with Rhys's separate yes.
BEGIN;
SET LOCAL lock_timeout = '5s';
DO $needs$
DECLARE
  v_bodies TEXT := (SELECT md5(string_agg(md5(regexp_replace(p.prosrc, '\s', '', 'g')), '' ORDER BY p.proname)) FROM pg_catalog.pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('platform_rollout_log_guard','_platform_owner_check','platform_roadmap_list','platform_roadmap_save','platform_roadmap_move','platform_rollout_overview','platform_rollout_apply'));
  v_left   INTEGER;
  v_names  TEXT;
BEGIN
  IF to_regclass('public.platform_rollout_log') IS NULL OR to_regprocedure('public.platform_rollout_apply(uuid,text,text,uuid[],boolean,text)') IS NULL
     OR to_regprocedure('public.platform_rollout_overview()') IS NULL THEN
    RAISE EXCEPTION 'p183 rollback needs release 167 in place; nothing was changed';
  END IF;
  IF v_bodies IS DISTINCT FROM 'ec318b0a585fdf72cbbb60a0f49f70e6' AND v_bodies IS DISTINCT FROM '6da2d1bb8cd228ed9c43a3985e8a5ac2' THEN
    RAISE EXCEPTION 'p183 rollback: the rollout functions are neither 167''s nor p183''s; stop and compare them first, nothing was changed';
  END IF;
  SELECT count(*), string_agg(coalesce(o.name, '(no company row)') || ' (' || s.organization_id::TEXT || ')', ', ' ORDER BY o.name, s.organization_id)
    INTO v_left, v_names
    FROM public.organization_settings s LEFT JOIN public.organizations o ON o.id = s.organization_id
   WHERE EXISTS (SELECT 1 FROM unnest(s.hidden_nav) m WHERE m = 'ui-v2:off' OR m LIKE 'ui-%-v2:on' OR m LIKE 'ui-%-v2:off');
  IF v_left > 0 THEN
    RAISE NOTICE 'p183 rollback: % companies still have a new-design marker set and this file leaves them as they are: %. To clear them, see p183_rollouts_new_design.rehearsal.md', v_left, v_names;
  END IF;
END
$needs$;

-- ---- 167's text, unchanged ----------------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.platform_rollout_overview()
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  PERFORM public._platform_owner_check(FALSE);
  RETURN jsonb_build_object(
    'companies', coalesce((SELECT jsonb_agg(jsonb_build_object('organization_id', o.id, 'name', o.name, 'slug', o.slug, 'status', o.status,
                             'on', to_jsonb(coalesce((SELECT array_agg(m ORDER BY m) FROM unnest(coalesce(s.hidden_nav, '{}'::TEXT[])) m
                                                       WHERE m = ANY (ARRAY['reports:on', 'reports-revenue:on', 'iso-templates:on', 'job-time-variance:on', 'job-ncr-register:on', 'tooly-admin-tour:on'])), '{}'::TEXT[]))) ORDER BY o.name, o.id)
                           FROM public.organizations o LEFT JOIN public.organization_settings s ON s.organization_id = o.id), '[]'::JSONB),
    'log', coalesce((SELECT jsonb_agg(jsonb_build_object('id', l.id, 'created_at', l.created_at, 'actor_email', l.actor_email, 'switch', l.switch_marker,
                             'turned_on', l.turned_on, 'phase', l.phase, 'org_names', to_jsonb(l.org_names), 'changed', cardinality(l.changed_org_ids)) ORDER BY l.created_at DESC, l.id)
                     FROM (SELECT * FROM public.platform_rollout_log ORDER BY created_at DESC, id LIMIT 200) l), '[]'::JSONB));
END
$$;
REVOKE ALL ON FUNCTION public.platform_rollout_overview() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.platform_rollout_overview() TO authenticated;

-- Turn ONE existing switch on or off for the named companies, and write one log row, in one transaction. Callable only by the service role: the
-- company's own guard (organization_settings_guard_nav) lets only that company's admin change hidden_nav for a signed-in caller, so the app route
-- (which has already checked the platform owner, the second step and a fresh code for "on") calls this with the service role and names the owner.
-- The function checks the owner again, accepts only the six listed markers, changes only that one marker in hidden_nav (nothing else in the list,
-- no other column, no other table), turns on only for active companies, and writes nothing for a company already in the wanted state.
CREATE OR REPLACE FUNCTION public.platform_rollout_apply(p_actor UUID, p_actor_email TEXT, p_switch TEXT, p_orgs UUID[], p_on BOOLEAN, p_phase TEXT)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, security_audit
AS $$
DECLARE
  v_markers TEXT[] := ARRAY['reports:on', 'reports-revenue:on', 'iso-templates:on', 'job-time-variance:on', 'job-ncr-register:on', 'tooly-admin-tour:on'];
  v_phase   TEXT := btrim(coalesce(p_phase, ''));
  v_email   TEXT := btrim(coalesce(p_actor_email, ''));
  v_names   TEXT[];
  v_changed UUID[];
  v_log     UUID;
BEGIN
  IF auth.uid() IS NOT NULL THEN
    RAISE EXCEPTION 'Rollouts are applied by the server, not by a signed-in session.' USING ERRCODE = '42501', HINT = 'service_only';
  END IF;
  IF p_actor IS NULL OR NOT EXISTS (SELECT 1 FROM security_audit.platform_admins a WHERE a.user_id = p_actor) THEN
    RAISE EXCEPTION 'Platform access only' USING ERRCODE = '42501', HINT = 'platform_required';
  END IF;
  IF p_switch IS NULL OR NOT (p_switch = ANY (v_markers)) THEN
    RAISE EXCEPTION 'That is not a switch that can be rolled out' USING ERRCODE = '22023', HINT = 'unknown_switch';
  END IF;
  IF p_on IS NULL OR p_orgs IS NULL OR cardinality(p_orgs) NOT BETWEEN 1 AND 200 OR char_length(v_phase) > 60 OR char_length(v_email) NOT BETWEEN 1 AND 254
     OR (SELECT count(DISTINCT x) FROM unnest(p_orgs) x) <> cardinality(p_orgs) OR EXISTS (SELECT 1 FROM unnest(p_orgs) x WHERE x IS NULL) THEN
    RAISE EXCEPTION 'Invalid rollout' USING ERRCODE = '22023', HINT = 'invalid_rollout';
  END IF;
  IF (SELECT count(*) FROM public.organizations o WHERE o.id = ANY (p_orgs)) <> cardinality(p_orgs) THEN
    RAISE EXCEPTION 'A chosen company was not found' USING ERRCODE = 'P0002', HINT = 'company_not_found';
  END IF;
  IF p_on AND EXISTS (SELECT 1 FROM public.organizations o WHERE o.id = ANY (p_orgs) AND o.status <> 'active') THEN
    RAISE EXCEPTION 'A switch can only be turned on for an active company' USING ERRCODE = '22023', HINT = 'company_not_active';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('platform-rollout', 0));
  SELECT array_agg(o.name ORDER BY o.name, o.id) INTO v_names FROM public.organizations o WHERE o.id = ANY (p_orgs);
  IF p_on THEN
    WITH changed AS (
      INSERT INTO public.organization_settings AS s (organization_id, hidden_nav)
      SELECT o.id, ARRAY[p_switch] FROM public.organizations o WHERE o.id = ANY (p_orgs)
      ON CONFLICT (organization_id) DO UPDATE SET hidden_nav = array_append(s.hidden_nav, p_switch) WHERE NOT (p_switch = ANY (s.hidden_nav))
      RETURNING s.organization_id)
    SELECT coalesce(array_agg(organization_id ORDER BY organization_id), '{}') INTO v_changed FROM changed;
  ELSE
    WITH changed AS (
      UPDATE public.organization_settings s SET hidden_nav = array_remove(s.hidden_nav, p_switch)
       WHERE s.organization_id = ANY (p_orgs) AND p_switch = ANY (s.hidden_nav)
      RETURNING s.organization_id)
    SELECT coalesce(array_agg(organization_id ORDER BY organization_id), '{}') INTO v_changed FROM changed;
  END IF;
  INSERT INTO public.platform_rollout_log (actor_id, actor_email, switch_marker, turned_on, phase, org_ids, org_names, changed_org_ids)
  VALUES (p_actor, v_email, p_switch, p_on, v_phase, p_orgs, v_names, v_changed)
  RETURNING id INTO v_log;
  RETURN jsonb_build_object('log_id', v_log, 'switch', p_switch, 'turned_on', p_on, 'requested', cardinality(p_orgs), 'changed', cardinality(v_changed),
                            'changed_org_ids', to_jsonb(v_changed));
END
$$;
REVOKE ALL ON FUNCTION public.platform_rollout_apply(UUID, TEXT, TEXT, UUID[], BOOLEAN, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.platform_rollout_apply(UUID, TEXT, TEXT, UUID[], BOOLEAN, TEXT) TO service_role;

DO $p183_rollback_self_check$
BEGIN
  IF (SELECT md5(string_agg(md5(regexp_replace(p.prosrc, '\s', '', 'g')), '' ORDER BY p.proname)) FROM pg_catalog.pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('platform_rollout_log_guard','_platform_owner_check','platform_roadmap_list','platform_roadmap_save','platform_roadmap_move','platform_rollout_overview','platform_rollout_apply')) IS DISTINCT FROM 'ec318b0a585fdf72cbbb60a0f49f70e6' THEN
    RAISE EXCEPTION 'p183 rollback self-check: the seven rollout functions must be 167''s exactly';
  END IF;
  IF has_function_privilege('anon', 'public.platform_rollout_overview()', 'EXECUTE') OR NOT has_function_privilege('authenticated', 'public.platform_rollout_overview()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.platform_rollout_apply(uuid,text,text,uuid[],boolean,text)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.platform_rollout_apply(uuid,text,text,uuid[],boolean,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'p183 rollback self-check: function grants are wrong';
  END IF;
END
$p183_rollback_self_check$;
COMMIT;
