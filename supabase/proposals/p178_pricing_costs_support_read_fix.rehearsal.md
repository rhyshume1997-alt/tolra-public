# p178 rehearsal record

Status: local Postgres 16 proof DONE and scratch-database rehearsal DONE (1 Dec 2026, 3 `execute_sql` calls, project zjibfowsuvudlizafgbs only, never production). Not applied anywhere hosted.

## Local proof (throwaway Postgres 16, stub auth and helper objects, p172 applied unchanged first)
Stubs: auth.uid() and the session company come from request.jwt.claims; my_session() returns {"support": <claim>, "read_only": false}, the same flag p176's policies read.
Sessions were `SET LOCAL ROLE authenticated` plus `request.jwt.claims`. One p172 row for company A with a designated viewer.

| Case | Before p178 (p172 policy) | After p178 |
|---|---|---|
| designated viewer, admin, own company | 1 row | 1 row |
| another admin of the company | 0 | 0 |
| designated id but role office | 0 | 0 |
| designated id in a different company | 0 | 0 |
| no user | 0 | 0 |
| forced support session (uid = designated viewer, support true) | 1 row (the gap) | 0 rows |

Also proven locally: p178 applied twice in a row (second run recreates the identical policy); rollback restores p172's exact stored policy text and is safe twice;
p178 and its rollback each REFUSE, changing nothing, when the policy has been replaced by anything else (tested with USING (true)); exactly one policy remains throughout.

## Scratch rehearsal (1 Dec 2026, zjibfowsuvudlizafgbs, 3 calls)
Synthetic data: companies `ZZ P178 A` (00000000-0000-4000-8000-000000000601) and `ZZ P178 B` (...0602); users John (designated viewer), admin X, office, viewer, admin of B and a platform owner (ids ...0611 to ...0631, all `zz-p178-*@example.invalid`), the owner with a support membership of A, a session and a `session_company` row on the matching support grant, aal2. The real helpers (`my_session`, `has_org_role`, `current_user_organization_id`) were used. Sessions were `SET LOCAL ROLE` plus `request.jwt.claims`. The scripts embed the committed files with comment lines removed; md5 of each embedded text matched the committed file's comment-free text, checked in the database.

1. Call 1 (apply and prove, **54 of 54 checks PASS, 0 FAIL**): p172 was NOT on scratch, so this run applied it. Matrix before p178 / after p178 / after rollback / after re-apply: designated viewer 1/1/1/1; other admin, office, viewer-role user, admin of company B and a support session that is not the designee 0 in every state; anon refused 42501 in every state; **forced support session (support member recorded as designee by the table owner, support flag true) 1 / 0 / 1 / 0**. Also: p178 twice leaves the policy text unchanged; with the policy replaced by `USING (true)` both p178 and its rollback refuse (P0001, nothing changed); the rollback restores p172's exact stored policy text, twice; one policy, `authenticated` holds SELECT only.
2. Call 2 (cleanup) FAILED and rolled back as one atomic call: deleting the two ZZ companies violates `audit_log_organization_id_fkey` (the append-only audit log recorded the synthetic inserts). Nothing changed.
3. Call 3 (cleanup, approved by Rhys): deleted the figures row, ran the committed p172 rollback text (md5-checked), deleted the synthetic session, session_company, platform_admins, memberships, profiles and users. Result: p172 table absent, 0 p172 functions, 120 tables in public (the pre-state), 0 zz users, profiles, memberships, sessions.

## Left behind on scratch (disclosed)
The two companies `ZZ P178 A` and `ZZ P178 B` (slugs zz-p178-a, zz-p178-b) and 12 append-only `security_audit.audit_log` rows that mention the synthetic ids cannot be removed (append-only, and the log references the companies). Harmless synthetic data on the scratch database only.

Production only with a separate yes from Rhys.
