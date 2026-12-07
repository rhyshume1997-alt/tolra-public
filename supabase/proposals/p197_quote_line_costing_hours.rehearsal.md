# p197 rehearsal record

Status: NOT REHEARSED. Nothing here has been run against any database (not production, not the scratch project, not a local Postgres). It is written, not proved.

## What is checked so far (offline, no database)
- The three anchor strings occur exactly once in the committed bodies of `replace_draft_quote` (migration 068, the latest definition) and `revise_quote` (migration 123, the latest definition): counted by script.
- Applying the rollback's reverse replacement to the patched `revise_quote` text gives back the original text byte for byte (script check).
- No later migration or proposal redefines either function (searched `supabase/migrations` and `supabase/proposals`).

## What must be run before anyone applies it (scratch database only)
1. Pre-state: apply the committed migrations up to 135; note `md5(pg_get_functiondef(...))` of both functions and their grants.
2. Apply p197. Expect: two nullable NUMERIC(10,4) columns and one CHECK on `quote_line_items`; both functions carry `setup_hours`; grants unchanged.
3. As a synthetic admin: `create_with_lines` a quote with a line carrying `setup_hours` 1.5 and `cycle_hours` 0.25; `replace_draft_quote` it with the same line and with a line carrying no hours; `revise_quote` it. The hours survive the replace and the revise; a line without hours stays null; a negative value or 10001 is refused (23514).
4. Prices, totals, VAT, quote numbers and statuses identical to the same steps without p197.
5. Apply p197 twice: the second run changes nothing. Apply the rollback: both functions match the pre-state md5, columns gone; apply it twice.
6. Refusals: with an anchor removed from a copy of either function, p197 raises and the columns are NOT added (the whole file is one transaction).
7. A workshop and a viewer user still cannot call either function (grants unchanged).
Also to run: a DB test on the throwaway test stack (`npm run test:db`, tests/db) pinning steps 3 to 5. Not written yet: that stack was not available to this session.

## Why in place and not a copy of the bodies
`replace_draft_quote` (~75 lines) and `revise_quote` (~150 lines) are long and security-sensitive; copying them into a proposal would add a second copy to keep right. The patch reads the installed text and changes two column lists, and refuses if the text is not what was expected.
