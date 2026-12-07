# p187 rehearsal record (inbound e-mail attachments kept in Tolra)

Status: **NOT YET REHEARSED on a hosted scratch project.** Written 7 Dec 2026. Not applied anywhere hosted; production (quoteflow-prod) untouched. No company switch turned on.

## What p187 does
See the header of `p187_inbound_email_attachments.sql`. In short:
- A table, `inbound_email_attachments`, lists the attachments Tolra has kept for a stored inbox e-mail.
- A private bucket, `inbound-email-attachments`, holds the files (30 MB each, any type, so STEP files are kept too).
- Admin and office read their own company's rows and files. Support sessions can't. The browser can't write either: only the server does, after it has fetched the file from Microsoft for a signed-in admin or office person.

## Until it is applied
The app (PR 6, `lib/rfq-intake/attachments-server.ts`) reads every attachment live from Microsoft 365 when someone clicks Attachments, Open or Attach. Its copy step finds no table and keeps nothing. Nothing fails.

## Proof so far
- `tests/db/inbound-email-attachments-187.test.ts` runs in CI's `npm run test:db` on the disposable stack, inside one transaction that is rolled back. It covers:
  - The guard: refuses without 031.
  - Apply twice.
  - The server (service role) can write a row; the browser roles can't insert, update or delete.
  - Office reads its own company's rows; another company's office, a workshop user and a support session read nothing.
  - The same-company trigger refuses a row pointing at another company's e-mail.
  - A path outside the company's folder and a second row for the same attachment are refused.
  - The bucket is private with its four rules.
  - Rollback twice, then re-apply.
- `tests/unit/inbound-email-attachments-sql-187.test.ts` pins the text: one transaction, guard, grants, the single read policy, the restrictive bucket rules, the rollback and the registration.

## Still to do before Rhys applies it
1. A scratch rehearsal on the scratch project only (never production), the same way p177 to p182 were rehearsed. Steps: apply, the DB-test matrix with synthetic companies `ZZ P187 A/B`, an upload by the service role and a signed URL read as office, idempotence, rollback, re-apply, cleanup (empty the bucket through the Storage API, then delete it).
2. Check that the hosted Storage service accepts `allowed_mime_types = NULL` (any type) for this bucket, as it does for buckets created in the dashboard.
3. Production only with a separate yes from Rhys. It applies after 015 and 031, which are both on production.
