# p200 rehearsal record (Business Inbox)

Status: **NOT YET REHEARSED.** Written 8 Dec 2026. Not applied anywhere hosted; production untouched.

## What p200 does
See the header of `p200_business_inbox.sql`: hide / restore / reclassify on stored e-mails, company rules (hide or set kind) with safety limits in SQL,
and the server step the inbox poll calls after storing a message. Needs p184. Changes no existing function.

## Proof so far (local disposable stack only, not a hosted rehearsal)
- `tests/db/business-inbox-200.test.ts` applies p184 then p200 in one rolled-back transaction. See its header for what it covers.
- Results of the local run are in the commit message / hand-over of the change that added it.

## Still to do before Rhys applies it
1. A scratch-project rehearsal (never production): apply, the DB-test matrix with synthetic companies, idempotence (apply twice), refusal without p184,
   rollback, re-apply, cleanup. Record the date, project and result here.
2. Time the post-COMMIT index builds on a copy of production-sized data.
3. Production only with a separate yes from Rhys, after p184.
