# p195 rehearsal record (customer complaints and returns)

## Status: NOT YET REHEARSED. Plan only. Not applied to production or to any hosted project.

- Why not yet: a scratch rehearsal needs Rhys's "migration allowed" for this proposal and the scratch database only, as p177 had. Source pins: `tests/unit/complaints-sql-195.test.ts`.
- Contract proof (local only): `node scripts/test-supplier-side-proposals.mjs` applies the stub fixture (with a shortened copy of 117's report_job_problem), then p191, p196, p192, p193, p194 and p195 unchanged, and runs `tests/postgres/supplier-side.test.mjs`. The result is recorded in the PR. It is not the scratch rehearsal; on scratch the real 117 is used.
- Where: the scratch project only (tolra-scratch). Needs 117 and p196 applied there first.
- Method: as p191's (own exception block per case, simulated sessions, synthetic ids `00000000-0000-4000-8000-0000000195xx`, names `ZZ P195 ...`; cleanup removes only those ids, the Problems they raised included).

## Cases to run (each must PASS)
### Apply
- A01 Apply runs without error. 1 table, 1 policy, 5 functions (3 for the browser), 10 table triggers.
- A02 Fingerprint of jobs, customers, invoices, delivery_notes, job_problems, filed_documents is equal before and after. No p195 function writes job_problems except through report_job_problem.

### Switch and who
- S01 Switch off: office record refused 42501 `switch_off`. Then `complaints:on` is added to the test company's hidden_nav.
- S02 Workshop, viewer, anon, read-only support and aal1 admin (second step required) are refused 42501 on all three functions. Another company's admin gets P0002 on raise and close.
- S03 Admin and office read complaints. Workshop and viewer read 0. Office with the jobs section hidden reads 0.

### Record
- R01 Customer "ZZ P195 Customer" with a job, an invoice and a delivery note naming that customer. A complaint on all three, "2 parts oversize on the bore", qty 2, return wanted: open.
- R02 Same request id returns the same complaint (`repeat: true`); a reused request id with other text `request_reused`.
- R03 Refusals: no customer `bad_customer`; another company's customer id `bad_customer`; a date next year `bad_date`; a job, invoice or delivery note of another customer (or company) `bad_job` / `bad_invoice` / `bad_delivery_note`; "x" as what is wrong `bad_what`; qty 0 or 1.2345 `bad_qty`; return wanted null `bad_return`; a filed document of kind supplier_bill `bad_file`; another company's email `bad_email`.
- R04 A record whose job, invoice or delivery note names no customer is accepted (matched only when the document says who).

### Raise NCR, close
- N01 Raise NCR: a job_problems row (reason quality, note "Customer complaint (return wanted): ...", 500 characters at most) on the job, by the office person, through report_job_problem; it shows in the NCR register. The complaint keeps its id.
- N02 Raise again: a repeat with the same Problem id; no second Problem.
- N03 A complaint with no job: raise without a job `needs_job`; with another customer's job `bad_job`; with the customer's job: the job is kept on the complaint and the Problem raised on it.
- N04 A complaint about job A, raised with job B: `bad_job`.
- N05 Close needs a note (3 to 500) `bad_reason`; closed once (`wrong_state` after); raise on a closed complaint with no NCR `wrong_state`.
- N06 Clearing the Problem is unchanged (resolve_job_problem); closing the complaint does not clear it.
- N07 A direct UPDATE or DELETE by authenticated is refused; an owner UPDATE of what is wrong, the customer or a second NCR is refused `append_only`.
- N08 Deleting the job empties job_id and (through the Problem's own cascade) ncr_problem_id; ncr_raised_at stays.
- N09 Audit rows carry ids, states and flags, never what is wrong, names or notes.

### Rollback
- B01 Rollback refuses while a complaint exists. After the scratch rows are removed by the owner, it removes all 6 objects, runs twice, and p195 re-applies. The Problems raised stay on their jobs.
