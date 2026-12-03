-- p181 (proposed, one change to ONE policy): close the support-session READ gap in p175's select policy on public.iso_document_versions.
-- PROPOSAL ONLY. Not applied to production. Rehearsed on the scratch database only: supabase/proposals/p181_iso_documents_support_read_fix.rehearsal.md.
-- Rollback: supabase/proposals/p181_iso_documents_support_read_fix.rollback.sql (restores p175's exact policy).
--
-- WHY: p175 (applied on production; that file is never edited) made the select policy "iso_document_versions admin select":
-- own session company AND has_org_role(['admin']). It does not exclude a platform-owner support session, and a support session is given
-- role admin (migration 036), so a support session could READ every saved ISO document body of the company it is supporting, while the
-- write path (iso_document_caller) already refuses support sessions. This gives the policy the same condition p178 gave p172's, copied exactly.
-- INPUTS: the database. OUTPUTS: the policy of the same name, same table, same command (SELECT), same role (authenticated), with ONE extra
--   condition: AND NOT a support session (my_session() ->> 'support', null-safe, false for no user).
-- GUARD: refuses, changing nothing, unless the table exists and the installed policy is exactly p175's definition (command, roles, permissive,
--   expression compared with whitespace and the public. prefix ignored). Safe to run twice: if p181's policy is already installed it is recreated identically.
-- MUST NOT CHANGE: any table, column, grant, trigger or function (the p175 functions and the append-only trigger are not touched).
BEGIN;
LOCK TABLE public.iso_document_versions IN ACCESS EXCLUSIVE MODE;

DO $p181_guard$
DECLARE
  v_cmd   TEXT;
  v_roles NAME[];
  v_perm  TEXT;
  v_qual  TEXT;
  v_n     INTEGER;
BEGIN
  SELECT count(*) INTO v_n FROM pg_policies WHERE schemaname = 'public' AND tablename = 'iso_document_versions';
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'p181: expected exactly one policy on public.iso_document_versions, found %; nothing was changed', v_n;
  END IF;
  SELECT cmd, roles, permissive, lower(regexp_replace(replace(qual, 'public.', ''), '\s', '', 'g'))
    INTO v_cmd, v_roles, v_perm, v_qual
    FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'iso_document_versions' AND policyname = 'iso_document_versions admin select';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'p181: policy "iso_document_versions admin select" not found; nothing was changed';
  END IF;
  IF v_cmd IS DISTINCT FROM 'SELECT' OR v_roles IS DISTINCT FROM ARRAY['authenticated']::NAME[] OR v_perm IS DISTINCT FROM 'PERMISSIVE' THEN
    RAISE EXCEPTION 'p181: the policy is not p175''s (command, roles or permissive differ); nothing was changed';
  END IF;
  -- p175's expression, as stored (whitespace and the public. prefix removed, lower case).
  IF v_qual IS DISTINCT FROM '((organization_id=(selectcurrent_user_organization_id()ascurrent_user_organization_id))and(selecthas_org_role(array[''admin''::text])ashas_org_role))'
     -- or p181's own (a second run)
     AND v_qual IS DISTINCT FROM '((organization_id=(selectcurrent_user_organization_id()ascurrent_user_organization_id))and(selecthas_org_role(array[''admin''::text])ashas_org_role)and(selectcasewhen(auth.uid()isnull)thenfalseelse(notcoalesce(((my_session()->>''support''::text))::boolean,false))endas"case"))' THEN
    RAISE EXCEPTION 'p181: the installed policy is not exactly p175''s definition; nothing was changed';
  END IF;
END
$p181_guard$;

DROP POLICY "iso_document_versions admin select" ON public.iso_document_versions;
CREATE POLICY "iso_document_versions admin select" ON public.iso_document_versions FOR SELECT TO authenticated
  USING (organization_id = (SELECT public.current_user_organization_id()) AND (SELECT public.has_org_role(ARRAY['admin']))
         AND (SELECT CASE WHEN auth.uid() IS NULL THEN FALSE ELSE NOT coalesce((public.my_session() ->> 'support')::BOOLEAN, FALSE) END));

-- Self-check: still exactly one policy of that name, SELECT only, authenticated only, and it now carries the support exclusion.
DO $p181_check$
BEGIN
  IF (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'iso_document_versions') <> 1
     OR NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'iso_document_versions'
                     AND policyname = 'iso_document_versions admin select' AND cmd = 'SELECT' AND roles = ARRAY['authenticated']::NAME[]
                     AND permissive = 'PERMISSIVE' AND qual LIKE '%support%' AND qual LIKE '%has_org_role%') THEN
    RAISE EXCEPTION 'p181 self-check failed; the transaction is rolled back';
  END IF;
END
$p181_check$;
COMMIT;
