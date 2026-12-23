-- READ ONLY: ONE SELECT, no writes, no settings changed, nothing locked. Run it once on production; it answers by itself.
-- Question: are the two mail send functions the ORIGINAL ones (migration 031 + the 033 second-step check) or the p188 ones?
-- Method: EXACT body hashes, not text patterns. md5 of the body with any CR characters removed (line-ending neutral: production's bodies were found
-- to be the original bodies stored with CRLF line endings) is compared with the hashes of the two known bodies, rebuilt on a throwaway
-- database from the repo files (031 + 033's own rewrite, and that plus p188_office_mail_reply.sql):
--   original: reserve_mail_send 6c4aea980f6d2be5e0bdf82814728da6   complete_mail_send ac5327cfb347900a446c3a0a9ed44441
--   p188:     reserve_mail_send 0617d663987c521a4ed53f946c8d96dd   complete_mail_send 23971db8ac4f648150cebf3849e90f28
-- Also read per function and used in the verdict: SECURITY DEFINER, the pinned search_path (exactly pg_catalog, public), and who may EXECUTE
-- (authenticated yes; anon no; PUBLIC no). A body whose hash is neither known one reads 'unknown body'.
-- A missing 033 second-step check (assert_privileged_aal not in the body) is reported as a BLOCKER, ahead of everything else.
-- verdict values: BLOCKER: ... | p188 installed | p188 absent | STOP: inspect (...)
WITH f AS (
  SELECT p.proname,
         md5(replace(p.prosrc, E'\r', ''))               AS body_md5,
         md5(p.prosrc)                                   AS raw_md5,
         position(E'\r' IN p.prosrc) > 0                 AS has_cr,
         p.prosecdef                                     AS security_definer,
         p.proconfig                                     AS config,
         (p.proconfig = ARRAY['search_path=pg_catalog, public']::text[]) AS search_path_ok,
         has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_exec,
         has_function_privilege('anon',          p.oid, 'EXECUTE') AS anon_exec,
         has_function_privilege('public',        p.oid, 'EXECUTE') AS public_exec,
         position('assert_privileged_aal' IN p.prosrc) > 0 AS has_033_check
  FROM pg_proc p
  WHERE p.pronamespace = 'public'::regnamespace
    AND ((p.proname = 'reserve_mail_send'  AND pg_get_function_identity_arguments(p.oid) = 'p_kind text, p_key text, p_recipients text[], p_subject text, p_body text, p_rfq uuid')
      OR (p.proname = 'complete_mail_send' AND pg_get_function_identity_arguments(p.oid) = 'p_id uuid, p_outcome text'))
), s AS (
  SELECT f.*,
         CASE WHEN (proname = 'reserve_mail_send'  AND body_md5 = '6c4aea980f6d2be5e0bdf82814728da6')
                OR (proname = 'complete_mail_send' AND body_md5 = 'ac5327cfb347900a446c3a0a9ed44441') THEN 'original'
              WHEN (proname = 'reserve_mail_send'  AND body_md5 = '0617d663987c521a4ed53f946c8d96dd')
                OR (proname = 'complete_mail_send' AND body_md5 = '23971db8ac4f648150cebf3849e90f28') THEN 'p188'
              ELSE 'unknown body' END AS body_is,
         (security_definer AND coalesce(search_path_ok, false) AND auth_exec AND NOT anon_exec AND NOT public_exec) AS hardening_ok
  FROM f
)
SELECT 'p188' AS proposal,
       CASE WHEN (SELECT count(*) FROM s) <> 2 THEN 'STOP: inspect (a function or its exact signature is missing)'
            WHEN EXISTS (SELECT 1 FROM s WHERE NOT has_033_check)
              THEN 'BLOCKER: 033 second-step check MISSING in ' || (SELECT string_agg(proname, ', ' ORDER BY proname) FROM s WHERE NOT has_033_check) || ' (apply 033 first; p188 would refuse)'
            WHEN EXISTS (SELECT 1 FROM s WHERE NOT hardening_ok) THEN 'STOP: inspect (SECURITY DEFINER, search_path or EXECUTE grants differ from the expected hardening)'
            WHEN (SELECT bool_and(body_is = 'p188') FROM s) THEN 'p188 installed'
            WHEN (SELECT bool_and(body_is = 'original') FROM s) THEN 'p188 absent'
            ELSE 'STOP: inspect (body hash is not a known original or p188 body, or one of each)' END AS verdict,
       (SELECT string_agg(proname || ': body ' || body_is || ' md5(no CR) ' || body_md5 || ', raw md5 ' || raw_md5 || ', CR ' || has_cr::text || ', secdef ' || security_definer::text
                          || ', search_path ' || coalesce(config::text, 'none') || ', exec auth/anon/public ' || auth_exec::text || '/' || anon_exec::text || '/' || public_exec::text
                          || ', 033 check ' || has_033_check::text, E'\n' ORDER BY proname) FROM s) AS detail;
