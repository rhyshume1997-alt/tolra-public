# p178 rehearsal record

Status: local Postgres 16 proof DONE (1 Dec 2026); scratch-database rehearsal STILL TO BE RUN (project zjibfowsuvudlizafgbs only, planned as at most 2 calls). Not applied anywhere hosted.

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

## Scratch rehearsal still to be run
1. Confirm p172 is applied there (the table and the policy exist; the guard refuses otherwise), apply p178, run the matrix above with real helpers (my_session() support), run the rollback, re-apply.
2. Record the results here. Production only with a separate yes from Rhys.
