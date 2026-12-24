# p202 rehearsal record (join two customer records with the same name)

Status: **APPLIED TO PRODUCTION.** Applied to production on 24 Dec 2026, with the owner's yes, in one transaction that also checked each function's body against this file. Straight after, every other function in the public and audit schemas was the same as before, as were all customers, invoices and payments, and a caller with no company was refused. Still **NOT YET REHEARSED on a hosted scratch project.** The lines about it in release-plan.json and in the SQL file's header were written before it was applied.

## What p202 does
See the header of `p202_join_duplicate_customer.sql`. In short: one function an admin runs to join two saved customers of the same name, and one line in `customers_in_use_guard` so that function can rename the record it retires. Renaming or deleting a used customer by hand stays refused. Documents, their customer names and their figures don't change.

## Proof so far (local, rolled back)
- `tests/db/join-duplicate-customer-202.test.ts`, on the disposable local stack, each test in one transaction that is rolled back:
  - orders, unsent delivery notes, e-mail matches and links, complaints, markup and a chasing pause move to the kept record;
  - only blank details are filled; the other record is renamed and archived; the other record's e-mail address is always taken off it and kept in the audit entry, so no later e-mail finds a "(joined)" record; it is carried over when the kept record has none, and an address different from the kept one finds no customer; the audit log has the person and the reason;
  - quotes, jobs, invoices and a sent delivery note are identical before and after;
  - refused with nothing changed: office, workshop, viewer, another company, a support session, a hidden section, no reason, different names, an archived keeper, a duplicate on a sent delivery note, a duplicate used by the customer portal;
  - applied twice, rolled back twice, applied again; both files refuse a guard they don't know.
- Markup (p176) is not on the local stack, so a table with the same columns stood in for it.

## Not proved
- Two people joining the same records at the same moment (the function locks both rows, in id order; not tested with two sessions).
- A real join on the hosted database: nobody has done one yet.

## Still worth doing, and undoing it
1. Rehearse on the scratch project: apply, join two made-up customers with different e-mail addresses, send in an e-mail from the old address and check that its RFQ is not made out to the "(joined)" name, rollback, apply again.
2. Before the first real join, take a backup.
3. Undo after a join is partial: an admin can unarchive the old record, but orders and notes already moved stay moved. The e-mail address taken off the old record is in the audit entry (`email_cleared`); the Activity page hides e-mail addresses, so read it from the audit log itself. The rollback file does not put it back.
