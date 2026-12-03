-- Rollback of p179 (supabase/proposals/p179_pricing_costs_switch_in_sql.sql): restores the EXACT p172 pricing_costs_admin_caller() body and,
-- when p176 is installed, the EXACT p176 pricing_rates_caller() body (no switch check). Functions only; no table, policy, trigger or grant changes.
-- Guard: refuses, changing nothing, unless each installed body is p179's or already the original. Safe to run twice. Production only with a separate yes.
BEGIN;
DO $p179_rb_guard$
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
  IF to_regprocedure('public.pricing_costs_admin_caller()') IS NULL THEN
    RAISE NOTICE 'p179 rollback: pricing_costs_admin_caller() does not exist; nothing to do';
  ELSE
    SELECT regexp_replace(prosrc, '\s', '', 'g') INTO v_src FROM pg_proc WHERE oid = to_regprocedure('public.pricing_costs_admin_caller()');
    IF v_src NOT IN (regexp_replace(o172, '\s', '', 'g'), regexp_replace(n172, '\s', '', 'g')) THEN
      RAISE EXCEPTION 'p179 rollback: pricing_costs_admin_caller() is neither p179''s nor p172''s; nothing was changed';
    END IF;
  END IF;
  IF to_regprocedure('public.pricing_rates_caller()') IS NOT NULL THEN
    SELECT regexp_replace(prosrc, '\s', '', 'g') INTO v_src FROM pg_proc WHERE oid = to_regprocedure('public.pricing_rates_caller()');
    IF v_src NOT IN (regexp_replace(o176, '\s', '', 'g'), regexp_replace(n176, '\s', '', 'g')) THEN
      RAISE EXCEPTION 'p179 rollback: pricing_rates_caller() is neither p179''s nor p176''s; nothing was changed';
    END IF;
  END IF;
END
$p179_rb_guard$;

DO $p179_rb$
BEGIN
  IF to_regprocedure('public.pricing_costs_admin_caller()') IS NOT NULL THEN
    EXECUTE $f$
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
  RETURN v_org;
END
$$;
$f$;
    REVOKE ALL ON FUNCTION public.pricing_costs_admin_caller() FROM PUBLIC, anon, authenticated;
  END IF;
  IF to_regprocedure('public.pricing_rates_caller()') IS NOT NULL THEN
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
  RETURN v_org;
END
$$;
$f$;
    REVOKE ALL ON FUNCTION public.pricing_rates_caller() FROM PUBLIC, anon, authenticated;
  END IF;
END
$p179_rb$;
COMMIT;
