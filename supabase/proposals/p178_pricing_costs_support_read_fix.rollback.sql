-- Rollback of p178 (supabase/proposals/p178_pricing_costs_support_read_fix.sql): restores p172's EXACT select policy
-- "company_pricing_costs viewer select" (no support exclusion). Only the policy changes; no table, column, grant, trigger or function.
-- Guard: refuses, changing nothing, unless the installed policy is p178's or already p172's. Safe to run twice (second run recreates p172's text)
-- and safe when p172 is absent (table missing: nothing to do). Production only with a separate yes.
BEGIN;
DO $rollback$
DECLARE
  v_qual TEXT;
BEGIN
  IF to_regclass('public.company_pricing_costs') IS NULL THEN
    RAISE NOTICE 'p178 rollback: public.company_pricing_costs does not exist; nothing to do';
    RETURN;
  END IF;
  LOCK TABLE public.company_pricing_costs IN ACCESS EXCLUSIVE MODE;
  IF (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'company_pricing_costs') <> 1 THEN
    RAISE EXCEPTION 'p178 rollback: expected exactly one policy on public.company_pricing_costs; nothing was changed';
  END IF;
  SELECT lower(regexp_replace(replace(qual, 'public.', ''), '\s', '', 'g')) INTO v_qual
    FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'company_pricing_costs' AND policyname = 'company_pricing_costs viewer select'
     AND cmd = 'SELECT' AND roles = ARRAY['authenticated']::NAME[] AND permissive = 'PERMISSIVE';
  IF v_qual IS NULL
     OR (v_qual IS DISTINCT FROM '((organization_id=(selectcurrent_user_organization_id()ascurrent_user_organization_id))and(profit_viewer_id=(selectauth.uid()asuid))and(selecthas_org_role(array[''admin''::text])ashas_org_role))'
         AND v_qual IS DISTINCT FROM '((organization_id=(selectcurrent_user_organization_id()ascurrent_user_organization_id))and(profit_viewer_id=(selectauth.uid()asuid))and(selecthas_org_role(array[''admin''::text])ashas_org_role)and(selectcasewhen(auth.uid()isnull)thenfalseelse(notcoalesce(((my_session()->>''support''::text))::boolean,false))endas"case"))') THEN
    RAISE EXCEPTION 'p178 rollback: the installed policy is neither p178''s nor p172''s; nothing was changed';
  END IF;
  DROP POLICY "company_pricing_costs viewer select" ON public.company_pricing_costs;
  CREATE POLICY "company_pricing_costs viewer select" ON public.company_pricing_costs FOR SELECT TO authenticated
    USING (organization_id = (SELECT public.current_user_organization_id())
           AND profit_viewer_id = (SELECT auth.uid())
           AND (SELECT public.has_org_role(ARRAY['admin'])));
END
$rollback$;
COMMIT;
