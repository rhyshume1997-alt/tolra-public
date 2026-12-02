# p176 rehearsal record (scratch database only)

**Second rehearsal, 1 Dec 2026 (after the owner changed the customer markup range from 15..50 to 15..200).** This replaces the first record's markup cases; the first run's other results are kept below as history.
Project: zjibfowsuvudlizafgbs (tolra-scratch-07nov) only; quoteflow-prod and vkpdrqkwxkokolphmkbh were never touched. The SQL was first tested on a local Postgres 16 (stub helpers), then run on scratch in
exactly TWO `execute_sql` calls: call 1 = apply p172 only if missing + p176 + the whole matrix + rollback refusal + rollback (twice) + re-apply, results collected in one result set; call 2 = cleanup.
Own ids only: companies `ZZ RATES A/B` (00000000-0000-4000-8000-000000000401 / ...0402, already on scratch from the first run, reused), users ...0411 to ...0431, suppliers ...0451 to ...0453, customers ...0461 to ...0463.
Another agent may use the same scratch database: p172 was MISSING when this run started (state found: 121 tables, no p172 or p176 object), so this run applied it (marked with a table comment) and cleanup removed it again, restoring exactly what was found.

## Second run: results (every row as shown; REFUSED code = that SQLSTATE was raised)
| Case | Result |
|---|---|
| R01 markup 14.99 | REFUSED 22023 (15 to 200) |
| R02, R02b, R02c markup 200.01, 1000, -20 | REFUSED 22023 each |
| R03 markup 15 and 200 in one call | OK (both ends allowed) |
| R03b, R03c markup 50.01 and 60 (refused under the old 15..50 rule) | OK |
| R04-R06 bought-in -1, 200.01, fallback 201 | REFUSED 22023; R07 bought-in 0 and 200, fallback 0: OK |
| R08-R17 unknown supplier, supplier/customer of company B, non-uuid, duplicate, unknown key, missing pct, string pct, extra key, non-object | REFUSED 22023 each |
| R18 valid supplier + customer 200.01 in one call | REFUSED; R19 shows nothing was written (atomic) |
| S01, S02 stale base version 0, null | REFUSED 40001 hint stale_version; S03 values unchanged |
| N00 nobody designated: read / save | 0/0/0 / REFUSED 42501 |
| P02-P06 designated John saves fallback + 2 suppliers + 1 customer in ONE call and reads it back; company B's designee sees only B | OK |
| N: other admin X, office, workshop, viewer, inactive admin, other company, anon (read each table, save) | 0/0/0 rows or permission denied; saves REFUSED 42501 (anon: permission denied); foreign supplier REFUSED 22023 |
| N26, N27, N30-N34 internal guard and trigger function called directly; direct INSERT/UPDATE/DELETE | REFUSED 42501 each |
| P07-P11 clear one supplier, clear the fallback, set again (versions 6, 7, 8) | OK |
| M01, M02 company requires admin 2FA: token aal1 / aal2 | REFUSED 42501 mfa_required / OK; flag restored to false |
| A01-A03 audit rows made by this run | 10 `pricing_rates.save`; 0 carry a figure, percent or id; new_data keys only customers_touched, fallback_touched, suppliers_touched, version |
| D01-D03 delete a supplier and a customer that have rates | not blocked; their rates went with them (2/2 to 1/1); re-created ids inherit nothing |
| X01-X04 admin X designates himself (John to X) | A's rates wiped (0/0/0), B untouched (1/1); one `pricing_rates.cleared` audit row with counts only |
| X05-X08 former designee read / save; new designee reads (empty) and saves | 0 rows / REFUSED 42501; empty; OK |
| X09-X12 clearing the designation to NULL | rates wiped (0/0/0); nobody reads or saves (REFUSED 42501) |
| X13-X18 p172 row deleted with rates present, then a new designation row | leftovers unreadable (0 rows) and deleted by the INSERT trigger (0/0) |
| Z0 grants for authenticated | SELECT only on the three tables |
| SUP1-SUP3 support session (read-only, then elevated), table owner forces the platform owner as designee | read 0/0/0, 0/0/0; save REFUSED 42501 |
| G1 rollback file with rates present | REFUSED P0001 (supplier bought-in rates exist); state unchanged |
| G3-G5 rows removed as owner, rollback file ran, then a second time | 122 tables, 0 p176 objects, 0 triggers, p172 intact; second run no error |
| G6-G12 re-apply, John saves and reads, X reads 0 / save REFUSED, anon refused | OK |

