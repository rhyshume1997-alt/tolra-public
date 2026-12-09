-- READ ONLY (one SELECT, no writes, no settings changed). Which body do the two mail send functions have? Replaces the two p188 rows of
-- release_candidate_proposals_installed.sql, whose second row ("function complete_mail_send exists") is true after migration 031 alone and so
-- could never read "absent" (a database without p188 read PARTIAL).
-- Result per function: 'admin-only (031 + 033 second-step check)' = the original body, p188 NOT installed; 'admin-only, 033 second-step check MISSING'
-- = 033 not applied to it (p188 would refuse); 'p188 body' = office reply/forward clause present; 'other: stop and inspect'.
-- verdict: p188 installed | p188 absent | PARTIAL: stop and inspect.
WITH f AS (
  SELECT p.proname,
         pg_get_function_identity_arguments(p.oid) AS args,
         p.prosecdef AS security_definer,
         p.prosrc ILIKE '%assert_privileged_aal%'  AS has_033_check,
         p.prosrc ILIKE '%''office''%'             AS has_office,
         p.prosrc ILIKE '%inbox_flow_on%'          AS has_inbox_flag,
         p.prosrc ILIKE '%has_org_role(ARRAY[''admin''])%' AS has_admin_gate
  FROM pg_proc p
  WHERE p.pronamespace = 'public'::regnamespace
    AND ((p.proname = 'reserve_mail_send'  AND pg_get_function_identity_arguments(p.oid) = 'p_kind text, p_key text, p_recipients text[], p_subject text, p_body text, p_rfq uuid')
      OR (p.proname = 'complete_mail_send' AND pg_get_function_identity_arguments(p.oid) = 'p_id uuid, p_outcome text'))
), s AS (
  SELECT proname, args, security_definer,
         CASE WHEN has_office AND has_admin_gate AND has_033_check AND (proname = 'complete_mail_send' OR has_inbox_flag) THEN 'p188 body'
              WHEN NOT has_office AND has_admin_gate AND has_033_check AND NOT has_inbox_flag THEN 'admin-only (031 + 033 second-step check)'
              WHEN NOT has_office AND has_admin_gate AND NOT has_033_check THEN 'admin-only, 033 second-step check MISSING'
              ELSE 'other: stop and inspect' END AS body
  FROM f
)
SELECT 'p188' AS proposal,
       CASE WHEN (SELECT count(*) FROM s) <> 2 THEN 'PARTIAL: stop and inspect (a function or its signature is missing)'
            WHEN (SELECT bool_and(body = 'p188 body') FROM s) THEN 'p188 installed'
            WHEN (SELECT bool_and(body LIKE 'admin-only%') FROM s) THEN 'p188 absent'
            ELSE 'PARTIAL: stop and inspect' END AS verdict,
       (SELECT string_agg(proname || ': ' || body, '; ' ORDER BY proname) FROM s) AS detail;
