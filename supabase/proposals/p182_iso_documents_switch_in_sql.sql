-- p182 (proposed): enforce the company ISO switch ('iso-templates:on') in the DATABASE, not only in the app.
-- PROPOSAL ONLY. Not applied to production. Rehearsed on the scratch database only: supabase/proposals/p182_iso_documents_switch_in_sql.rehearsal.md.
-- Rollback: supabase/proposals/p182_iso_documents_switch_in_sql.rollback.sql (restores the exact p175 function body).
--
-- WHY: the ISO switch lives in organization_settings.hidden_nav as the positive marker 'iso-templates:on' (lib/iso/iso-switch.ts). p175's
-- iso_document_caller() did not check it, so an admin of a company with the switch OFF could call save_iso_document / approve_iso_document directly
-- (a fresh second company's admin saved a document with the marker unset). Same pattern as p179 (Costing) and 'issues:on' in p165.
-- INPUTS: the database. OUTPUTS: the one internal function public.iso_document_caller() replaced (CREATE OR REPLACE): same name, arguments, return type
--   (UUID), SECURITY DEFINER, search_path = pg_catalog, public, same revoke (no grant to any browser role). The body is p175's plus, AFTER all the
--   existing permission checks (so a non-admin learns nothing about the switch), one more refusal: ERRCODE 42501, HINT 'switch_off', unless the caller's
--   session company has 'iso-templates:on' in organization_settings.hidden_nav (no settings row or a null list = off). Both save_iso_document and
--   approve_iso_document call it, so one change covers both.
-- GUARD: refuses, changing nothing, unless iso_document_caller() exists with p175's exact body (or p182's, on a second run). Safe to run twice.
-- MUST NOT CHANGE: any table, column, policy, trigger, grant, or any other function; the marker text; the app. The read policy is deliberately untouched
--   (p181 handles support reads; see the rehearsal document).
BEGIN;

DO $p182_guard$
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
  IF to_regclass('public.organization_settings') IS NULL THEN
    RAISE EXCEPTION 'p182: public.organization_settings not found; nothing was changed';
  END IF;
  SELECT regexp_replace(p.prosrc, '\s', '', 'g') INTO v_src
    FROM pg_proc p WHERE p.oid = to_regprocedure('public.iso_document_caller()')
     AND p.prosecdef AND p.prorettype = 'uuid'::regtype AND p.proconfig = ARRAY['search_path=pg_catalog, public'];
  IF v_src IS NULL THEN
    RAISE EXCEPTION 'p182: public.iso_document_caller() (p175) not found or not SECURITY DEFINER with the expected search_path; nothing was changed';
  END IF;
  IF v_src NOT IN (regexp_replace(o175, '\s', '', 'g'), regexp_replace(n182, '\s', '', 'g')) THEN
    RAISE EXCEPTION 'p182: iso_document_caller() is not exactly p175''s body; nothing was changed';
  END IF;
END
$p182_guard$;

-- ---- 1. p175's caller guard + the switch -------------------------------------------------------------------------------------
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
  IF NOT coalesce((SELECT 'iso-templates:on' = ANY (s.hidden_nav) FROM public.organization_settings s WHERE s.organization_id = v_org), FALSE) THEN
    RAISE EXCEPTION 'ISO documents are switched off for this company' USING ERRCODE = '42501', HINT = 'switch_off';
  END IF;
  RETURN v_org;
END
$$;
REVOKE ALL ON FUNCTION public.iso_document_caller() FROM PUBLIC, anon, authenticated;

-- ---- Self-check ------------------------------------------------------------------------------------------------------------
DO $p182_check$
DECLARE
  r RECORD;
BEGIN
  SELECT p.prosrc, p.prosecdef, p.proconfig, p.prorettype INTO r FROM pg_proc p WHERE p.oid = to_regprocedure('public.iso_document_caller()');
  IF r.prosecdef IS NOT TRUE OR r.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog, public'] OR r.prorettype <> 'uuid'::regtype
     OR r.prosrc NOT LIKE '%''iso-templates:on''%' OR r.prosrc NOT LIKE '%switch_off%'
     OR has_function_privilege('anon', 'public.iso_document_caller()'::regprocedure, 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.iso_document_caller()'::regprocedure, 'EXECUTE') THEN
    RAISE EXCEPTION 'p182 self-check failed; the transaction is rolled back';
  END IF;
END
$p182_check$;
COMMIT;