Cleanup (call 2): rate rows removed, p176 rolled back (122 tables), p172 rolled back (it was applied by this run, no figures present; 121 tables, the state found), every synthetic user, profile, member, supplier and customer removed (0/0/0/0/0).
Left behind (cannot be removed): the two `ZZ RATES` companies and their audit rows (113 in total across both runs), because `security_audit.audit_log` is append-only.
Limits: Auth login was simulated with claims; the support-session cases use a state forced by the table owner (the app functions can never designate a support member); the app was not run against scratch.

## History: first run (markup range 15..50), kept for the record
Project: zjibfowsuvudlizafgbs (tolra-scratch-07nov). Never production (quoteflow-prod and vkpdrqkwxkokolphmkbh were never touched; the project id was checked on every call). Run 1 Dec 2026 through the
Supabase MCP `execute_sql`, about 8 calls (several were refused or rolled back by my own typos before anything changed; listed in the notes).
Synthetic data: companies `ZZ RATES A` (00000000-0000-4000-8000-000000000401) and `ZZ RATES B` (...0402); users John (...0411, admin), admin X (...0412), office (...0413), workshop (...0414),
viewer (...0415), inactive admin (...0416), admin B (...0421), a platform owner for the support cases (...0431), all `zz-rates-*@example.invalid`; suppliers ...0451 to ...0453 and customers
...0461 to ...0463. Sessions were simulated with `SET LOCAL ROLE authenticated|anon` and `request.jwt.claims` (sub, role, aal, session_id) inside a helper that captures the SQLSTATE and hint. Figures are
made-up examples.

Pre-state: 121 tables in public; p172 was NOT applied on this scratch database (production has it): **p172 was applied first** (the file text, comments omitted) and removed again at the end.
Helpers (current_user_organization_id, has_org_role, my_session, assert_privileged_aal, suppliers, customers) present.

## Steps and results (REFUSED code = the statement raised that SQLSTATE)
1. Applied p172, then `p176_pricing_supplier_customer_rates.sql` (comments omitted): 125 tables, 2 triggers on company_pricing_costs. Seeded the synthetic data.
2. Matrix (all as shown):

| Case | Result |
|---|---|
| N00 nobody designated: John (admin) reads / saves | 0/0/0 rows / REFUSED 42501 |
| P01 admin X designates John; admin B designates self | OK |
| P02-P04 John saves fallback + 2 supplier rates + 1 customer markup in ONE call, reads them back | OK version 1; 1/2/1 rows; values round-trip |
| P05, P06 admin B (designee of B) saves and reads B's own rate | OK; sees only B's row |
| N10-N19 admin X, office, workshop, viewer, inactive admin: read / save | 0/0/0 rows each / REFUSED 42501 each |
| N20, N21 admin B reads A's rows; admin B saves with A's supplier id | 0 rows; REFUSED 22023 (not a supplier of this company) |
| N22-N25 anon read each table / save | REFUSED 42501 permission denied |
| N26, N27 internal guard and trigger function called directly | REFUSED 42501 permission denied for function |
| N30-N34 direct INSERT / UPDATE / DELETE as John, INSERT as admin X | REFUSED 42501 permission denied (no grant) |
| R01, R02 markup 14.99, 50.01 (old 15..50 rule, superseded above) | REFUSED 22023 |
| R03 markup 15 and 50 (old rule, superseded above) | OK |
| R04-R06 bought-in -1, 200.01, fallback 201 | REFUSED 22023 |
| R07 bought-in 0 and 200, fallback 0 | OK |
| R08-R10 unknown supplier, supplier of B, customer of B | REFUSED 22023 (same message for unknown and foreign) |
| R11-R17 non-uuid id, duplicate ids, unknown key, missing pct, string pct, extra key in an entry, non-object | REFUSED 22023 each |
| R18 one valid supplier + one invalid customer in the same call | REFUSED 22023; R19 shows nothing from that call was written (atomic) |
| S01, S02 stale base version, null base version | REFUSED 40001 hint stale_version; S03 values unchanged |
| P07-P11 clear one supplier (pct null), clear the fallback, set again | OK; versions 4, 5, 6 |
| M01, M02 company requires admin 2FA: token aal1 / aal2 | REFUSED 42501 hint mfa_required / OK |
| A01-A03 audit | 7 `pricing_rates.save` rows; rows carrying a figure, percent, id or the words pct/markup/bought: 0; new_data keys seen: customers_touched, fallback_touched, suppliers_touched, version |
| D01-D03 delete a supplier and a customer that have rates (as owner) | deletes NOT blocked; their rate rows went with them (2/2 to 1/1); re-creating the same ids inherits nothing |
| X01-X04 admin X designates himself (John to X) | A's rates wiped in the same call: 0/0/0, B's untouched 1/1; one `pricing_rates.cleared` audit row holding counts only (settings 1, customers 2, suppliers 2) |
| X05-X08 John after losing designation: read / save; X reads (empty, no version) / saves | 0 rows / REFUSED 42501; empty; OK version 1 |
| X09-X12 **clearing the designation to NULL** | rates wiped (0/0/0); nobody reads (0 rows) or saves (REFUSED 42501) |
| X13-X19 owner deletes the p172 row with rates present, then a new designation row is inserted | the leftovers are unreadable (0 rows) while nobody is designated, and are deleted by the INSERT trigger when the new designee row appears (0/0) |
| Z0 grants for authenticated on the three tables | SELECT only |

