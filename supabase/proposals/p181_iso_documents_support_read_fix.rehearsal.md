# p181 rehearsal record

Status: scratch-database rehearsal DONE (3 Dec 2026, 2 `execute_sql` calls that ran, project zjibfowsuvudlizafgbs only, never production). Not applied anywhere hosted.
(A first attempt of call 1 failed at parse time on a helper function and changed nothing; the corrected call is the one recorded here.)

## Scratch rehearsal (37 of 37 checks PASS, 0 FAIL)
Pre-state: p175 was NOT on scratch (120 tables in public), so call 1 applied the committed p175 file first. Synthetic data: companies `ZZ P181 A`
(00000000-0000-4000-8000-000000000a01) and `ZZ P181 B` (...0a02); admin A, office A, admin B and a platform owner (all `zz-p181-*@example.invalid`), the owner with a
support membership (role admin) of A, an auth session, a `session_company` row on the matching support grant, aal2. One saved document row per company.
The real helpers (`my_session`, `has_org_role`, `current_user_organization_id`) were used. Sessions were `SET LOCAL ROLE` plus `request.jwt.claims`.
The script embedded the committed files with comment lines and BEGIN/COMMIT removed.

Rows visible, shown as all-rows/company-A-rows (company A holds 1 row, B holds 1):

| Persona | Before p181 | After p181 | After rollback | After re-apply |
|---|---|---|---|---|
| admin of A (own versions) | 1/1 | 1/1 | 1/1 | 1/1 |
| office of A | 0/0 | 0/0 | 0/0 | 0/0 |
| admin of B (sees only B's own row, none of A's) | 1/0 | 1/0 | 1/0 | 1/0 |
| platform owner SUPPORT session on A | **1/1 (the gap)** | **0/0** | 1/1 | **0/0** |
| anon | refused 42501 | refused 42501 | refused 42501 | refused 42501 |

Also proven: with the policy replaced by `USING (true)`, both p181 and its rollback REFUSE ("nothing was changed") and the policy is untouched; the p175 policy
recreated by hand matched the original stored text; p181 applied twice leaves identical stored policy text; the rollback restores p175's exact stored policy text, also twice;
re-apply equals the first apply; a snapshot (md5) of the four p175 functions with their grants, the trigger, table grants/RLS flags and columns was identical before and
after p181 and after re-apply; one policy remains, `authenticated` holds SELECT only, `anon` none.

Cleanup (call 2): deleted the two synthetic rows, dropped the p175 objects (p175 was absent before), deleted the synthetic session_company, session, platform_admins,
memberships, profiles and users. Result: 120 tables in public (the pre-state), table and 4 functions absent, 0 zz users/profiles/members/session rows.

## Left behind on scratch (disclosed)
The two companies `ZZ P181 A` and `ZZ P181 B` (slugs zz-p181-a, zz-p181-b) cannot be removed: `security_audit.audit_log` is append-only and references them.
Harmless synthetic data on the scratch database only.

Production only with a separate yes from Rhys.
