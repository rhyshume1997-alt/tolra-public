-- p183 (proposed release 183, after 167): Platform > Rollouts gains ONE more entry, "New design (all screens)" (switch key 'ui-v2:all'), which turns
-- the finished UI v2 redesign on or off for the chosen companies by setting or clearing every screen's own 'ui-<screen>-v2:on' marker in
-- organization_settings.hidden_nav together (module G, platform owner area; follows p167). Owner: Rhys Hume. PROPOSAL ONLY. Not applied anywhere
-- hosted. Rollback: supabase/proposals/p183_rollouts_new_design.rollback.sql. Needs release 167 installed exactly as shipped (or this file already
-- applied); refuses, changing nothing, otherwise.
--
-- WHY: every main screen has a finished redesign behind its own per-company marker (the list is UI_V2_SKIN_ROUTES in components/ui/ui-v2-skin.tsx),
--   but nothing lets the owner turn those markers on, so every company still sees the old look. 167's apply function accepts only six markers.
-- WHAT CHANGES (CREATE OR REPLACE, same signatures, same SECURITY DEFINER, same search_path, same grants and revokes as 167):
--   * platform_rollout_apply: still accepts the six 167 markers, unchanged in effect, and now also the switch key 'ui-v2:all', which stands for the
--     25 new-design markers below. Turning it ON appends whichever of the 25 a company does not have yet (in this order, after its existing list);
--     OFF removes all 25. A company already fully on (or fully off) is not written. One log row per call, switch_marker 'ui-v2:all', all in one
--     transaction as before. Everything else (service role only, owner re-check, active companies only for ON, 1 to 200 distinct companies,
--     phase up to 60 characters, the advisory lock) is 167's text.
--   * platform_rollout_overview: a company's "on" list also shows which of the 25 new-design markers it has (the app works out on / partly / off),
--     and a new top-level key 'switches' lists the switch keys this database accepts (the six and 'ui-v2:all'). The app offers "New design" only
--     when 'switches' names it, so before p183 (167's overview has no 'switches') the screen never offers a switch the database would refuse.
-- NOT CHANGED: 'reports:on'. The Reports screen's new design ('ui-reports-v2:on') shows only where Reports itself is also on, so the new-design entry
--   never turns Reports on. No table, column, constraint, policy, trigger, grant or other function changes; the other five 167 functions keep 167's
--   text. Nothing is switched on by this file and no company's settings are read or written by it.
-- AFTER IT: 167's verify row and release_preflight.sql's "post-144 marker 167 roadmap_rollouts" accept either 167's or p183's body fingerprint (as
--   121 did for 119), so 167 still reads applied. The verify block at the end of p183_rollouts_new_design.rehearsal.md checks p183 itself. 167's own
--   release and rollback files refuse while p183 is in place (they see changed bodies): roll p183 back first.
-- STATE is judged by the seven rollout function bodies (whitespace ignored): 167's (ec318b0a...): applies. p183's (9e473141...): running again
--   changes nothing. Anything else, or 167 missing: REFUSES, changes nothing. INPUTS: the database. OUTPUTS: two function bodies replaced.
-- Must not change: any other function (the self-check compares a fingerprint of every other function in public and security_audit, with grants),
--   organizations, and organization_settings (columns, constraints, triggers, policies, grants, row security and every row).
-- Production only with Rhys's separate yes on this exact file after a fresh backup.
BEGIN;

-- ---- 0. Needs 167 exactly as shipped, or p183 already applied (refuses, changing nothing, otherwise) ----------------------------------------
DO $needs$
DECLARE
  v_tables INTEGER := (SELECT count(*) FROM pg_catalog.pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relname IN ('platform_roadmap_items', 'platform_rollout_log') AND c.relkind = 'r');
  v_fns    INTEGER := (SELECT count(*) FROM pg_catalog.pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('platform_rollout_log_guard','_platform_owner_check','platform_roadmap_list','platform_roadmap_save','platform_roadmap_move','platform_rollout_overview','platform_rollout_apply'));
  v_bodies TEXT := (SELECT md5(string_agg(md5(regexp_replace(p.prosrc, '\s', '', 'g')), '' ORDER BY p.proname)) FROM pg_catalog.pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('platform_rollout_log_guard','_platform_owner_check','platform_roadmap_list','platform_roadmap_save','platform_roadmap_move','platform_rollout_overview','platform_rollout_apply'));
  v_cols   TEXT := (SELECT md5(string_agg(concat_ws('|', c.table_name, c.column_name, c.data_type, c.is_nullable, coalesce(c.column_default, '')), ';' ORDER BY c.table_name, c.ordinal_position)) FROM information_schema.columns c WHERE c.table_schema = 'public' AND c.table_name IN ('platform_roadmap_items', 'platform_rollout_log'));
BEGIN
  IF to_regclass('public.organizations') IS NULL OR to_regclass('public.organization_settings') IS NULL OR to_regclass('security_audit.platform_admins') IS NULL THEN
    RAISE EXCEPTION 'p183: public.organizations, public.organization_settings or security_audit.platform_admins is missing; nothing was changed';
  END IF;
  IF v_tables <> 2 OR v_fns <> 7 OR v_cols IS DISTINCT FROM '49a0d757be4df0ee3b1101c0b2b1f74d'
     OR to_regprocedure('public.platform_rollout_apply(uuid,text,text,uuid[],boolean,text)') IS NULL OR to_regprocedure('public.platform_rollout_overview()') IS NULL THEN
    RAISE EXCEPTION 'p183 needs release 167 (Roadmap and Rollouts) applied first, exactly as shipped; nothing was changed';
  END IF;
  IF v_bodies IS DISTINCT FROM 'ec318b0a585fdf72cbbb60a0f49f70e6' AND v_bodies IS DISTINCT FROM '9e4731411a695cb88b43a36681fa21ec' THEN
    RAISE EXCEPTION 'p183: the rollout functions are neither 167''s nor p183''s; stop and compare them first, nothing was changed';
  END IF;
END
$needs$;

-- Before: a fingerprint of everything p183 must not touch (167's fingerprint, unchanged). Session-only helper, dropped before COMMIT.
CREATE FUNCTION pg_temp.p183_fingerprint()
RETURNS TABLE (kind TEXT, fp TEXT)
LANGUAGE sql
AS $p183fp$
  SELECT 'every other function (name, args, security, config, body, grants)'::TEXT,
         md5(coalesce(string_agg(md5(concat_ws('|', n.nspname, p.proname, pg_catalog.pg_get_function_identity_arguments(p.oid), p.prosecdef::TEXT, coalesce(p.proconfig::TEXT, ''), md5(p.prosrc), coalesce(p.proacl::TEXT, ''))), '' ORDER BY n.nspname, p.proname, pg_catalog.pg_get_function_identity_arguments(p.oid)), ''))
  FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname IN ('public', 'security_audit') AND NOT (n.nspname = 'public' AND p.proname IN ('platform_rollout_overview','platform_rollout_apply'))
    AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
  UNION ALL SELECT 'the two rollout functions: signature, security, config, grants',
         md5(coalesce(string_agg(concat_ws('|', p.proname, pg_catalog.pg_get_function_identity_arguments(p.oid), p.prosecdef::TEXT, p.provolatile::TEXT, coalesce(p.proconfig::TEXT, ''), coalesce(p.proacl::TEXT, ''), p.prorettype::regtype::TEXT), ';' ORDER BY p.proname), ''))
  FROM pg_catalog.pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('platform_rollout_overview','platform_rollout_apply')
  UNION ALL SELECT 'organization_settings: columns',
         md5(coalesce(string_agg(concat_ws('|', c.column_name, c.data_type, c.is_nullable, coalesce(c.column_default, '')), ';' ORDER BY c.ordinal_position), ''))
  FROM information_schema.columns c WHERE c.table_schema = 'public' AND c.table_name = 'organization_settings'
  UNION ALL SELECT 'organization_settings: constraints',
         md5(coalesce(string_agg(concat_ws('|', k.conname, pg_catalog.pg_get_constraintdef(k.oid)), ';' ORDER BY k.conname), ''))
  FROM pg_catalog.pg_constraint k WHERE k.conrelid = 'public.organization_settings'::regclass
  UNION ALL SELECT 'organization_settings: triggers',
         md5(coalesce(string_agg(concat_ws('|', t.tgname, t.tgenabled::TEXT, pg_catalog.pg_get_triggerdef(t.oid)), ';' ORDER BY t.tgname), ''))
  FROM pg_catalog.pg_trigger t WHERE NOT t.tgisinternal AND t.tgrelid = 'public.organization_settings'::regclass
  UNION ALL SELECT 'organization_settings: policies',
         md5(coalesce(string_agg(concat_ws('|', p.policyname, p.permissive, p.roles::TEXT, p.cmd, coalesce(p.qual, ''), coalesce(p.with_check, '')), ';' ORDER BY p.policyname), ''))
  FROM pg_catalog.pg_policies p WHERE p.schemaname = 'public' AND p.tablename = 'organization_settings'
  UNION ALL SELECT 'organization_settings: row security, owner, grants',
         coalesce(string_agg(c.relname || '|' || c.relrowsecurity::TEXT || '|' || c.relforcerowsecurity::TEXT || '|' || c.relowner::regrole::TEXT || '|' || coalesce(c.relacl::TEXT, ''), ';' ORDER BY c.relname), '')
  FROM pg_catalog.pg_class c WHERE c.oid = 'public.organization_settings'::regclass
  UNION ALL SELECT 'organization_settings rows', md5(coalesce(string_agg(to_jsonb(s)::TEXT, ';' ORDER BY s.organization_id), ''))
  FROM public.organization_settings s
  UNION ALL SELECT 'organizations rows', md5(coalesce(string_agg(to_jsonb(o)::TEXT, ';' ORDER BY o.id), ''))
  FROM public.organizations o
  UNION ALL SELECT 'rollout log rows', md5(coalesce(string_agg(to_jsonb(l)::TEXT, ';' ORDER BY l.id), ''))
  FROM public.platform_rollout_log l
$p183fp$;
CREATE TEMP TABLE p183_before ON COMMIT DROP AS SELECT * FROM pg_temp.p183_fingerprint();

-- ---- 1. What the Rollouts screen shows: 167's text, plus the 'switches' key and the 25 new-design markers a company's "on" list may show -------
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
    'switches', to_jsonb(ARRAY['reports:on', 'reports-revenue:on', 'iso-templates:on', 'job-time-variance:on', 'job-ncr-register:on', 'tooly-admin-tour:on', 'ui-v2:all']),
    'companies', coalesce((SELECT jsonb_agg(jsonb_build_object('organization_id', o.id, 'name', o.name, 'slug', o.slug, 'status', o.status,
                             'on', to_jsonb(coalesce((SELECT array_agg(m ORDER BY m) FROM unnest(coalesce(s.hidden_nav, '{}'::TEXT[])) m
                                                       WHERE m = ANY (ARRAY['reports:on', 'reports-revenue:on', 'iso-templates:on', 'job-time-variance:on', 'job-ncr-register:on', 'tooly-admin-tour:on']
                                                                   || ARRAY['ui-jobs-v2:on', 'ui-quotes-v2:on', 'ui-customers-v2:on', 'ui-invoices-v2:on', 'ui-settings-v2:on', 'ui-dashboard-v2:on', 'ui-reports-v2:on', 'ui-rfq-v2:on', 'ui-purchase-orders-v2:on', 'ui-suppliers-v2:on', 'ui-delivery-notes-v2:on', 'ui-approval-v2:on', 'ui-time-v2:on', 'ui-ai-v2:on', 'ui-numbers-v2:on', 'ui-email-v2:on', 'ui-sales-orders-v2:on', 'ui-schedule-v2:on', 'ui-admin-activity-v2:on', 'ui-admin-security-v2:on', 'ui-admin-data-v2:on', 'ui-admin-xero-v2:on', 'ui-admin-integrations-v2:on', 'ui-admin-users-v2:on', 'ui-admin-iso-v2:on'])), '{}'::TEXT[]))) ORDER BY o.name, o.id)
                           FROM public.organizations o LEFT JOIN public.organization_settings s ON s.organization_id = o.id), '[]'::JSONB),
    'log', coalesce((SELECT jsonb_agg(jsonb_build_object('id', l.id, 'created_at', l.created_at, 'actor_email', l.actor_email, 'switch', l.switch_marker,
                             'turned_on', l.turned_on, 'phase', l.phase, 'org_names', to_jsonb(l.org_names), 'changed', cardinality(l.changed_org_ids)) ORDER BY l.created_at DESC, l.id)
                     FROM (SELECT * FROM public.platform_rollout_log ORDER BY created_at DESC, id LIMIT 200) l), '[]'::JSONB));
END
$$;
REVOKE ALL ON FUNCTION public.platform_rollout_overview() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.platform_rollout_overview() TO authenticated;

-- ---- 2. Turn ONE switch on or off for the named companies, and write one log row, in one transaction -------------------------------------------
-- 167's text, except: the switch may also be 'ui-v2:all' (New design, all screens), which stands for the 25 markers in v_new_design; v_set is the
-- markers the call changes (one marker for the six 167 switches, as before); ON appends the ones a company lacks, OFF removes all of them.
CREATE OR REPLACE FUNCTION public.platform_rollout_apply(p_actor UUID, p_actor_email TEXT, p_switch TEXT, p_orgs UUID[], p_on BOOLEAN, p_phase TEXT)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, security_audit
AS $$
DECLARE
  v_markers    TEXT[] := ARRAY['reports:on', 'reports-revenue:on', 'iso-templates:on', 'job-time-variance:on', 'job-ncr-register:on', 'tooly-admin-tour:on'];
  v_new_design TEXT[] := ARRAY['ui-jobs-v2:on', 'ui-quotes-v2:on', 'ui-customers-v2:on', 'ui-invoices-v2:on', 'ui-settings-v2:on', 'ui-dashboard-v2:on', 'ui-reports-v2:on', 'ui-rfq-v2:on', 'ui-purchase-orders-v2:on', 'ui-suppliers-v2:on', 'ui-delivery-notes-v2:on', 'ui-approval-v2:on', 'ui-time-v2:on', 'ui-ai-v2:on', 'ui-numbers-v2:on', 'ui-email-v2:on', 'ui-sales-orders-v2:on', 'ui-schedule-v2:on', 'ui-admin-activity-v2:on', 'ui-admin-security-v2:on', 'ui-admin-data-v2:on', 'ui-admin-xero-v2:on', 'ui-admin-integrations-v2:on', 'ui-admin-users-v2:on', 'ui-admin-iso-v2:on'];
  v_set        TEXT[];
  v_phase      TEXT := btrim(coalesce(p_phase, ''));
  v_email      TEXT := btrim(coalesce(p_actor_email, ''));
  v_names      TEXT[];
  v_changed    UUID[];
  v_log        UUID;
BEGIN
  IF auth.uid() IS NOT NULL THEN
    RAISE EXCEPTION 'Rollouts are applied by the server, not by a signed-in session.' USING ERRCODE = '42501', HINT = 'service_only';
  END IF;
  IF p_actor IS NULL OR NOT EXISTS (SELECT 1 FROM security_audit.platform_admins a WHERE a.user_id = p_actor) THEN
    RAISE EXCEPTION 'Platform access only' USING ERRCODE = '42501', HINT = 'platform_required';
  END IF;
  IF p_switch IS NULL OR NOT (p_switch = ANY (v_markers) OR p_switch = 'ui-v2:all') THEN
    RAISE EXCEPTION 'That is not a switch that can be rolled out' USING ERRCODE = '22023', HINT = 'unknown_switch';
  END IF;
  v_set := CASE WHEN p_switch = 'ui-v2:all' THEN v_new_design ELSE ARRAY[p_switch] END;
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
      SELECT o.id, v_set FROM public.organizations o WHERE o.id = ANY (p_orgs)
      ON CONFLICT (organization_id) DO UPDATE
        SET hidden_nav = s.hidden_nav || ARRAY(SELECT u.m FROM unnest(v_set) WITH ORDINALITY AS u(m, i) WHERE NOT (u.m = ANY (s.hidden_nav)) ORDER BY u.i)
        WHERE NOT (s.hidden_nav @> v_set)
      RETURNING s.organization_id)
    SELECT coalesce(array_agg(organization_id ORDER BY organization_id), '{}') INTO v_changed FROM changed;
  ELSE
    WITH changed AS (
      UPDATE public.organization_settings s
         SET hidden_nav = ARRAY(SELECT u.m FROM unnest(s.hidden_nav) WITH ORDINALITY AS u(m, i) WHERE u.m IS NULL OR NOT (u.m = ANY (v_set)) ORDER BY u.i)
       WHERE s.organization_id = ANY (p_orgs) AND s.hidden_nav && v_set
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

-- ---- 3. Self-check: p183's bodies, 167's grants, and nothing else changed -------------------------------------------------------------------------
DO $p183_self_check$
BEGIN
  IF (SELECT md5(string_agg(md5(regexp_replace(p.prosrc, '\s', '', 'g')), '' ORDER BY p.proname)) FROM pg_catalog.pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('platform_rollout_log_guard','_platform_owner_check','platform_roadmap_list','platform_roadmap_save','platform_roadmap_move','platform_rollout_overview','platform_rollout_apply')) IS DISTINCT FROM '9e4731411a695cb88b43a36681fa21ec' THEN
    RAISE EXCEPTION 'p183 self-check: the seven rollout functions must be 167''s five and p183''s two exactly';
  END IF;
  IF has_function_privilege('anon', 'public.platform_rollout_overview()', 'EXECUTE') OR has_function_privilege('public', 'public.platform_rollout_overview()', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.platform_rollout_overview()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.platform_rollout_apply(uuid,text,text,uuid[],boolean,text)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.platform_rollout_apply(uuid,text,text,uuid[],boolean,text)', 'EXECUTE')
     OR has_function_privilege('public', 'public.platform_rollout_apply(uuid,text,text,uuid[],boolean,text)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.platform_rollout_apply(uuid,text,text,uuid[],boolean,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'p183 self-check: function grants are wrong (overview: signed-in only; apply: service role only)';
  END IF;
  IF EXISTS (SELECT * FROM pg_temp.p183_before EXCEPT SELECT * FROM pg_temp.p183_fingerprint())
     OR EXISTS (SELECT * FROM pg_temp.p183_fingerprint() EXCEPT SELECT * FROM pg_temp.p183_before) THEN
    RAISE EXCEPTION 'p183 self-check: another function, a grant, organizations, organization_settings or the rollout log changed';
  END IF;
END
$p183_self_check$;
DROP TABLE pg_temp.p183_before;
DROP FUNCTION pg_temp.p183_fingerprint();
COMMIT;
