# p192 rehearsal record (material certs)

## Status: NOT YET REHEARSED. Plan only. Not applied to production or to any hosted project.

- Why not yet: a scratch rehearsal needs Rhys's "migration allowed" for this proposal and the scratch database only, as p177 had. Source pins: `tests/unit/material-certs-sql-192.test.ts`.
- Contract proof (local only): `node scripts/test-supplier-side-proposals.mjs` (Docker, or `TOLRA_PG_BIN=<Postgres bin folder>`) applies the stub fixture, then p191, p196 and p192 unchanged, and runs `tests/postgres/supplier-side.test.mjs`. The result is recorded in the PR. It is not the scratch rehearsal: the fixture stubs the access helpers.
- Where: the scratch project only (tolra-scratch). Never production or any other hosted project.
- Method: as p191's (own exception block per case, simulated sessions, synthetic ids `00000000-0000-4000-8000-0000000192xx`, names `ZZ P192 ...`; cleanup removes only those ids).

## Cases to run (each must PASS)
### Apply
- A01 Apply runs without error. 1 table, 1 policy, 6 functions (3 for the browser), 8 table triggers.
- A02 Fingerprint of purchase_orders, jobs, document_attachments, job_files, inbound_emails is equal before and after. jobs.heat_cast_no and jobs.material_cert_no are never written by any p192 function.

### Switch and who
- S01 Switch off: office record refused 42501 `switch_off`. Then `material-certs:on` is added to the test company's hidden_nav.
- S02 Workshop, viewer, anon, read-only support and aal1 admin (second step required) are refused 42501 on all three functions. Another company's admin gets P0002.
- S03 Admin and office read the rows. Workshop and viewer read 0. Office with purchase-orders hidden reads 0.

### Record, confirm, remove
- R01 Office records a cert on line 1 of a sent PO, with the job, a PO file and a job cert file, suggestions "12345" / "A1234B" from file_name. State suggested, numbers empty.
- R02 Same request id returns the same row with `repeat: true`. A reused request id on another line is refused `request_reused`.
- R03 Refusals: draft or cancelled PO `po_not_issued`; line 7 `bad_line`; another company's job `bad_job`; no file `no_file`; another PO's file `bad_attachment`; a job file of kind drawing or of another job `bad_job_file`; another company's email `bad_email`; source "ai" `bad_source`. A Graph attachment id with no email, or of 1,025 characters, `bad_attachment`.
- R03a From the email alone: this company's email and Track C's Graph attachment id (text, not a uuid, e.g. `AAMkAGI2THVSAAA+b/c=`), no PO file. The cert is recorded and keeps inbound_email_id and graph_attachment_id exactly as given. Deleting that email empties inbound_email_id and graph_attachment_id together.
- R03b The same request id with another job or file is refused `request_reused` (a repeat is the same press).
- R04 A suggestion with characters outside the rule is stored as NULL (never refused: it is only a suggestion).
- C01 Confirm with changed numbers stores them; the audit row says matches_suggestion false. Confirming twice is refused `wrong_state`.
- C02 Confirm with both numbers empty `no_number`; with "12;DROP" `bad_number`.
- D01 Remove with a reason keeps the confirmed numbers; a short reason `bad_reason`; twice `wrong_state`.
- D02 A direct UPDATE or DELETE by authenticated is refused (no grant; the guard refuses even as owner on edits that are not a forward step).
- D03 Deleting the PO file sets po_attachment_id NULL and nothing else.

### Rollback
- B01 Rollback refuses while a row exists. After the scratch rows are removed by the owner, it removes all 7 objects, runs twice, and p192 re-applies.
