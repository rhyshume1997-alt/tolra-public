-- p179 (proposed): enforce the company Costing switch ('pricing-costs:on') in the DATABASE, not only in the app.
-- PROPOSAL ONLY. Not applied to production. Rehearsed on the scratch database only: supabase/proposals/p179_pricing_costs_switch_in_sql.rehearsal.md.
-- Rollback: supabase/proposals/p179_pricing_costs_switch_in_sql.rollback.sql (restores the exact p172 / p176 function bodies).
--
-- WHY: the Costing switch lives in organization_settings.hidden_nav as the positive marker 'pricing-costs:on' (lib/costing/costing-switch.ts).
-- p172's pricing_costs_admin_caller() and p176's pricing_rates_caller() did not check it, so an admin of a company with the switch OFF could call
-- pricing_costs_overview / set_pricing_profit_viewer / save_pricing_costs / save_pricing_rates directly. Same pattern as 'issues:on' in p165.
-- INPUTS: the database. OUTPUTS: the two internal caller functions replaced (CREATE OR REPLACE): same name, arguments, return type (UUID),
--   SECURITY DEFINER, search_path = pg_catalog, public, same revokes (no grant to any browser role). Each body is the existing one plus, AFTER all the
--   existing permission checks (so a non-admin learns nothing about the switch), one more refusal: ERRCODE 42501, HINT 'switch_off', unless the
--   caller's session company has 'pricing-costs:on' in organization_settings.hidden_nav (no row or null list = off).
-- GUARD: refuses, changing nothing, unless pricing_costs_admin_caller() exists with p172's exact body (or p179's, on a second run). pricing_rates_caller()
--   is handled only if p176 is applied (same exact-body rule); if p176 is absent it is skipped with a notice. Safe to run twice.
-- MUST NOT CHANGE: any table, column, policy, trigger, grant, or any other function; the marker text; the app. The read policies are deliberately untouched
--   (see the rehearsal document).
BEGIN;

DO $p179_guard$
DECLARE
  o172 CONSTANT TEXT := $o1$DECLARE
  v_org     UUID := public.current_user_organization_id();
  v_session JSONB;
BEGIN
  PERFORM public.assert_privileged_aal();
  SELECT public.my_session() INTO v_session;
  IF auth.uid() IS NULL OR v_org IS NULL OR NOT public.has_org_role(ARRAY['admin'])
     OR coalesce((v_session ->> 'support')::BOOLEAN, FALSE) OR coalesce((v_session ->> 'read_only')::BOOLEAN, FALSE) THEN
    RAISE EXCEPTION 'Not permitted' USING ERRCODE = '42501';
  END IF;
  RETURN v_org;
END
$o1$;
  n172 CONSTANT TEXT := $n1$DECLARE
  v_org     UUID := public.current_user_organization_id();
  v_session JSONB;
BEGIN
  PERFORM public.assert_privileged_aal();
  SELECT public.my_session() INTO v_session;
  IF auth.uid() IS NULL OR v_org IS NULL OR NOT public.has_org_role(ARRAY['admin'])
     OR coalesce((v_session ->> 'support')::BOOLEAN, FALSE) OR coalesce((v_session ->> 'read_only')::BOOLEAN, FALSE) THEN
    RAISE EXCEPTION 'Not permitted' USING ERRCODE = '42501';
  END IF;
  IF NOT coalesce((SELECT 'pricing-costs:on' = ANY (s.hidden_nav) FROM public.organization_settings s WHERE s.organization_id = v_org), FALSE) THEN
    RAISE EXCEPTION 'Costing is switched off for this company' USING ERRCODE = '42501', HINT = 'switch_off';
  END IF;
  RETURN v_org;
END
$n1$;
  o176 CONSTANT TEXT := $o2$DECLARE
  v_org     UUID := public.current_user_organization_id();
  v_session JSONB;
BEGIN
  PERFORM public.assert_privileged_aal();
  SELECT public.my_session() INTO v_session;
  IF auth.uid() IS NULL OR v_org IS NULL OR NOT public.has_org_role(ARRAY['admin'])
     OR coalesce((v_session ->> 'support')::BOOLEAN, FALSE) OR coalesce((v_session ->> 'read_only')::BOOLEAN, FALSE)
     OR NOT EXISTS (SELECT 1 FROM public.company_pricing_costs c WHERE c.organization_id = v_org AND c.profit_viewer_id = auth.uid()) THEN
    RAISE EXCEPTION 'Not permitted' USING ERRCODE = '42501';
  END IF;
  RETURN v_org;
END
$o2$;
  n176 CONSTANT TEXT := $n2$DECLARE
  v_org     UUID := public.current_user_organization_id();
  v_session JSONB;
BEGIN
  PERFORM public.assert_privileged_aal();
  SELECT public.my_session() INTO v_session;
  IF auth.uid() IS NULL OR v_org IS NULL OR NOT public.has_org_role(ARRAY['admin'])
     OR coalesce((v_session ->> 'support')::BOOLEAN, FALSE) OR coalesce((v_session ->> 'read_only')::BOOLEAN, FALSE)
     OR NOT EXISTS (SELECT 1 FROM public.company_pricing_costs c WHERE c.organization_id = v_org AND c.profit_viewer_id = auth.uid()) THEN
    RAISE EXCEPTION 'Not permitted' USING ERRCODE = '42501';
  END IF;
  IF NOT coalesce((SELECT 'pricing-costs:on' = ANY (s.hidden_nav) FROM public.organization_settings s WHERE s.organization_id = v_org), FALSE) THEN
    RAISE EXCEPTION 'Costing is switched off for this company' USING ERRCODE = '42501', HINT = 'switch_off';
  END IF;
  RETURN v_org;
