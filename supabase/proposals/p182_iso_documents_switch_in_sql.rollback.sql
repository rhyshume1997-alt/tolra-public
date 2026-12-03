-- Rollback of p182 (supabase/proposals/p182_iso_documents_switch_in_sql.sql): restores the EXACT p175 iso_document_caller() body (no switch check).
-- Function only; no table, policy, trigger or grant changes.
-- Guard: refuses, changing nothing, unless the installed body is p182's or already p175's. Safe to run twice. Production only with a separate yes.
BEGIN;
DO $p182_rb_guard$
DECLARE
  o175 CONSTANT TEXT := $o1$DECLARE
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
  n182 CONSTANT TEXT := $n1$DECLARE
  v_org     UUID := public.current_user_organization_id();
  v_session JSONB;
BEGIN
  PERFORM public.assert_privileged_aal();
  SELECT public.my_session() INTO v_session;
  IF auth.uid() IS NULL OR v_org IS NULL OR NOT public.has_org_role(ARRAY['admin'])
     OR coalesce((v_session ->> 'support')::BOOLEAN, FALSE) OR coalesce((v_session ->> 'read_only')::BOOLEAN, FALSE) THEN
    RAISE EXCEPTION 'Not permitted' USING ERRCODE = '42501';
  END IF;
  IF NOT coalesce((SELECT 'iso-templates:on' = ANY (s.hidden_nav) FROM public.organization_settings s WHERE s.organization_id = v_org), FALSE) THEN
    RAISE EXCEPTION 'ISO documents are switched off for this company' USING ERRCODE = '42501', HINT = 'switch_off';
  END IF;
  RETURN v_org;
END
$n1$;
  v_src TEXT;
BEGIN
  IF to_regprocedure('public.iso_document_caller()') IS NULL THEN
    RAISE NOTICE 'p182 rollback: iso_document_caller() does not exist; nothing to do';
  ELSE
    SELECT regexp_replace(prosrc, '\s', '', 'g') INTO v_src FROM pg_proc WHERE oid = to_regprocedure('public.iso_document_caller()');
    IF v_src NOT IN (regexp_replace(o175, '\s', '', 'g'), regexp_replace(n182, '\s', '', 'g')) THEN
      RAISE EXCEPTION 'p182 rollback: iso_document_caller() is neither p182''s nor p175''s; nothing was changed';
    END IF;
  END IF;
END
$p182_rb_guard$;

DO $p182_rb$
BEGIN
  IF to_regprocedure('public.iso_document_caller()') IS NOT NULL THEN
    EXECUTE $f$
CREATE OR REPLACE FUNCTION public.iso_document_caller()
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
    REVOKE ALL ON FUNCTION public.iso_document_caller() FROM PUBLIC, anon, authenticated;
  END IF;
END
$p182_rb$;
COMMIT;
