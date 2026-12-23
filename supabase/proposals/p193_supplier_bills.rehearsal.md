# p193 rehearsal record (supplier bills and credit notes)

## Status: NOT YET REHEARSED. Plan only. Not applied to production or to any hosted project.

- Why not yet: a scratch rehearsal needs Rhys's "migration allowed" for this proposal and the scratch database only, as p177 had. Source pins: `tests/unit/supplier-bills-sql-193.test.ts`. The match rules are also pinned in `tests/unit/supplier-bills.test.ts` (the TypeScript copy, `lib/supplier-bills/match.ts`).
- Contract proof (local only): `node scripts/test-supplier-side-proposals.mjs` applies the stub fixture, then p191, p196, p192 and p193 unchanged, and runs `tests/postgres/supplier-side.test.mjs`, including the SQL flags compared case by case with the TypeScript ones. The result is recorded in the PR. It is not the scratch rehearsal.
- Where: the scratch project only (tolra-scratch). Needs p191 and p196 applied there first.
- Method: as p191's (own exception block per case, simulated sessions, synthetic ids `00000000-0000-4000-8000-0000000193xx`, names `ZZ P193 ...`; cleanup removes only those ids).

## Cases to run (each must PASS)
### Apply
- A01 Apply runs without error. 2 tables, 2 policies, 10 functions (5 for the browser: enter, approve, reject, void, void_with_credits), 15 table triggers (one is on goods_receipts).
- A02 Fingerprint of purchase_orders, suppliers, goods_receipts, goods_receipt_lines, filed_documents, document_attachments is equal before and after.

### Switch and who
- S01 Switch off: office enter refused 42501 `switch_off`. Then `supplier-bills:on` is added to the test company's hidden_nav.
- S02 Workshop, viewer, anon, read-only support and aal1 admin (second step required) are refused 42501 on all five browser functions. Another company's admin gets P0002 on approve, reject and void.
- S03 Admin and office read bills and lines. Workshop and viewer read 0. Office with purchase-orders hidden reads 0.

### Enter
- E01 PO: line 0 Bar qty 10 at 4.00, line 1 Hex qty 5 at 2.00, VAT on at 20%. 6 of line 0 booked in (p191). A bill for line 0 qty 6 at 4.00, net 24.00, VAT 4.80, total 28.80: flags none.
- E02 Same request id returns the same bill with `repeat: true`. The same supplier ref again (any case) is refused 23505 `duplicate_ref`. After that bill is rejected, the ref can be entered again.
- E03 Refusals: kind "invoice" `bad_kind`; no supplier `bad_supplier`; another company's supplier id `bad_supplier`; 101-character ref `bad_ref`; bill date next year `bad_date`; due before bill date `bad_date`; net 1.234 `bad_amount`; total not net + VAT `bad_total`; draft PO `bad_po`; line 7 `bad_line`; line 0 twice `bad_line`; a line on a bill with no PO naming po_line `bad_line`; qty 0 `bad_qty`; price "abc" `bad_price`; a filed document of kind complaint `bad_file`; another PO's file `bad_attachment`; another company's email `bad_email`; an email attachment id without its email, or of 1,025 characters, `bad_attachment`; a credit naming a bill of another supplier `bad_credit_link`; a credit naming a bill but on another PO `bad_credit_link`; a bill naming a bill `bad_credit_link`.
- E03a A bill from the email: this company's email and Track C's Graph attachment id (text, not a uuid, e.g. `AAMkAGI2THVSAAA+b/c=`). The bill keeps inbound_email_id and graph_attachment_id exactly as given. Deleting that email empties inbound_email_id and graph_attachment_id together.
- E04 Flags: no PO `no_po`; no lines on a PO `no_line_match`; a line with no PO line (carriage) `not_on_po`; line 1 (nothing booked in) `no_receipt`; line 0 qty 7 (6 booked in) `qty_over_received`; price 4.05 (over 1%) `price_differs`, 4.04 none; a 1,000-off line at 100.50 (0.5%, but £500 on the line) `price_differs`; no lines, net 50.51 on the 50.00 PO `over_po_total`; net 25.00 with lines of 24.00 `total_differs`; VAT 4.82 on one line `vat_differs`, 4.81 none; no lines and VAT 6.00 on 24.00 `vat_differs`; VAT off on the PO and VAT 0.00: none; a credit note for more than is left on its bill `over_credited` (net, VAT or total each: VAT 3.81 when 3.80 VAT is left is flagged); a credit note giving back more qty on a PO line than is billed on it (100 against 4 billed, or a line never billed) `over_credited`, all 4 back none.
- E04a Neon's round: a VAT-off PO, 6 @ 4.00 plus 1.00 carriage not on the PO, VAT 500.00: `not_on_po`, `vat_differs`. Every line not on the PO: `no_line_match`, `not_on_po`. A lump-sum PO (items '[]', total_value 100.00, VAT on): no lines, net 50.00 VAT 10.00 `no_line_match` only; net 101.01 adds `over_po_total`; VAT 12.00 adds `vat_differs`. The TypeScript flags equal these each time.
- E04d A credit note naming neither a PO nor a bill: flag `no_po`; approve with no reason refused `needs_reason`; with a reason approved, `approved_anyway` true, the reason stored in `approve_reason` and the audit row carrying only ids, states and flags. A credit naming a PO, a bill, or both: no flag, approve with no reason as before. Bills unchanged. The TypeScript flags (`lib/supplier-bills/match.ts`) equal these.
- E04b A credit note on a PO with no lines and no named bill: 500.00 on a PO with 49.00 approved `over_credited`; 19.00 none. Billed is read as at least zero when checking a bill's qty.
- E04c The same request id with other figures, another PO or another kind is refused 22023 `request_reused`; the same press again returns the same bill.
- E05 Line nets are qty x price to the penny (0.333 x 3.0001 = 1.00).

