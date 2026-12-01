-- p178 (proposed, one change to ONE policy): close the support-session READ gap in p172's select policy on public.company_pricing_costs.
-- PROPOSAL ONLY. Not applied to production. Rehearsed on the scratch database only (1 Dec, 54 of 54 checks passed): supabase/proposals/p178_pricing_costs_support_read_fix.rehearsal.md.
-- Rollback: supabase/proposals/p178_pricing_costs_support_read_fix.rollback.sql (restores p172's exact policy).
--
-- WHY: p172 (applied on production 1 Dec; that file is never edited) made the select policy "company_pricing_costs viewer select":
-- own session company AND profit_viewer_id = auth.uid() AND has_org_role(['admin']). It does not exclude a platform-owner support session.
-- In a state forced by the table owner (a support session whose auth.uid() equals the designated viewer; the app functions can never
-- designate a support member) such a session could still READ the figures. Defence in depth, not a known live leak. p176's policies already
-- add the exclusion; this gives p172's policy the same condition, copied exactly from p176.
-- INPUTS: the database. OUTPUTS: the policy of the same name, same table, same command (SELECT), same role (authenticated), with ONE extra
--   condition: AND NOT a support session (my_session() ->> 'support', null-safe, false for no user).
-- GUARD: refuses, changing nothing, unless the table exists and the installed policy is exactly p172's definition (command, roles, permissive,
--   expression compared with whitespace and the public. prefix ignored). Safe to run twice: if p178's policy is already installed it is recreated identically.
-- MUST NOT CHANGE: any table, column, grant, trigger or function; p176's objects (p176 may or may not be applied: this file does not reference them).
BEGIN;
LOCK TABLE public.company_pricing_costs IN ACCESS EXCLUSIVE MODE;

DO $p178_guard$
DECLARE
  v_cmd   TEXT;
  v_roles NAME[];
  v_perm  TEXT;
  v_qual  TEXT;
  v_n     INTEGER;
BEGIN
  SELECT count(*) INTO v_n FROM pg_policies WHERE schemaname = 'public' AND tablename = 'company_pricing_costs';
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'p178: expected exactly one policy on public.company_pricing_costs, found %; nothing was changed', v_n;
  END IF;
  SELECT cmd, roles, permissive, lower(regexp_replace(replace(qual, 'public.', ''), '\s', '', 'g'))
    INTO v_cmd, v_roles, v_perm, v_qual
    FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'company_pricing_costs' AND policyname = 'company_pricing_costs viewer select';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'p178: policy "company_pricing_costs viewer select" not found; nothing was changed';
  END IF;
  IF v_cmd IS DISTINCT FROM 'SELECT' OR v_roles IS DISTINCT FROM ARRAY['authenticated']::NAME[] OR v_perm IS DISTINCT FROM 'PERMISSIVE' THEN
    RAISE EXCEPTION 'p178: the policy is not p172''s (command, roles or permissive differ); nothing was changed';
  END IF;
  -- p172's expression, as stored (whitespace and the public. prefix removed, lower case).
  IF v_qual IS DISTINCT FROM '((organization_id=(selectcurrent_user_organization_id()ascurrent_user_organization_id))and(profit_viewer_id=(selectauth.uid()asuid))and(selecthas_org_role(array[''admin''::text])ashas_org_role))'
     -- or p178's own (a second run)
     AND v_qual IS DISTINCT FROM '((organization_id=(selectcurrent_user_organization_id()ascurrent_user_organization_id))and(profit_viewer_id=(selectauth.uid()asuid))and(selecthas_org_role(array[''admin''::text])ashas_org_role)and(selectcasewhen(auth.uid()isnull)thenfalseelse(notcoalesce(((my_session()->>''support''::text))::boolean,false))endas"case"))' THEN
    RAISE EXCEPTION 'p178: the installed policy is not exactly p172''s definition; nothing was changed';
  END IF;
END
$p178_guard$;

DROP POLICY "company_pricing_costs viewer select" ON public.company_pricing_costs;
CREATE POLICY "company_pricing_costs viewer select" ON public.company_pricing_costs FOR SELECT TO authenticated
  USING (organization_id = (SELECT public.current_user_organization_id())
         AND profit_viewer_id = (SELECT auth.uid())
         AND (SELECT public.has_org_role(ARRAY['admin']))
         AND (SELECT CASE WHEN auth.uid() IS NULL THEN FALSE ELSE NOT coalesce((public.my_session() ->> 'support')::BOOLEAN, FALSE) END));

-- Self-check: still exactly one policy of that name, SELECT only, authenticated only, and it now carries the support exclusion.
DO $p178_check$
BEGIN
  IF (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'company_pricing_costs') <> 1
     OR NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'company_pricing_costs'
                     AND policyname = 'company_pricing_costs viewer select' AND cmd = 'SELECT' AND roles = ARRAY['authenticated']::NAME[]
                     AND permissive = 'PERMISSIVE' AND qual LIKE '%support%' AND qual LIKE '%profit_viewer_id%') THEN
    RAISE EXCEPTION 'p178 self-check failed; the transaction is rolled back';
  END IF;
END
$p178_check$;
COMMIT;
