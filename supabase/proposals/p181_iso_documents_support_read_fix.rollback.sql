-- Rollback of p181 (supabase/proposals/p181_iso_documents_support_read_fix.sql): restores p175's EXACT select policy
-- "iso_document_versions admin select" (no support exclusion). Only the policy changes; no table, column, grant, trigger or function.
-- Guard: refuses, changing nothing, unless the installed policy is p181's or already p175's. Safe to run twice (second run recreates p175's text)
-- and safe when p175 is absent (table missing: nothing to do). Production only with a separate yes.
BEGIN;
DO $rollback$
DECLARE
  v_qual TEXT;
BEGIN
  IF to_regclass('public.iso_document_versions') IS NULL THEN
    RAISE NOTICE 'p181 rollback: public.iso_document_versions does not exist; nothing to do';
    RETURN;
  END IF;
  LOCK TABLE public.iso_document_versions IN ACCESS EXCLUSIVE MODE;
  IF (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'iso_document_versions') <> 1 THEN
    RAISE EXCEPTION 'p181 rollback: expected exactly one policy on public.iso_document_versions; nothing was changed';
  END IF;
  SELECT lower(regexp_replace(replace(qual, 'public.', ''), '\s', '', 'g')) INTO v_qual
    FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'iso_document_versions' AND policyname = 'iso_document_versions admin select'
     AND cmd = 'SELECT' AND roles = ARRAY['authenticated']::NAME[] AND permissive = 'PERMISSIVE';
  IF v_qual IS NULL
     OR (v_qual IS DISTINCT FROM '((organization_id=(selectcurrent_user_organization_id()ascurrent_user_organization_id))and(selecthas_org_role(array[''admin''::text])ashas_org_role))'
         AND v_qual IS DISTINCT FROM '((organization_id=(selectcurrent_user_organization_id()ascurrent_user_organization_id))and(selecthas_org_role(array[''admin''::text])ashas_org_role)and(selectcasewhen(auth.uid()isnull)thenfalseelse(notcoalesce(((my_session()->>''support''::text))::boolean,false))endas"case"))') THEN
    RAISE EXCEPTION 'p181 rollback: the installed policy is neither p181''s nor p175''s; nothing was changed';
  END IF;
  DROP POLICY "iso_document_versions admin select" ON public.iso_document_versions;
  CREATE POLICY "iso_document_versions admin select" ON public.iso_document_versions FOR SELECT TO authenticated
    USING (organization_id = (SELECT public.current_user_organization_id()) AND (SELECT public.has_org_role(ARRAY['admin'])));
END
$rollback$;
COMMIT;