3. Support sessions (the platform owner has a support membership of A, a session in `security_audit.session_company`, aal2). Because the app functions can never designate a support member, the state was
   forced as table owner (the owner recorded as designee, rates inserted). **Finding:** with the first policy text a support session could READ the rates (1/1/0 rows) although it could not save
   (REFUSED 42501, read-only and elevated). Fix made in the file before this record: each select policy also requires `NOT my_session().support`. Re-run on the re-applied final file: read-only
   support read 0/0/0, elevated support read 0/0/0, elevated support save REFUSED 42501. (p172's own policy has the same gap in the same forced state; p172 is applied and was not touched.)
4. Rollback while rates exist: REFUSED P0001 `p176 rollback: supplier bought-in rates exist ...`, nothing changed (shown on the file text, and the earlier run of the same guard on a first draft). The rows were
   then removed as owner (the rollback never deletes them) and the rollback file ran: 122 tables, 0 p176 tables, 0 p176 functions, 0 triggers on company_pricing_costs, p172 table, its 1 policy and 4
   functions intact (the p172-only state). Run a second time on the absent objects: no error, same state.
5. Re-apply of the final file: 125 tables, 3 tables, 3 functions, 2 triggers; John saved and read, admin X read 0 / save REFUSED, anon REFUSED (G4-G8).
6. Cleanup: rate rows deleted, p176 rolled back, p172 rolled back (no figures present), synthetic users, profiles, members, suppliers and customers deleted. Final: 121 tables, no p172 or p176 object
   (the pre-state). The test platform owner row, session, support membership were removed too.

## Notes and limits
- Bug found and fixed by the rehearsal: the first rollback draft used one query that named the rate table inside an `AND` with `to_regclass(..) IS NOT NULL`; on a second run (table already gone) it failed at planning
  (42P01), so "safe to run twice" was false. The final file nests the checks (an outer IF on the table existing, an inner IF on rows), and G16 proves it.
- Several early calls failed before changing anything (2FA switch needs the replica trick as in p172; a stray typo line in my own test script; the 42P01 above). An earlier rollback run was committed by its own
  COMMIT before a later statement failed; the final calls start from that p172-only state and prove the apply, the refusal and the rollback again.
- The comments of the .sql files were left out of the pasted text (SQL only). Not exercised: the real Supabase Auth login flow (sessions were simulated), the app against this scratch database.

## Left behind on scratch (cannot be removed)
The two companies `ZZ RATES A` / `ZZ RATES B` remain because `security_audit.audit_log` is append-only and holds 57 rows referencing them (these include p172 audit rows made while exercising it). They have no members or data.
