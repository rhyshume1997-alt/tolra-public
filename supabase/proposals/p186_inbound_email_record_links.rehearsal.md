# p186 rehearsal record (an e-mail linked to any record)

Status: **NOT YET REHEARSED on a hosted scratch project.** Written 7 Dec 2026. Not applied anywhere hosted; production (quoteflow-prod) untouched. No company switch turned on.

## What p186 does
See the header of `p186_inbound_email_record_links.sql`. In short:
- One table, `inbound_email_record_links`, links an inbound e-mail to any record: RFQ, quote, invoice, credit note, purchase order, job, NCR, sales order, delivery note, customer or supplier.
- A person links and unlinks with `link_inbound_email_record` / `unlink_inbound_email_record`. Admin or office only, second step first, support refused, the record's section not hidden, behind `inbox-flow:on`, audited.
- The server can only *suggest* a link (`suggest_inbound_email_record`, service role); it never changes a person's link, and nothing acts on a suggestion.
- No browser role can write the table directly.

## Proof so far
- `tests/db/inbound-email-record-links-186.test.ts` runs in CI's `npm run test:db` on the disposable stack, in one rolled-back transaction (p184 applied first). It covers:
  - switch off: refused;
  - a person links an e-mail to a job and an NCR; linking twice keeps one row; a suggestion becomes manual when a person links it;
  - another company's record or e-mail is refused, and a link can't point across companies;
  - a hidden section is refused;
  - unlink removes only that company's link;
  - the server's suggestion never overwrites a manual link;
  - the browser roles can't write the table or run the server functions;
  - rollback twice, then re-apply.
- `tests/unit/inbound-email-record-links-sql-186.test.ts` pins the text: grants, the fixed record list, the switch check, the rollback and the registration.

## Still to do before Rhys applies it
1. A scratch rehearsal on the scratch project only (never production): apply after p184, the DB-test matrix with synthetic companies `ZZ P186 A/B`, idempotence, rollback, re-apply, cleanup.
2. Production only with a separate yes from Rhys, after p184.