END
$n2$;
  v_src TEXT;
BEGIN
  IF to_regclass('public.organization_settings') IS NULL THEN
    RAISE EXCEPTION 'p179: public.organization_settings not found; nothing was changed';
  END IF;
  SELECT regexp_replace(p.prosrc, '\s', '', 'g') INTO v_src
    FROM pg_proc p WHERE p.oid = to_regprocedure('public.pricing_costs_admin_caller()')
     AND p.prosecdef AND p.prorettype = 'uuid'::regtype AND p.proconfig = ARRAY['search_path=pg_catalog, public'];
  IF v_src IS NULL THEN
    RAISE EXCEPTION 'p179: public.pricing_costs_admin_caller() (p172) not found or not SECURITY DEFINER with the expected search_path; nothing was changed';
  END IF;
  IF v_src NOT IN (regexp_replace(o172, '\s', '', 'g'), regexp_replace(n172, '\s', '', 'g')) THEN
    RAISE EXCEPTION 'p179: pricing_costs_admin_caller() is not exactly p172''s body; nothing was changed';
  END IF;
  IF to_regprocedure('public.pricing_rates_caller()') IS NULL THEN
    RAISE NOTICE 'p179: pricing_rates_caller() (p176) is not installed; only the p172 function is changed';
  ELSE
    SELECT regexp_replace(p.prosrc, '\s', '', 'g') INTO v_src
      FROM pg_proc p WHERE p.oid = to_regprocedure('public.pricing_rates_caller()')
       AND p.prosecdef AND p.prorettype = 'uuid'::regtype AND p.proconfig = ARRAY['search_path=pg_catalog, public'];
    IF v_src IS NULL OR v_src NOT IN (regexp_replace(o176, '\s', '', 'g'), regexp_replace(n176, '\s', '', 'g')) THEN
      RAISE EXCEPTION 'p179: pricing_rates_caller() is not exactly p176''s body; nothing was changed';
    END IF;
  END IF;
END
$p179_guard$;

-- ---- 1. p172's caller guard + the switch -------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.pricing_costs_admin_caller()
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
  IF auth.uid() IS NULL OR v_org IS NULL OR NOT public.has_org_role(ARRAY['admin'])
     OR coalesce((v_session ->> 'support')::BOOLEAN, FALSE) OR coalesce((v_session ->> 'read_only')::BOOLEAN, FALSE) THEN
    RAISE EXCEPTION 'Not permitted' USING ERRCODE = '42501';
  END IF;
  IF NOT coalesce((SELECT 'pricing-costs:on' = ANY (s.hidden_nav) FROM public.organization_settings s WHERE s.organization_id = v_org), FALSE) THEN
    RAISE EXCEPTION 'Costing is switched off for this company' USING ERRCODE = '42501', HINT = 'switch_off';
  END IF;
  RETURN v_org;
END
$$;
REVOKE ALL ON FUNCTION public.pricing_costs_admin_caller() FROM PUBLIC, anon, authenticated;

-- ---- 2. p176's caller guard + the switch (only when p176 is installed) ----------------------------------------------------------
DO $p179_rates$
BEGIN
  IF to_regprocedure('public.pricing_rates_caller()') IS NULL THEN RETURN; END IF;
  EXECUTE $f$
CREATE OR REPLACE FUNCTION public.pricing_rates_caller()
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
  IF auth.uid() IS NULL OR v_org IS NULL OR NOT public.has_org_role(ARRAY['admin'])
     OR coalesce((v_session ->> 'support')::BOOLEAN, FALSE) OR coalesce((v_session ->> 'read_only')::BOOLEAN, FALSE)
     OR NOT EXISTS (SELECT 1 FROM public.company_pricing_costs c WHERE c.organization_id = v_org AND c.profit_viewer_id = auth.uid()) THEN
    RAISE EXCEPTION 'Not permitted' USING ERRCODE = '42501';
  END IF;
  IF NOT coalesce((SELECT 'pricing-costs:on' = ANY (s.hidden_nav) FROM public.organization_settings s WHERE s.organization_id = v_org), FALSE) THEN
    RAISE EXCEPTION 'Costing is switched off for this company' USING ERRCODE = '42501', HINT = 'switch_off';
  END IF;
  RETURN v_org;
END
$$;
$f$;
  REVOKE ALL ON FUNCTION public.pricing_rates_caller() FROM PUBLIC, anon, authenticated;
END
$p179_rates$;

-- ---- Self-check ------------------------------------------------------------------------------------------------------------
DO $p179_check$
DECLARE
  r RECORD;
BEGIN
  FOR r IN SELECT p.proname, p.prosrc, p.prosecdef, p.proconfig, p.prorettype FROM pg_proc p
            WHERE p.oid IN (to_regprocedure('public.pricing_costs_admin_caller()'), to_regprocedure('public.pricing_rates_caller()')) LOOP
    IF NOT r.prosecdef OR r.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog, public'] OR r.prorettype <> 'uuid'::regtype
       OR r.prosrc NOT LIKE '%''pricing-costs:on''%' OR r.prosrc NOT LIKE '%switch_off%'
       OR has_function_privilege('anon', (r.proname || '()')::regprocedure, 'EXECUTE')
       OR has_function_privilege('authenticated', (r.proname || '()')::regprocedure, 'EXECUTE') THEN
      RAISE EXCEPTION 'p179 self-check failed for %; the transaction is rolled back', r.proname;
    END IF;
  END LOOP;
  IF to_regprocedure('public.pricing_costs_admin_caller()') IS NULL THEN
    RAISE EXCEPTION 'p179 self-check failed; the transaction is rolled back';
  END IF;
END
$p179_check$;
COMMIT;
