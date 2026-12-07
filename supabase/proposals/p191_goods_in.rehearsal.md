# p191 rehearsal record (goods in)

## Status: NOT YET REHEARSED. Plan only. Not applied to production or to any hosted project.

- Why not yet: Track F was told "no production SQL/migrations". A scratch rehearsal needs Rhys's "migration allowed" for this proposal and the scratch database only, as p177 had. Source pins: `tests/unit/goods-in-sql-191.test.ts`.
- Contract proof (done, local only): `node scripts/test-supplier-side-proposals.mjs` (Docker, or `TOLRA_PG_BIN=<Postgres bin folder>` for a temporary local cluster) applies a stub fixture (`tests/postgres/supplier-side-fixture.sql`), then p191 and p196 unchanged, and runs `tests/postgres/supplier-side.test.mjs` as the authenticated role under row security. Passed 7 of 7 on PostgreSQL 16: switch off refused; roles, support, read-only and aal refusals; partial, repeat request, over-delivery tick, full receipt; in-full books only what is outstanding; lump-sum PO; unique GRN numbers; void rules; RLS; append-only; rollback refuses with records, then removes everything, runs twice, re-applies. This is not the scratch rehearsal: the fixture stubs the access helpers, it is not the real schema.
- Where: the scratch project only (tolra-scratch). Never production (quoteflow-prod) or any other hosted project.
- Method (copied from p177): one call per step. Every case runs in its own exception block, so a failure is recorded, not fatal. Sessions are simulated with `SET LOCAL ROLE authenticated|anon` and `request.jwt.claims` (sub, role, aal, session_id). Synthetic ids are `00000000-0000-4000-8000-0000000191xx` and names `ZZ P191 ...`. Cleanup removes only those ids.

## Cases to run (each must PASS)
### Apply
- A01 Apply runs without error (the file minus BEGIN/COMMIT, in one transaction).
- A02 Objects present: 2 tables, 2 policies, 8 functions (3 for the browser, 5 internal), 11 table triggers.
- A03 Fingerprint of purchase_orders, document_attachments, inbound_emails, organization_settings (columns, indexes, policies, triggers, grants, constraints) is equal before and after.

### Switch and who
- S01 Switch off: office receive refused 42501 `switch_off`. Then the marker `goods-in:on` is added to the test company's `hidden_nav`.
- S02 Workshop, viewer, anon, read-only support, elevated support and aal1 admin (with the second step required) are refused 42501 on all three functions.
- S03 Another company's admin gets P0002 for this company's PO and GRN. They read 0 rows of either table.
- S04 Admin and office read the GRN and its lines. Workshop and viewer read 0 rows. Office with the purchase-orders section hidden reads 0 rows and is refused 42501.

### Receive
- R01 PO with 3 lines (qty 10, 5, 2), status sent. Office books in line 0 qty 4 with a DN ref and a PO file. Result: GRN-0001, PO partial_received, received_at null.
- R02 Same request id again returns GRN-0001 with `repeat: true`. Still one GRN.
- R03 A request id reused for another PO is refused 22023 `request_reused`.
- R04 Line 0 qty 7 (4 + 7 > 10) is refused 55000 `over_received`. With accept_over it succeeds, and `over_delivery_accepted` is true.
- R05 Bad input: line 3 (no such line), a duplicate line in one call, qty 0, qty -1, qty 1.2345, qty "abc", an empty array, 51 elements, a future date, a date over a year ago, a DN ref of 101 characters, another PO's file, another company's email, a Graph attachment id with no email, a blank one, one of 1,025 characters. Each refused 22023 with its hint. Nothing written.
- R05a Track C's Graph attachment id (text, not a uuid, e.g. `AAMkAGI2THVSAAA=`) with this company's email: the GRN keeps inbound_email_id and graph_attachment_id exactly as given. One of 1,024 characters is accepted.
- R06 Book in lines 1 and 2 in full. PO becomes received, received_at is set.
- R07 A received PO is refused 55000 `not_receivable`, and so are draft and cancelled POs.
- R08 In full: a new 2-line PO, line 0 already part-booked. `receive_purchase_order_in_full` books in only what is outstanding, in one GRN, and the PO becomes received.
- R09 In full on a legacy lump-sum PO (items `[]`) makes a GRN with no lines, and the PO becomes received.
- R10 Two sessions booking in at the same time get GRN-0002 and GRN-0003. No duplicate number.
- R11 An existing purchase_orders audit row is written for each status change (the existing trigger), and purchase_order_issue_lock lets the change through.

### Void
- V01 Void the latest GRN with a reason. The PO goes back to the status before it, and received_at is cleared if the GRN had made it received.
- V02 Voiding an older GRN is refused 55000 `not_latest`. Voiding twice is refused `already_voided`.
- V03 After a direct status change to cancelled, void is refused 55000 `po_changed`.
- V04 A reason under 3 or over 500 characters is refused 22023 `bad_reason`.
- V05 Received quantities ignore voided GRNs (book in again after a void succeeds).

### Append-only
- G01 Direct INSERT, UPDATE, DELETE or TRUNCATE by authenticated on both tables is refused (no grant).
- G02 An owner UPDATE of grn_no, qty or a cleared void is refused 42501 `append_only`. Owner delete of a line is allowed only for non-API roles.
- G03 Deleting the PO file named by a GRN sets supplier_dn_attachment_id to null, and the guard allows it.
- G04 Deleting the email named by a GRN empties inbound_email_id AND graph_attachment_id together (the guard clears the Graph id; the table rule `goods_receipts_attachment_with_email` holds). GRN numbering: with GRN-9999 present the next is GRN-10000.
- B02 With the storage schema present, the p196 rollback drops the three storage policies before filed_documents (no CASCADE), then the empty bucket.
- G04 Audit rows (`goods_in.receive`, `goods_in.receive_in_full`, `goods_in.void`) hold ids, numbers, states and quantities only. No DN ref and no reason.

### Rollback
- B01 Rollback with GRNs present is refused (P0001), and nothing changes.
- B02 After the synthetic rows are removed, the rollback runs. The fingerprint equals the pre-state, and a second rollback is a no-op.
- B03 Re-apply after the rollback is clean. Then a final rollback leaves the scratch database as found.
