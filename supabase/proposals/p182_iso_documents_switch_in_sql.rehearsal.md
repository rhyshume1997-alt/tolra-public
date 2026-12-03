# p182 rehearsal record

Status: scratch-database rehearsal DONE (3 Dec 2026, project zjibfowsuvudlizafgbs only, never production). Not applied anywhere hosted.

## What p182 does
Replaces only the internal caller `public.iso_document_caller()` (p175; `CREATE OR REPLACE`, same signature, SECURITY DEFINER, `search_path = pg_catalog, public`, same revoke, no grant to any browser role).
The body is p175's plus one refusal placed AFTER every existing permission check (a non-admin never learns the switch state): `42501`, hint `switch_off`, unless the session company's
`organization_settings.hidden_nav` contains `'iso-templates:on'` (`ISO_TEMPLATES_ON_MARKER`, lib/iso/iso-switch.ts). No settings row or a null list means off.
Both `save_iso_document` and `approve_iso_document` call this function, so both are covered by the one change.

## Scratch rehearsal (one apply-and-prove call, one clean-state read)
Scratch had no p175, so the call applied the committed p175 and p181 text first. Everything ran as one statement batch ending in a deliberate exception carrying the report, so the database rolled back all of it.
Synthetic data: companies A (switch on), B (switch off, another marker only), C (no settings row), D (switch on); one admin each, plus an office user in A. Sessions: `SET LOCAL ROLE authenticated|anon` plus `request.jwt.claims` (aal2); real helpers used.

Result: **33 checks, 33 behave as intended, 0 FAIL.**

| Case | Before p182 | After p182 |
|---|---|---|
| B (switch OFF) admin saves | OK (the gap) | refused 42501 / switch_off, nothing written (B row count unchanged) |
| C (no settings row) admin saves | OK (the gap) | refused 42501 / switch_off, nothing written |
| B admin approves an already-saved version | n/a | refused 42501 / switch_off |
| A, D (switch on) save and approve | OK | OK (as p175) |
| office user in A, anon | refused 42501 | refused 42501, no hint |
| B toggled on, then off again, live | n/a | save OK at once, then refused at once |
| C settings row with marker added, then deleted | n/a | save OK, then refused |
| B, C admin reads their own already-saved versions | works | still works (counts 1 and 2), also while the switch is off |

Also proven: p182 twice leaves an identical body; the rollback restores the exact p175 body (text equal), twice; re-apply equals the first apply; anon and authenticated cannot execute the caller (after apply and after rollback + re-apply);
with a body tampered by an appended comment, both p182 and its rollback refuse (P0001) and leave the body untouched.
Clean-state read: 0 ZZ P182 companies, 0 users, 0 iso functions, no iso_document_versions table, 121 tables in public (the scratch baseline). 1 `iso_document.%` row exists in security_audit.audit_log; it cannot belong to this run (everything rolled back, no company of this run exists) and is disclosed only.

## Production companies
JNR Engineering and Marpet already have `iso-templates:on` on production, so their saves and approvals behave exactly as before (same as scratch A and D). Any company without the marker (including a brand-new company) can no longer save or approve through the database.

## Decision: read policy is NOT changed
Reads stay as p175 / p181 (own company, admin, not support). An admin of a company whose switch is off, or later turned off, can still READ their already-saved versions (rehearsed: counts 1 and 2); only writes stop.
Hiding saved figures from the company's own admin when someone toggles the switch would be a data-visibility change nobody asked for; switching back on changes nothing about the data.

## App behaviour (no app change made)
`lib/iso/iso-document-versions.ts` never throws: `saveIsoVersion` / `approveIsoVersion` return `{ ok: false, message }` through `isoErrorText`, and a `42501` becomes "Only an admin of this company can do that." (no crash). That wording is slightly off for a switched-off company
(the editor is only reachable while the switch is on, so the refusal is only seen by a direct call or a switch turned off in another tab). A friendlier "switched off" message would be an app change in a different module and was not made.

Production only with a separate yes from Rhys.
