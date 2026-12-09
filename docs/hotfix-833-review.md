# Hotfix review notes: sender isolation (#833) + outgoing recipient switch on production

Base: production 488138c1. Branch: claude/sender-isolation-hotfix (draft PR #833). No database or SQL change. No deploy.

## Problem fixed by the added commit

On production the variable EMAIL_RECIPIENT_DOMAINS was ignored (checkInput only enforced it when VERCEL_ENV was "preview", providers did not check it),
so the owner could not switch business e-mail off. Now a deployment is restricted when VERCEL_ENV is "preview" OR the variable has any entry.
The value is an ALLOW list: "example.com" or "@example.com" allows a domain, "a@example.com" one address. A value such as
"outbound-off.invalid" (a domain nobody uses) therefore refuses every real recipient. Unset or blank on production: nothing changes.

## What changed (file:line)

- lib/email/recipient-policy.ts (new, copied unchanged from the release candidate): onRecipientAllowlist, recipientsRestricted, refusedRecipients.
- lib/email/send-company-email.ts:1 imports the policy; :97 re-exports onRecipientAllowlist (old local copy removed, same callers); :155 SENDING_SWITCHED_OFF;
  :171 checkInput now refuses with code recipient_refused via refusedRecipients (was: only VERCEL_ENV === "preview", message "This test site only sends to allowlisted addresses.").
- lib/email/providers/microsoft.ts:40 and lib/email/providers/resend.ts:20: last line of defence inside provider.send, returns { outcome: "failed", detail: "recipient_refused" } before any network call.
- lib/server/error-alert.ts:100: the direct Resend call for error alerts is skipped (reason "outbound-off") when an alert address is outside the list.
- lib/m365/route.ts:61: recipientAllowed uses the shared onRecipientAllowlist (also fixes "@domain" entries, which the old local copy treated as an address).
- lib/email/approve-draft.ts:62: checkInput recipient_refused returns 403 with SENDING_SWITCHED_OFF.

## Send paths and guards

| Path | Guard |
| --- | --- |
| sendCompanyEmail (funnel for documents, statements, reminders, timesheets, reopen notify, Xero invite link) | checkInput refusal (send-company-email.ts:171) before provider selection or ledger write; provider-level check as backstop |
| deps.provider supplied by a caller | still passes checkInput first, plus provider-level check |
| microsoftProvider.send | provider-level check (microsoft.ts:40) |
| resendProvider.send | provider-level check (resend.ts:20) |
| POST /api/email/send | sendCompanyEmail (403 recipient_refused) |
| POST /api/email/approve and approveDraft | checkInput in approve-draft.ts:61-62 (403 SENDING_SWITCHED_OFF), then sendCompanyEmail |
| POST /api/chase/approve, approveChaseDraft | sendCompanyEmail (403) |
| POST /api/send-job | checkInput at the route (403) before reserving, provider-level backstop |
| POST /api/email/statement, /api/reopen-requests/notify | sendCompanyEmail |
| resend-test-send (POST /api/integrations/resend/test-send) | checkInput inside resendTestSend (403 recipient_refused) |
| Scheduled reminders and timesheets (lib/email/schedules, crons) | sendCompanyEmail |
| Xero invite link/code (lib/integrations/invite-mail.ts) | link: sendCompanyEmail; code: checkInput then provider.send (provider check) |
| Customer portal sign-in code (lib/portal/mail.ts) | checkInput then Resend provider.send (provider check) |
| POST /api/mail/send, /api/mail/reply, /api/mail/forward (Microsoft Graph via lib/m365/graph.ts) | recipientAllowed (m365/route.ts:61) on every recipient before Graph is called; mail/reply checks the real Reply-To addresses |
| Error alerts (reportServerError: cron, report-error, alert-test, cron-skip) | refusedRecipients guard (error-alert.ts:100) |

Graph sendMail/reply/forward helpers in lib/m365/graph.ts are called only from the three /api/mail routes above (grep checked); the helpers themselves carry no
guard, as in the release candidate.

## Deliberately exempt

The three Supabase Auth mails are unchanged and NOT governed by EMAIL_RECIPIENT_DOMAINS: password reset (POST /api/auth/reset), the admin reset link
(/api/admin/users/reset-link), and the accountant "new login" invite (inviteUserByEmail in /api/integrations/accountant-invite/[token]). They are sent by
Supabase, outside Tolra's providers (a static test pins that they do not reference the policy). Their switch is in the Supabase project, not here.

## Tests

Ported from the release candidate: outbound-switch-off, outbound-off-paths-mail, outbound-off-paths-documents, outbound-off-paths-system, recipient-policy.
Changes made to them (candidate-only things absent from production):
- outbound-off-paths-documents: dropped credit_note, sales_order and complaint (document kinds that do not exist in production; POST /api/email/send answers 400 for them) from the kind lists; removed the `resendAllowed` dependency option (candidate-only; the production selection is EMAIL_RESEND_ORG_IDS).
- outbound-off-paths-system: removed the two accountant-invite send tests and their imports (lib/integrations/accountant-invite-mail.ts is candidate-only; in production that route sends nothing and returns a link).
Edited existing test: company-email.test.ts "production and local runs are not restricted by the list" asserted the old behaviour (variable ignored on production); it now asserts unset = unrestricted and list-set-on-production = restricted.
New: outbound-production-default.test.ts (production with the variable unset, blank or only commas: not restricted; checkInput, sendCompanyEmail and both providers still send).
Sanity: with lib/ changes stashed, the four outbound-off files fail (46 failed), so they guard the fix.
Sender-isolation tests of #833 (sender-isolation, b4-provider-selection, b4-email-wire-text, send-job, email-ready-workflows, wa-approval-ui-routes, wm-ms-isolation) still pass.

Commands: `npx vitest run <files>` (one process at a time), `npx tsc --noEmit -p .`. Results:
- Ported outbound files + recipient-policy: recipient-policy 4, outbound-switch-off 9, outbound-off-paths-mail 8, outbound-off-paths-documents 32, outbound-off-paths-system 17 (all pass); outbound-production-default 9 (pass).
- #833 sender-isolation group (12 files incl. company-email, send-job, sender-isolation, m365-routes, error-alert): 241 tests, all pass after the one company-email edit above.
- `npx tsc --noEmit -p .`: no errors.
- Full `npx vitest run tests/unit`, run once alone: 739 files passed, 10657 tests passed, 4 skipped, exit code 0; no "Errors" line in the summary.

## Production environment settings this hotfix expects (names only)

- EMAIL_RESEND_ORG_IDS: organisation id(s) allowed to use the platform Resend sender (no wildcard).
- EMAIL_RECIPIENT_DOMAINS: unset/blank = no restriction (today's behaviour); any entry = ONLY those domains/addresses can be written to (use an unused domain to switch business e-mail off).
- RESEND_API_KEY and EMAIL_FROM: the platform Resend key and verified sender, used only for companies named in EMAIL_RESEND_ORG_IDS (and the portal sign-in code, error alerts).
