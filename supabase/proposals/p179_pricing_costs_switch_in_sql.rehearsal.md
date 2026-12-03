# p179 rehearsal record

Status: scratch-database rehearsal DONE (3 Dec 2026, 2 `execute_sql` calls, project zjibfowsuvudlizafgbs only, never production). Not applied anywhere hosted.

## What p179 does
Replaces only the two internal caller functions (`CREATE OR REPLACE`, same signature, SECURITY DEFINER, `search_path = pg_catalog, public`, same revokes, no grant to any browser role):
`pricing_costs_admin_caller()` (p172) and `pricing_rates_caller()` (p176, only if installed). Each body is the existing one plus one refusal placed AFTER every existing permission check
(so a non-admin never learns the switch state): `42501`, hint `switch_off`, unless the session company's `organization_settings.hidden_nav` contains `'pricing-costs:on'`
(the marker in `lib/costing/costing-switch.ts`; same pattern as `'issues:on'` in p165). No settings row or a null list means off.
All four RPCs (`pricing_costs_overview`, `set_pricing_profit_viewer`, `save_pricing_costs`, `save_pricing_rates`) call one of these, so one change covers them all.

## Scratch rehearsal (one apply-and-prove call, one clean-state check)
Scratch had neither p172 nor p176, so the script applied the committed p172 and p176 text first. Everything ran as ONE statement batch that ended by raising an exception carrying the report, so the whole batch
(synthetic data, p172, p176, p179) was rolled back by the database. Synthetic data: four companies (A switch on, B switch off with another marker only, C no settings row, D switch on), admins `...0711/0721/0731/0741`
(one per company, each designated as the costing viewer), an office user in A, all `zz-p179-*@example.invalid`. Sessions were `SET LOCAL ROLE authenticated|anon` plus `request.jwt.claims`; the real helpers were used.

Result: **74 checks, 72 PASS, 2 "FAIL" that are only my expected-text typo** (I compared `false/false/false/false` with `f/f/f/f`; every value was false, i.e. neither anon nor authenticated can execute either caller, before and after, which is the intended result). So 74 of 74 behave as intended.

| Case | Before p179 | After p179 |
|---|---|---|
| A (switch on), designated admin: overview / set viewer / save costs / save rates | all OK | all OK |
| D (switch on, other company) | all OK | all OK (unaffected) |
| B (switch OFF), designated admin | all OK (the gap) | all four refused `42501/switch_off` |
| C (no settings row) | all OK (the gap) | all four refused `42501/switch_off` |
| office user in A | refused `42501/` | refused `42501/` (same, no hint) |
| anon | refused | refused `42501/` |
| A toggled off, then on again, live | n/a | refused `switch_off`, then OK again |
| refused calls change nothing | n/a | B and C costs versions unchanged; B rates version unchanged |

Other checks: p179 twice leaves identical bodies; both caller bodies changed (2 of 2); **rollback restores the exact original p172 and p176 prosrc (md5 of the exact text equal), B is served again, rollback twice is fine;**
re-apply gives the same bodies as the first apply; with a tampered caller body (a comment appended) both p179 and its rollback refuse with P0001 and leave the body untouched; the original was then restored.

Clean-state check (call 2): 0 ZZ P179 companies, 0 users, 0 profiles, 0 audit rows, 121 tables in public (the pre-state), 0 pricing or zz functions. Nothing was left behind, not even the append-only audit rows (the rollback happened inside the database).

## Decision: read policies are NOT changed (recommend NO)
`company_pricing_costs` and the three p176 tables keep their select policies (designated person, own session company, admin, not support). Reasons:
1. Reads are already limited to the one designated person; the switch is not a secrecy control, it hides a feature. Rehearsed: the designated admin of a switched-off company can still read only their own row (count 1), no one else can.
2. The policies do not expose any new surface when the switch is off: there is no write path (all writes are the guarded functions, which p179 now refuses).
3. Adding the marker to four policies would put a second subquery on `organization_settings` into every row check and would hide a company's saved figures from its own designated person the moment someone toggles the switch, which is a data-visibility change the owner has not asked for. Switching back on shows them again.
If the owner later wants figures hidden while the switch is off, that is a separate proposal (a policy-only change, one table at a time, like p178).

## App behaviour (no app change made)
`lib/costing/pricing-costs-store.ts` and `pricing-rates-store.ts`: a `42501` from `pricing_costs_overview` is the "refused" status (no crash); from the save and designate functions it is classified as `refused` with the message "You can't change these figures." (not a crash). The Costing card in Settings is only shown while the switch is on, so the refusal is reachable only by a direct call or a switch turned off in another tab. A friendlier "switched off" message would need an app change in a different module and was not made.

Production only with a separate yes from Rhys.
