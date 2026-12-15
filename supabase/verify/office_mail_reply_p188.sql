-- NEW, UNREVIEWED verify queries, written 15 Dec 2026, untested on a database; to be proven by the scratch rehearsal of p188.
-- Verifies p188 (supabase/proposals/p188_office_mail_reply.sql; rollback p188_office_mail_reply.rollback.sql; notes p188_office_mail_reply.rehearsal.md)
-- after it is applied. Read only: every row should be TRUE (14).
-- Inputs: none. Outputs: one row per check (check_name, ok). Must not change anything: this file only reads the catalogues (no writes, no calls
-- to reserve_mail_send, complete_mail_send or any other function; no temp tables). p188 adds no table, column, index, policy or trigger, only two
-- replaced function bodies (its 5 s lock_timeout is a SET LOCAL and leaves nothing to check). Body checks are plain text-position tests on
-- pg_get_functiondef (the same kind the proposal's own self-check makes), not md5 fingerprints. Not asserted because the proposal does not
-- state it: the function owner, service_role execute rights (the proposal says only "same ... grants" and revokes PUBLIC and anon), the exact
-- text of either body, and that a 'send' kind is refused for office (that is behaviour, proven by the rehearsal's tests, not by the catalogue).
SELECT 'reserve_mail_send(text,text,text[],text,text,uuid) exists, and is the only function of that name in public' AS check_name,
       to_regprocedure('public.reserve_mail_send(text,text,text[],text,text,uuid)') IS NOT NULL
       AND (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'reserve_mail_send') = 1 AS ok
UNION ALL SELECT 'complete_mail_send(uuid,text) exists, and is the only function of that name in public',
       to_regprocedure('public.complete_mail_send(uuid,text)') IS NOT NULL
       AND (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'complete_mail_send') = 1
UNION ALL SELECT 'reserve_mail_send: returns jsonb, plpgsql, VOLATILE, SECURITY DEFINER, search_path = pg_catalog, public',
       coalesce((SELECT p.prorettype = 'jsonb'::regtype AND NOT p.proretset AND p.prolang = (SELECT oid FROM pg_language WHERE lanname = 'plpgsql') AND p.provolatile = 'v' AND p.prosecdef
                        AND p.proconfig = ARRAY['search_path=pg_catalog, public']
                 FROM pg_proc p WHERE p.oid = to_regprocedure('public.reserve_mail_send(text,text,text[],text,text,uuid)')), false)
UNION ALL SELECT 'complete_mail_send: returns void, plpgsql, VOLATILE, SECURITY DEFINER, search_path = pg_catalog, public',
       coalesce((SELECT p.prorettype = 'void'::regtype AND NOT p.proretset AND p.prolang = (SELECT oid FROM pg_language WHERE lanname = 'plpgsql') AND p.provolatile = 'v' AND p.prosecdef
                        AND p.proconfig = ARRAY['search_path=pg_catalog, public']
                 FROM pg_proc p WHERE p.oid = to_regprocedure('public.complete_mail_send(uuid,text)')), false)
UNION ALL SELECT 'argument names are p_kind, p_key, p_recipients, p_subject, p_body, p_rfq and p_id, p_outcome',
       coalesce((SELECT p.proargnames = ARRAY['p_kind', 'p_key', 'p_recipients', 'p_subject', 'p_body', 'p_rfq'] FROM pg_proc p WHERE p.oid = to_regprocedure('public.reserve_mail_send(text,text,text[],text,text,uuid)')), false)
       AND coalesce((SELECT p.proargnames = ARRAY['p_id', 'p_outcome'] FROM pg_proc p WHERE p.oid = to_regprocedure('public.complete_mail_send(uuid,text)')), false)
UNION ALL SELECT 'reserve_mail_send grants: authenticated may run it; anon and PUBLIC may not',
       coalesce(has_function_privilege('authenticated', to_regprocedure('public.reserve_mail_send(text,text,text[],text,text,uuid)'), 'EXECUTE')
         AND NOT has_function_privilege('anon', to_regprocedure('public.reserve_mail_send(text,text,text[],text,text,uuid)'), 'EXECUTE')
         AND NOT has_function_privilege('public', to_regprocedure('public.reserve_mail_send(text,text,text[],text,text,uuid)'), 'EXECUTE'), false)
UNION ALL SELECT 'complete_mail_send grants: authenticated may run it; anon and PUBLIC may not',
       coalesce(has_function_privilege('authenticated', to_regprocedure('public.complete_mail_send(uuid,text)'), 'EXECUTE')
         AND NOT has_function_privilege('anon', to_regprocedure('public.complete_mail_send(uuid,text)'), 'EXECUTE')
         AND NOT has_function_privilege('public', to_regprocedure('public.complete_mail_send(uuid,text)'), 'EXECUTE'), false)
UNION ALL SELECT 'both bodies keep 033''s second-step check first (PERFORM public.assert_privileged_aal()) and name the office role and the support session',
       coalesce((SELECT bool_and(position('PERFORM public.assert_privileged_aal()' IN d) > 0 AND position('''office''' IN d) > 0 AND position('''support''' IN d) > 0 AND position('SECURITY DEFINER' IN d) > 0)
                 FROM (SELECT pg_get_functiondef(to_regprocedure(f)) AS d FROM unnest(ARRAY['public.reserve_mail_send(text,text,text[],text,text,uuid)', 'public.complete_mail_send(uuid,text)']) AS f) s), false)
UNION ALL SELECT 'reserve_mail_send: office is allowed only for reply and forward, only when not a support session, and only while inbox_flow_on(v_org)',
       coalesce((SELECT position('p_kind IN (''reply'', ''forward'')' IN d) > 0 AND position('public.has_org_role(ARRAY[''office''])' IN d) > 0
                        AND position('NOT coalesce((public.my_session() ->> ''support'')::BOOLEAN, FALSE)' IN d) > 0 AND position('public.inbox_flow_on(v_org)' IN d) > 0
                        AND position('public.has_org_role(ARRAY[''admin''])' IN d) > 0
                 FROM (SELECT pg_get_functiondef(to_regprocedure('public.reserve_mail_send(text,text,text[],text,text,uuid)')) AS d) s), false)
UNION ALL SELECT 'complete_mail_send: office is allowed for reply and forward (from the reserved row''s kind) and does NOT read the company switch',
       coalesce((SELECT position('v_row.kind IN (''reply'', ''forward'')' IN d) > 0 AND position('public.has_org_role(ARRAY[''office''])' IN d) > 0
                        AND position('NOT coalesce((public.my_session() ->> ''support'')::BOOLEAN, FALSE)' IN d) > 0 AND position('public.has_org_role(ARRAY[''admin''])' IN d) > 0
                        AND position('inbox_flow_on' IN d) = 0
                 FROM (SELECT pg_get_functiondef(to_regprocedure('public.complete_mail_send(uuid,text)')) AS d) s), false)
UNION ALL SELECT 'complete_mail_send still settles only the reserver''s own row while sending (user_id = auth.uid(), status = ''sending'')',
       coalesce((SELECT position('user_id = auth.uid()' IN d) > 0 AND position('status = ''sending''' IN d) > 0 AND position('FOR UPDATE' IN d) > 0
                 FROM (SELECT pg_get_functiondef(to_regprocedure('public.complete_mail_send(uuid,text)')) AS d) s), false)
UNION ALL SELECT 'resolve_mail_send(uuid,text) is untouched and stays admin only (its body never names the office role)',
       coalesce(position('''office''' IN pg_get_functiondef(to_regprocedure('public.resolve_mail_send(uuid,text)'))) = 0, false)
UNION ALL SELECT 'p188 on its own turned nothing on: the switch gate (inbox_flow_on) is in reserve_mail_send only, so the office path is closed unless a company has switched it on',
       coalesce(position('public.inbox_flow_on(v_org)' IN pg_get_functiondef(to_regprocedure('public.reserve_mail_send(text,text,text[],text,text,uuid)'))) > 0
                AND position('inbox_flow_on' IN pg_get_functiondef(to_regprocedure('public.complete_mail_send(uuid,text)'))) = 0, false)
UNION ALL SELECT 'the things p188 needs exist: inbox_flow_on(uuid), assert_privileged_aal(), my_session(), security_audit.mail_send_ledger',
       to_regprocedure('public.inbox_flow_on(uuid)') IS NOT NULL AND to_regprocedure('public.assert_privileged_aal()') IS NOT NULL
       AND to_regprocedure('public.my_session()') IS NOT NULL AND to_regclass('security_audit.mail_send_ledger') IS NOT NULL;
