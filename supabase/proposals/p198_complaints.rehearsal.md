# p198 rehearsal record (customer complaints and returns)

Status: **NOT YET REHEARSED on a hosted scratch project.** Written 7 Dec 2026, revised the same day to bring in Track F's fields and RPC-only writes. It is not applied anywhere hosted, production (quoteflow-prod) is untouched, and no company switch is turned on. It does not depend on p196 or #790.

## What p198 does
See the header of `p198_complaints.sql`. In short:

**The `complaints` table.** One row is one complaint or return. It holds:
- links to a customer, a job, an invoice and a delivery note (each must be the same company)
- a status and a description
- the customer's e-mail
- the quantity affected (0 or more) and whether a return is wanted
- the NCR raised for it, with who raised it and when
- the inbox e-mail it came from (`inbound_email_id`, the e-mail's uuid; at most one complaint per e-mail)
- the request id it was made with (unique per company)
- once closed: when, who and a closing note

**Writes go through functions only.** The browser can select and nothing more. Each write function checks the caller: admin or office, the second sign-in step where the company requires it, not a read-only support session, and the switch on.
- `create_complaint`: a repeat request id returns the first complaint, and so does the same inbox e-mail again. A race on either is caught.
- `update_complaint`
- `set_complaint_status` (open, investigating or resolved)
- `close_complaint` (with a note)
- `reopen_complaint` (admin only)
- `raise_complaint_ncr`: the row is locked and the request id goes to 117's `report_job_problem`, so two clicks or a retry make one NCR.

**Files.** `document_attachments` (067) gains a third parent, `complaint_id`, with its own folder `<company>/complaints/<id>/`. A closed complaint's files can't be removed, and 067's row audit records every add and remove. 067's own policies are not changed. No e-mail attachment is referenced by a uuid: Graph's ids are text, and files reach a complaint only as attachment rows.

**The switch.** Everything sits behind the company switch `complaints:on`, checked in the database as p165 and p180 check theirs. Reads are not gated: what exists stays visible.

## Proof so far
`tests/db/complaints-198.test.ts` runs in CI's `npm run test:db` on the disposable stack. Everything runs in one transaction that is rolled back, so nothing is left behind. It covers:
- **Guard:** it refuses on a database without 117, changing nothing.
- **Switch off:** `create_complaint` is refused (42501, `switch_off`).
- **Create:**
  - With the switch on, an office user creates a complaint linked to their customer, job, invoice and delivery note, with a quantity and return wanted.
  - The same request id returns the same complaint. A used request id with a different description is refused.
  - A link to another company's job or delivery note is refused, and so is a negative quantity.
- **E-mail:** "New complaint from this email" stores the inbox e-mail's id, and asked twice it returns the same complaint. Another company's e-mail is refused.
- **No direct writes:** an office user can't insert, update or delete the table directly. Workshop and viewer can't read it or call the functions.
- **Close and reopen:**
  - Close needs a note (3 to 1000 characters) and sets when and who.
  - A closed complaint can't change status or links.
  - Office can't reopen. Admin can, and the status goes back to investigating or open.
- **Raise NCR:**
  - It needs a job.
  - It makes one `job_problems` row (reason quality), links it, records who and when, and moves the status to investigating.
  - Asked again, it returns the same id, and so does the same request id.
- **Files:** a complaint's file row is accepted in its own folder and refused in another complaint's folder. Once the complaint is closed its files can't be removed; after an admin reopens it they can. 067's delivery-note rows still work.
- **Rollback:** it works twice, and a re-apply succeeds.

`tests/unit/complaints-sql-198.test.ts` pins the text: grants, the switch check, the no-delete rule, the functions and their grants, 067's untouched policies, the rollback and the registration.

This branch's author has no local Postgres, so neither test has been run here. CI's `test:db` runs it now that #791 has the `ready` label.

## Still to do before Rhys applies it
1. Rehearse on the scratch project only, never production, the same way p177 to p182 were rehearsed:
   1. Apply.
   2. Run the DB-test matrix with synthetic companies `ZZ P198 A/B`.
   3. Check idempotence and the guard refusal.
   4. Roll back, then re-apply.
   5. Clean up.
2. On the scratch project, upload a real file to the complaints folder through Storage as an office user. Then check that 067's restrictive policy refuses removing it while its row exists.
3. Apply to production only with a separate yes from Rhys, after 031, 034, 067 and 117, which are all on production. Until then the Complaints page says the database update isn't applied yet, and nothing else changes.
