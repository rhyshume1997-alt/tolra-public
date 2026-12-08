# p188 rehearsal record (office may Reply and Forward from Tolra)

Status: **NOT YET REHEARSED on a hosted scratch project.** Written 7 Dec 2026. Not applied anywhere hosted; production (quoteflow-prod) untouched. No company switch turned on.

## What p188 does
See the header of `p188_office_mail_reply.sql`. In short:
- `reserve_mail_send` and `complete_mail_send` (031) let an office person reserve and record a **reply or forward** of a stored e-mail, as an admin already can.
- **Only while the company's switch `inbox-flow:on` is on:** office's reply/forward condition when **reserving** also needs `public.inbox_flow_on(<company>)`, from p184. Completing a row the person reserved needs no switch (so turning it off mid-send can't strand a sent e-mail as `sending`/`unknown`). An admin is unaffected by the switch.
- A new e-mail (`send`) stays admin only. Settling an "unknown" send (`resolve_mail_send`) stays admin only.
- Support sessions are refused for office, as in p178/p187.
- Everything else is 031's text with 033's second-step check kept first. The hourly limit (20 per person), the idempotency key and the per-company lock are unchanged and apply to office too.

## Prerequisites
- 031 and 033 (both on production).
- **p183 and p184 first** (Track A's inbox threading). p184 creates `public.inbox_flow_on(uuid)`. p188 refuses, changing nothing, when it is missing: "p188 needs p184 (public.inbox_flow_on) applied first".

## Until it is applied
With `inbox-flow:on`, the app (PR 5) shows Reply, Forward and Clarify's **Send** to office. With it off, none of these show and the routes refuse office. The server tries; the database refuses office with 42501 and the person is told "Only an admin can send from Tolra until the database update is applied. Use your mail app." Admins are unaffected. Nothing is sent.

## Proof so far
- `tests/db/office-mail-reply-188.test.ts` runs in CI's `npm run test:db` on the disposable stack, inside one transaction that is rolled back. It covers:
  - Apply twice.
  - Office reserves and completes a reply and a forward of its own company while its switch is on.
  - With the switch off, office is refused reserving a reply or a forward; a send office reserved earlier can still be completed; the admin is still allowed.
  - Without p184's `inbox_flow_on`, p188 refuses and changes nothing. The test creates p184's function text as it stands on `feat/inbox-threading-p184`; re-check it once p184 is on main.
  - Office is refused a new e-mail (`send`), and refused in a support session.
  - Workshop is refused every kind.
  - Office can't complete someone else's reservation, and can't settle an unknown one (`resolve_mail_send`).
  - Admin still reserves all three kinds.
  - Rollback twice: office refused again, admin still allowed; then re-apply.
- `tests/unit/office-mail-reply-sql-188.test.ts` pins the text: one transaction, the guard, the office condition on reply/forward only, the second-step check, the support condition, the rollback and the registration.

## Still to do before Rhys applies it
1. A scratch rehearsal on the scratch project only (never production), the same way p177 to p182 were rehearsed: apply, the DB-test matrix with synthetic companies `ZZ P188 A/B`, idempotence, rollback, re-apply, cleanup.
2. Production only with a separate yes from Rhys. It applies after 031 and 033 (both on production) and after p183 and p184.
