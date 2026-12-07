# p194 rehearsal record (supplier quotes)

## Status: NOT YET REHEARSED. Plan only. Not applied to production or to any hosted project.

- Why not yet: a scratch rehearsal needs Rhys's "migration allowed" for this proposal and the scratch database only, as p177 had. Source pins: `tests/unit/supplier-quotes-sql-194.test.ts`.
- Contract proof (local only): `node scripts/test-supplier-side-proposals.mjs` applies the stub fixture, then p191, p196, p192, p193 and p194 unchanged, and runs `tests/postgres/supplier-side.test.mjs`. The result is recorded in the PR. It is not the scratch rehearsal.
- Where: the scratch project only (tolra-scratch). Needs p196 applied there first.
- Method: as p191's (own exception block per case, simulated sessions, synthetic ids `00000000-0000-4000-8000-0000000194xx`, names `ZZ P194 ...`; cleanup removes only those ids).

## Cases to run (each must PASS)
### Apply
- A01 Apply runs without error. 2 tables, 2 policies, 7 functions (4 for the browser), 13 table triggers.
- A02 Fingerprint of purchase_orders, suppliers, jobs, filed_documents is equal before and after. No p194 function writes purchase_orders.

### Switch and who
- S01 Switch off: office record refused 42501 `switch_off`. Then `supplier-quotes:on` is added to the test company's hidden_nav.
- S02 Workshop, viewer, anon, read-only support and aal1 admin (second step required) are refused 42501 on all four functions. Another company's admin gets P0002.
- S03 Admin and office read quotes and lines. Workshop and viewer read 0. Office with purchase-orders hidden reads 0.

### Record, choose, link, withdraw
- R01 Two quotes for the need "25mm EN8 bar x 3m" from two suppliers, each with 2 lines, lead times 5 and 10 days. Both open; line nets are qty x price to the penny.
- R02 Same request id returns the same quote (`repeat: true`); a reused request id for another need `request_reused`.
- R03 Refusals: no supplier `bad_supplier`; another company's supplier `bad_supplier`; 101-character ref `bad_ref`; empty need `bad_need`; a quote date next month or valid-until before it `bad_date`; lead time 400 `bad_lead_time`; another company's job `bad_job` or PO `bad_po`; no lines or 51 lines `bad_lines`; qty 0 `bad_qty`; price "x" `bad_price`; a filed document of kind complaint `bad_file`; another company's email `bad_email`; a Graph attachment id without its email, blank, or of 1,025 characters `bad_attachment`.
- R03a A quote from the email: this company's email and Track C's Graph attachment id (text, not a uuid, e.g. `AAMkAGI2THVSAAA+b/c=`). The quote keeps inbound_email_id and graph_attachment_id exactly as given. Deleting that email empties inbound_email_id and graph_attachment_id together.
- C01 Choose quote 1: chosen. Choosing it again is a repeat. Choosing a withdrawn quote `wrong_state`.
- C02 A draft PO is saved by today's path; link_supplier_quote_po(quote 1, PO) sets chosen_po_id; the same PO again is a repeat; another PO `wrong_state`; a cancelled PO `bad_po`.
- C03 Link a PO to the open quote 2: it becomes chosen with the PO in one step.
- C04 Withdraw needs a reason; a quote with its PO can't be withdrawn (`wrong_state`).
- C05 Deleting the draft PO empties chosen_po_id only; the quote stays chosen and can then be withdrawn or linked again.
- C06 A direct UPDATE or DELETE by authenticated is refused; an owner UPDATE of the need, supplier or lines is refused `append_only`.
- C07 Audit rows carry ids and states, never prices, refs or names.

### Rollback
- B01 Rollback refuses while a quote exists. After the scratch rows are removed by the owner, it removes all 9 objects, runs twice, and p194 re-applies.
