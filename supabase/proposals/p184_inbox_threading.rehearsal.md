# p184 rehearsal record (inbox threading and triage)

Status: **NOT YET REHEARSED on a hosted scratch project.** Written 7 Dec 2026. Not applied anywhere hosted; production (quoteflow-prod) untouched. No company switch turned on.

## What p184 does
See the header of `p184_inbox_threading.sql`. In short:
- Stored inbox messages get a kind, a sort status and their thread ids.
- Sent document e-mails get their ids and a "Not delivered" mark.
- `mailbox_record_inbound_v2` makes an RFQ only for a new customer request. Replies, bounces and auto-replies never become RFQs.
- Everything is behind the company switch `inbox-flow:on`, checked in the database as p165 and p180 check theirs.

## Proof so far
- `tests/db/inbox-threading-184.test.ts` runs in CI's `npm run test:db` on the disposable stack. Everything is in one transaction that is rolled back, so nothing is left behind. It covers:
  - Switch off: refused.
  - A new request becomes an RFQ named after the matching customer.
  - A message read twice is stored once.
  - A reply in a sent quote's thread is linked and makes no RFQ.
  - A bounce by In-Reply-To, and by the subject fallback, marks the sent e-mail not delivered.
  - A remittance reply is linked to its invoice.
  - Auto-replies and system mail are ignored; unsure mail goes to sort.
  - Another company's sent mail never matches.
  - The browser roles can't run the server functions.
  - `record_sent_ids` touches only its own company's row and never overwrites.
  - Rollback works twice, 127 still works afterwards, and two re-applies succeed.
- `tests/unit/inbox-threading-sql-184.test.ts` pins the text: grants, the switch check, the single RFQ insert, the guard columns, the rollback and the registration.

## Still to do before Rhys applies it
1. A scratch rehearsal on the scratch project only (never production), the same way p177 to p182 were rehearsed. Steps: apply, the DB-test matrix with synthetic companies `ZZ P184 A/B`, idempotence, guard refusal, rollback, re-apply, cleanup.
2. Check that the hosted `email_history` triggers (for example 120's drafted_by lock) don't interfere with the server's update of the six new columns.
3. Production only with a separate yes from Rhys. Apply after 031, 106, 125 and 127, which are all on production. Until then the app falls back to 127 by itself.
