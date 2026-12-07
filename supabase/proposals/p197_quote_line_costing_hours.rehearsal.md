# p197 rehearsal record

Status: NOT REHEARSED on the scratch project, and the DB test below has NOT YET BEEN RUN (written 7 Dec 2026, when the disposable stack was not available). Nothing here has been run against any database (not production, not the scratch project, not a local Postgres). It is written, not proved. Not applied anywhere hosted; no company switch turned on.

## What is checked so far (offline, no database)
- The three anchor strings occur exactly once in the committed bodies of `replace_draft_quote` (migration 068, the latest definition) and `revise_quote` (migration 123, the latest definition): counted by script.
- Applying the rollback's reverse replacement to the patched `revise_quote` text gives back the original text byte for byte (script check).
- No later migration or proposal redefines either function (searched `supabase/migrations` and `supabase/proposals`).

## The company switch
The app side is behind `book-from-costing:on` in the company's `hidden_nav` (off by default; `lib/costing/book-from-costing-switch.ts`, read with `useCompanyUiSwitch`). Applying p197 turns nothing on: with the switch off no new costing hours are captured and the Book job box doesn't look at them. Hours already saved on a quote line are always kept across draft corrections, the pre-send re-save and new versions. An admin-only Settings card ("Book from the quote's costing", `components/costing/book-from-costing-card.tsx`) switches it on or off; it is off until someone does, and nothing here turns it on.

## The DB test (written, not run)
`tests/db/quote-costing-hours-197.test.ts` runs in CI's `npm run test:db` on the disposable stack, in one transaction that is rolled back. It covers: a quote created through `create_with_lines` with hours on its lines, columns nullable, a negative or over-10000 time refused (23514), grants / security mode / owner / search_path of both functions unchanged by the patch, `replace_draft_quote` keeps the hours it is given, keeps the stored hours of a line whose JSON has no hours keys (same position and description: an older open tab) and stores none for a changed description or an explicit null, `revise_quote` copies them, prices and quantities identical, a second apply changes nothing, the rollback (twice) restores both functions and drops the columns, and a re-apply works. It has not been run: expect to fix fixture details (required quote columns, session helpers) on its first run. It does not cover the missing-anchor refusal (step 6 below).

## What must be run before anyone applies it (scratch database only)
1. Pre-state: apply the committed migrations up to 135; note `md5(pg_get_functiondef(...))` of both functions and their grants.
2. Apply p197. Expect: two nullable NUMERIC(10,4) columns and one CHECK on `quote_line_items`; both functions carry `setup_hours`; grants unchanged.
3. (Hours kept from an older tab.) `replace_draft_quote` replaces the lines and, for a line with NO `setup_hours` / `cycle_hours` key, must give it back the stored hours of the line at the same position with the same description; a different description there, or an explicit `null`, stores none. Otherwise a re-save from a browser still on the pre-p197 bundle wipes saved hours to NULL. This is part of p197 itself (the transaction-local setting `p197.kept` holds the old lines' hours for the one call), so it is in place the moment p197 is applied. Hours only: prices, totals and VAT are identical.
3b. As a synthetic admin: `create_with_lines` a quote with a line carrying `setup_hours` 1.5 and `cycle_hours` 0.25; `replace_draft_quote` it with the same line and with a line carrying no hours; `revise_quote` it. The hours survive the replace and the revise; a line without hours stays null; a negative value or 10001 is refused (23514).
4. Prices, totals, VAT, quote numbers and statuses identical to the same steps without p197.
5. Apply p197 twice: the second run changes nothing. Apply the rollback: both functions match the pre-state md5, columns gone; apply it twice.
6. Refusals: with an anchor removed from a copy of either function, p197 raises and the columns are NOT added (the whole file is one transaction).
7. A workshop and a viewer user still cannot call either function (grants unchanged).
Also to run: the DB test `tests/db/quote-costing-hours-197.test.ts` on the throwaway test stack (`npm run test:db`), which pins steps 2 to 5 (it creates its quote through `create_with_lines` and compares the restored function text with the original). Written, not yet run: that stack was not available to this session, and it cannot run on this Windows machine.

## When to apply it for real
Apply p197 a while AFTER the app deploy that carries this change, so that no browser is still running the pre-deploy bundle: a tab on the old code re-saves a draft without the hours, and `replace_draft_quote` would then store NULL over hours saved since. Tabs on the new code notice the columns without a reload (the app asks again while the answer is "no"), and drop a remembered "yes" if a save or read finds the columns missing (a p197 rollback).

## Why in place and not a copy of the bodies
`replace_draft_quote` (~75 lines) and `revise_quote` (~150 lines) are long and security-sensitive; copying them into a proposal would add a second copy to keep right. The patch reads the installed text and changes two column lists, and refuses if the text is not what was expected.
