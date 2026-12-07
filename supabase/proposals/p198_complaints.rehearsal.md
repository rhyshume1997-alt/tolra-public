# p198 rehearsal record (customer complaints and returns)

Status: **NOT YET REHEARSED on a hosted scratch project.** Written 7 Dec 2026. Not applied anywhere hosted; production (quoteflow-prod) untouched. No company switch turned on.

## What p198 does
See the header of `p198_complaints.sql`. In short:
- A new table, `complaints`: one complaint or return, linked to a customer, a job and an invoice. It has a status, a description, the customer's e-mail, the NCR raised for it and the inbox e-mail it came from.
- `raise_complaint_ncr` raises the NCR as a Problem (117) on the complaint's job. It links the Problem back to the complaint in the same step, and asking twice returns the same NCR.
- `document_attachments` (067) gains a third parent, `complaint_id`, with its own folder `<company>/complaints/<id>/`. 067's own policies are not changed.
- Everything is behind the company switch `complaints:on`, checked in the database as p165 and p180 check theirs. Reads are not gated: what exists stays visible.

## Proof so far
- `tests/db/complaints-198.test.ts` runs in CI's `npm run test:db` on the disposable stack. Everything is in one transaction that is rolled back, so nothing is left behind. It covers:
  - The guard refuses on a database without 117, changing nothing.
  - Switch off: an office user's insert is refused (42501, `switch_off`).
  - Switch on: an office user adds a complaint linked to their customer, job and invoice. A link to another company's job is refused.
  - Workshop and viewer can't read or add complaints, and nobody can delete one.
  - The source e-mail and the company can't be changed, and one e-mail makes at most one complaint.
  - Raise NCR needs a job. It makes one `job_problems` row (reason quality), links it, and moves the status to investigating. Asked again, it returns the same id.
  - A complaint's file row is accepted in its folder and refused in another complaint's folder. 067's delivery-note rows still work.
  - Rollback works twice, and a re-apply succeeds.
- `tests/unit/complaints-sql-198.test.ts` pins the text: grants, the switch check, the no-delete rule, 067's untouched policies, the rollback and the registration.
- Neither test has been run against a database from this branch's author's machine (there is no local Postgres there). CI's `test:db` runs once the PR has the `ready` label.

## Still to do before Rhys applies it
1. A scratch rehearsal on the scratch project only (never production), the same way p177 to p182 were rehearsed. Steps: apply, the DB-test matrix with synthetic companies `ZZ P198 A/B`, idempotence, guard refusal, rollback, re-apply, cleanup.
2. On the scratch project, upload a real file to the complaints folder through Storage as an office user. Then check that removing it while its row exists is refused by 067's restrictive policy.
3. Production only with a separate yes from Rhys. Apply after 031, 067 and 117, which are all on production. Until then the Complaints page says the database update is not applied yet, and nothing else changes.
