# p203 rehearsal record (unlink an e-mail from a quote or purchase order)

Status: **APPLIED TO PRODUCTION.** Applied to production on 24 Dec 2026, with the owner's yes, in one transaction that also checked each function's body against this file. Straight after, every other function in the public and audit schemas was the same as before, as were all customers, invoices and payments, and a caller with no company was refused. Still **NOT YET REHEARSED on a hosted scratch project.** The lines about it in release-plan.json and in the SQL file's header were written before it was applied.

## What p203 does
See the header of `p203_unlink_inbound_email.sql`. In short: one function that takes a wrongly linked inbox e-mail off its quote or purchase order. The e-mail stays in the inbox, the quote or order doesn't change, and nothing is sent.

## Proof so far (local, rolled back)
- `tests/db/unlink-inbound-email-203.test.ts`, on the disposable local stack, each test in one transaction that is rolled back:
  - only the link columns change; the quote and its customer PO number are identical before and after;
  - an e-mail with suggestions goes back to them and can be linked to the right quote;
  - a link that has already changed is left alone and reported as not changed, and a second press changes nothing;
  - the audit log has the person, the quote and the previous PO number;
  - refused: workshop, viewer, another company, a support session, a hidden section;
  - applied twice, rolled back twice, applied again.

## Not proved
- A real unlink on the hosted database: no e-mail was linked there when it was applied.
