# Hosted scratch rehearsal, 15 Dec 2026 (evidence record)

Inputs: the committed apply, rollback and verify SQL for the golive order. Outputs: what was observed on the hosted scratch project.
Must not change: this is a record only. A row changes status only with recorded evidence (Definition of Done, 8 Dec 2026).

Project: `tolra-scratch-07nov`, ref `zjibfowsuvudlizafgbs` (scratch only; `quoteflow-prod` was never touched). Run in Chrome by Rhys's Claude in
Chrome from the Supabase SQL editor, SQL pasted exactly as committed. Apply and rollback files from `main`; the ten new verify files from
branch `claude/optimistic-hypatia-1g4obo` (new, written 15 Dec 2026, reviewed by nobody yet). Times 2026-12-15, about 20:35 to 21:00 UTC.

## What was proven, and what was not
Proven on a hosted Supabase database: each proposal below applies, passes its catalogue verify, rolls back, and applies again with the same verify result.
NOT proven: any behaviour (refusals, role rules, switch gates, the app journeys), anything on production, or anything with a real mailbox.
Not operational until the journeys in the Definition of Done are performed in the real app.

## Scratch differs from production
Scratch lacks releases 164, 165 and 170 (none of the 12 proposals depends on them). Before the run, scratch already carried p184, p186, p187 and
p188 from earlier rehearsals, so Part A rolled those four back (reverse order) and the cycle was run from clean. Chrome's first p184 apply and
verify (27/27 true) and refused rollback ("p186 is applied ... roll back p186 first") were a re-apply over existing objects and do not count.
Scratch also holds switches set before this run (settings last changed 8 Dec and 25 Nov, rollout log empty): JNR Engineering (scratch copy)
`goods-in:on`, `inbox-flow:on`, `supplier-bills:on`; Marpet `reports:on`. Five scratch companies carry `ui-*-v2:on` markers.

## Results
167: apply, verify 10/10, rollback, apply, verify 10/10, all OK.

p183: apply 1 OK. Verify 1: 3 true / 4. The false row, "nothing switched on by the release itself ...", is explained by the pre-existing `ui-*-v2:on`
markers (rollout log 0 rows; p183 writes no markers). **p183 rollback, apply 2 and verify 2: NOT YET RUN.**

Part A (to clean): p188, p187, p186, p184 rollbacks OK; all four "present" false; 167 verify 10/10.

| proposal | apply 1 | verify 1 | rollback | apply 2 | verify 2 |
|---|---|---|---|---|---|
| p184 | OK | 27/27 | OK | OK | 27/27 |
| p186 | OK | 24/24 | OK | OK | 24/24 |
| p187 | OK | 22/22 | OK | OK | 22/22 |
| p188 | OK | 14/14 | OK | OK | 14/14 |
| p191 | OK | 24/24 | OK | OK | 24/24 |
| p192 | OK | 20/20 | OK | OK | 20/20 |
| p196 | OK | 18/18 | OK | OK | 18/18 |
| p193 | OK | 25/25 | OK | OK | 25/25 |
| p194 | OK | 30/30 | OK | OK | 30/30 |
| p198 | OK | 30/30 | OK | OK | 30/30 |
| p197 | held, not run | | | | |

No error, no false row in this table. The dashboard showed no NOTICE text, so rollback NOTICEs were not captured.
After all ten: 167 verify 10/10; `platform_rollout_log` 0 rows; switches on scratch unchanged from before the run (see above).

## Open items
- p183 rollback, apply 2, verify 2 (needed to finish step 2).
- p193 function count: RECONCILED 15 Dec 2026 by reading the files. The proposal creates 10 functions and its rollback drops the same 10; only the comments are stale (rehearsal doc A01 says 9, rollback header says "eleven objects"). The verify file's 10 is right. Comments not edited (scope).
- The ten verify files are unreviewed; Neon to review them and this evidence before any production apply.
- Production has not been checked: the p183 "nothing switched on" row must be read on production first; release preflight 159 reading `131 / 131` is a separate gate.
- Not done: production backup check (step 3), Rhys's written yes (step 4), journeys and Microsoft 365 test mailbox, switch decisions (step 5).

## Production backup check (step 3), read only, 15 Dec 2026 21:17 UTC
Looked at, not changed: Supabase dashboard, project `quoteflow-prod` (ref `qngvemzbdsvtydkbplpo`, plan PRO), Database > Backups. Nothing was restored, created, downloaded,
deleted or enabled.
- Scheduled backups (all physical, daily around 02:05 UTC): 15, 14, 13, 12, 11, 10, 9 and 8 Dec 2026. Newest: 15 Dec 2026 02:05:53 UTC, about 15 hours old at the time of looking.
- Point in Time Recovery: NOT enabled ("available as an add-on"). So there is no restore point between the daily backups.
- Supabase's own note: storage objects are not included in database backups.
- Not done: no backup was made by us, and the restore path was not tested.
Reading: a backup from the last 24 hours exists, but anything written to production after 02:05 UTC is not in it. Whether that is fresh enough is Rhys's call before step 4.