### Approve, reject, void
- P01 Approve a bill with no blocking flag: approved, approve_reason empty, approved_flags as worked out now.
- P02 Approve a bill with `price_differs` and no reason: refused 22023 `needs_reason`. With a reason: approved, approved_anyway true, reason stored.
- P02c A bill with no PO: approve with no reason is refused `needs_reason` for admin and office; with a reason it is approved anyway.
- P02a Approve a bill with no lines: no reason `needs_reason`; a reason without the tick `needs_line_match_confirm`; reason and tick: approved.
- P02b With 24.00 approved on the 50.00 PO, a 30.00 bill is `over_po_total`; after a 5.00 credit note on the first bill is approved, it is not.
- P03 A second bill for the same 6 booked in: at approval `qty_over_received` (the first approved bill took them).
- P04 Reject needs a reason; only an entered bill can be approved or rejected (`wrong_state`).
- P05 Void an approved bill with a reason; void twice `wrong_state`; void a bill a live credit names `has_credits`; reject an entered bill an approved credit names `has_credits`.
- P05a After an approved credit note gives back 2 of 6 billed on line 0, a bill for 2 more is not `qty_over_received`.
- P06 A direct UPDATE or DELETE by authenticated is refused; an owner UPDATE of the net, ref, lines or flags is refused `append_only`; deleting the filed document empties the link only.
- P06a A goods receipt whose goods an approved bill relies on can't be voided: `bills_matched`, by the function and by a direct owner UPDATE; after that bill is voided the receipt voids. Voiding an approved credit note that would put net billed above received on a line it gave back is refused `credit_needed` (receipts 4 and 2, bill 6, credit 2, the 2 receipt voided: voiding the credit is refused until the goods are booked in; the credited bill can't be voided while the credit note is live). An entered (not yet approved) bill does not block; its approve then shows `no_receipt`.
- P07 Audit rows carry ids, states and flags, never amounts, refs or supplier names.

### Rollback
- B01 Rollback refuses while a bill exists. After the scratch rows are removed by the owner, it removes all 12 objects (2 tables and 10 functions) and the goods receipt trigger, runs twice, and p193 re-applies. p196's rollback refuses while p193 is installed, even empty, naming p193 (hint `rollback_p193_first`).

## Local contract rehearsal after the credit-note `no_po` change (disposable PostgreSQL 16, stub fixture, NOT the scratch project)
- Run on fresh databases with the real text of the prerequisite helper functions and stubbed tables (`docs/release/SUPPLIER_SQL_FIXES_EVIDENCE.md` has every command and output line). Not a substitute for the scratch rehearsal above.
- Behaviour: the 46 cases of the earlier harness pass unchanged; 23 new cases pass (unreferenced credit flagged and refused without a reason, approved with one and audited; linked credits and ordinary bills unchanged); 13 direct flag calls compared old function v new: only the three "no PO and no bill" credit rows differ.
- Second apply leaves the full object inventory (function source hashes, ACLs, triggers, policies, constraints, indexes) identical.
- Concurrency (2 to 3 simultaneous sessions): two approvals of one bill, 10 of 10 trials exactly one winner and one audit row; approve v void, 70 trials, no deadlock, final state void every time; approve v voiding the goods receipt, 20 of 20 safe; concurrent goods receipts distinct numbers; a rollback while another session holds an uncommitted bill fails on the 5 s lock timeout and changes nothing (a shorter hold: the rollback waits, then refuses because the bill committed).
- Known stub limit: one p191 case (G09, a direct UPDATE of purchase_orders by office) fails on the stub only, because the stub grants that table; it was recorded in the earlier harness too and says nothing about production.
