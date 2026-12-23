# Outbound-off audit: every send path with EMAIL_RECIPIENT_DOMAINS = "outbound-off.invalid"

Condition under test: the deployment-wide outbound switch, env `EMAIL_RECIPIENT_DOMAINS` set to a domain that matches nobody. Method: the paths were
enumerated from the code (grep for `sendCompanyEmail`, `provider.send`, `emails.send(`, `/sendMail`, `resetPasswordForEmail`, `inviteUserByEmail`), not
assumed. Each path has a test that sets the env, calls the REAL handler or function with fake auth and database, and uses the real Microsoft Graph and
Resend providers over a counting fake `fetch` / fake Resend client (no real mail can leave). Each asserts a refusal, zero provider calls, and no state that
says "sent" (no `complete_*` ledger call, drafts stay `drafted`, no `sent`/`accepted` in the body).

How the switch works: `lib/email/recipient-policy.ts` (`recipientsRestricted` true when the env has any entry; `refusedRecipients`). Three layers:
1. `checkInput` (`lib/email/send-company-email.ts:194`) refuses before provider selection, ledger reservation or draft. Every path through `sendCompanyEmail` hits it.
2. Both providers refuse again inside `send` (`lib/email/providers/microsoft.ts:43`, `lib/email/providers/resend.ts:20`), so a path that forgot layer 1 still sends nothing.
3. The mailbox routes (compose/reply/forward) use their own gate, `recipientAllowed` (`lib/m365/route.ts:84`), before `reserve_mail_send` and before Graph.

Test files: `M` = `tests/unit/outbound-off-paths-mail.test.ts`, `D` = `tests/unit/outbound-off-paths-documents.test.ts`, `S` = `tests/unit/outbound-off-paths-system.test.ts`.

## Results table

| # | Path | file:line | Guard that refuses | Test | Result |
|---|------|-----------|--------------------|------|--------|
| 1 | Compose new mail, `POST /api/mail/send` | `app/api/mail/send/route.ts:23` -> `lib/m365/graph.ts:239` | `recipientAllowed` (`lib/m365/route.ts:84`) | M "compose new mail" | Refused 403 "Recipient not allowed"; no Graph call; `reserve_mail_send` not called |
| 2 | Reply, `POST /api/mail/reply` | `app/api/mail/reply/route.ts:79` -> `graph.ts replyToMessage` | `allRecipientsAllowed` (`lib/m365/route.ts:101`) | M "reply" | Refused 403; only a GET of the sender's address; nothing reserved |
| 3 | Forward, `POST /api/mail/forward` | `app/api/mail/forward/route.ts:27` -> `graph.ts forwardMessage` | `allRecipientsAllowed` | M "forward" | Refused 403; no Graph forward; nothing reserved |
| 4 | Document send (quote, invoice, PO, delivery note, credit note, sales order, complaint), `POST /api/email/send` | `app/api/email/send/route.ts:172` | `checkInput` (`send-company-email.ts:194`), then provider guards | D "document send" (7 kinds x Microsoft and Resend) | Refused 403 `recipient_refused`; 0 provider calls; `reserve_company_email` not called |
| 5 | Job e-mail, `POST /api/send-job` | `app/api/send-job/route.ts:63` (provider call at :102) | `checkInput` direct | D "job e-mail" (Microsoft, Resend) | Refused 403; `reserve_job_email` not called; 0 provider calls |
| 6 | Customer statement (draft only), `POST /api/email/statement` | `app/api/email/statement/route.ts:20` | `checkInput` via `sendCompanyEmail` | D "statement" | Refused (502); no draft saved; no provider call (see note N3) |
| 7 | Reopen sign-off notice to admins, `POST /api/reopen-requests/notify` | `app/api/reopen-requests/notify/route.ts:60` | `checkInput` via `sendCompanyEmail` | D "reopen notice" (Microsoft, Resend) | `{emailed:false, reason:"recipient_refused"}`; 0 provider calls |
| 8 | Approval-queue send, `POST /api/email/approve` -> `approveDraft` | `app/api/email/approve/route.ts:23`; `lib/email/approve-draft.ts:114` (send at :152) | `checkInput` (approve-draft:114), then `sendCompanyEmail` | D "approval queue" (lib x2 providers, route) | Refused 400; draft stays `drafted`; 0 provider calls (misleading text, see M1) |
| 9 | Chase approve, `POST /api/chase/approve` -> `approveChaseDraft` | `app/api/chase/approve/route.ts:48`; `lib/email/chase/approve.ts:169` | `sendCompanyEmail` `checkInput` | D "chase approve" (lib x2 providers, route) | Refused 403; claim settled back to `drafted`; `chase_record_sent` not called |
| 10 | Admin "send failed message with Resend" override (`provider:"resend"` on 8 and 9) | `approve-draft.ts:134`, `chase/approve.ts:152` | `sendCompanyEmail` `checkInput` + Resend provider guard | D "sendCompanyEmail itself" + provider last-line test | Refused; the override picks a provider but cannot bypass the guard |
| 11 | Funnel: `sendCompanyEmail` for every kind (quote, invoice, PO, DN, RFQ, job, invoice_reminder, sales_order, statement, complaint, credit_note, alert, timesheet), incl. caller-supplied `deps.provider` | `send-company-email.ts:239-286` | `checkInput` :194 | D "sendCompanyEmail itself" | `recipient_refused`; no selection, ledger or provider call |
| 12 | Provider last line of defence (a path that forgot `checkInput`) | `providers/microsoft.ts:43`, `providers/resend.ts:20` | `refusedRecipients` in `send` | D "last line of defence" | `{outcome:"failed", detail:"recipient_refused"}`; 0 fetch / client calls |
| 13 | Xero connect link e-mail, `POST /api/integrations/invite` | `app/api/integrations/invite/route.ts:63`; `lib/integrations/invite-mail.ts:31` | `checkInput` via `sendCompanyEmail` | S "invitations" (Microsoft, Resend, route) | Route 502, invite revoked again, no `sent` field; 0 provider calls (see M2) |
| 14 | Xero connect code e-mail (public), `POST /api/integrations/invite/[ref]` action=send | `app/api/integrations/invite/[ref]/route.ts:57`; `invite-mail.ts:47,56` | `checkInput` (invite-mail:47) | S "invitations" (Microsoft, Resend, route) | 503 `mail_failed`; 0 provider calls |
| 15 | Accountant invite e-mail, `POST /api/integrations/accountant-invite` (send:true) | `app/api/integrations/accountant-invite/route.ts:65`; `lib/integrations/accountant-invite-mail.ts:35,38` | `checkInput` (accountant-invite-mail:35) | S "invitations" | 201 with `sent:false`, `sendProblem`; Resend never called |
| 16 | Scheduled timesheet e-mails (cron `email-schedules`, `daily`) | `lib/email/schedules/timesheet.ts:172`; wired at `schedules/live.ts:24` | `checkInput` via `sendCompanyEmail` | S "scheduled timesheet e-mails" (Microsoft, Resend) | `failed:1`, error names `recipient_refused`; 0 provider calls; `timesheet_sends` not written |
| 17 | Invoice-reminder and quote-follow-up schedules | `lib/email/schedules/reminders.ts`, `lib/email/quote-followup/run.ts` | n/a: they only DRAFT (`chase_create_draft`); no provider code path (grep) | static (inventory test in S) | Not a send path; sending happens only through 9 / 8 |
| 18 | Customer portal sign-in mail | `lib/portal/mail.ts:35,37` (caller `lib/portal/server.ts:92`) | `checkInput` (mail.ts:35) | S "customer portal sign-in mail" | Returns `false`; Resend client never called (see M3) |
| 19 | Resend test e-mail, `POST /api/integrations/resend/test-send` | `app/api/integrations/resend/test-send/route.ts:26`; `lib/email/resend-test-send.ts:53,66` | `checkInput` (resend-test-send:53) | S "test-send routes" (route and lib) | 403 `recipient_refused`; Resend never called; no audit row written |
| 20 | Microsoft test, `POST /api/integrations/microsoft/test` | `app/api/integrations/microsoft/test/route.ts` -> `connect.ts testMicrosoft` | Not a send path: GET `/me` only | S "microsoft/test is read only" (fetch methods all GET; source has no send code) | Read only, unaffected by the switch |
| 21 | Xero "send" / after-issue (`app/api/integrations/xero/send`, `after-issue`, `sweep`) | `lib/integrations/sweep.ts:29` | Not e-mail: pushes documents to the Xero API (no `/Email` call in `lib/integrations/xero`) | static grep | Not a mail path |
| 22 | Inbound: `POST /api/mail/poll`, `listMyInbox`, `app/api/cron/mail-poll`, `mail/check`, `mail/status`, `mail/resolve`, `GET /api/mail/replied` | `app/api/mail/poll/route.ts`, `lib/integrations/microsoft/inbox.ts:67` | none needed: GET only | M "inbound reading is unaffected" (3 tests) | Poll returns 200 and reads from Graph with the switch set; all calls are GET; sources contain no send function |
| 23 | Error-alert e-mail to the operator | `lib/server/error-alert.ts:118` | **None** | S "GAP-1" | **NOT refused** (see G1) |
| 24 | Password reset, `POST /api/auth/reset` | `app/api/auth/reset/route.ts:51` | **None** (Supabase Auth sends it) | S "GAP-2" | **NOT refused** (see G2) |
| 25 | Admin reset link, `POST /api/admin/users/reset-link` | `app/api/admin/users/reset-link/route.ts:84` | **None** (Supabase Auth) | S "GAP-3" (static) | **NOT refused** (see G2) |
| 26 | Accountant "new login" invite, `POST /api/integrations/accountant-invite/[token]` action=new | `app/api/integrations/accountant-invite/[token]/route.ts:84` | **None** (Supabase Auth `inviteUserByEmail`) | S "GAP-3" (static) | **NOT refused** (see G2) |
| 27 | Inventory of provider calls | `grep` over `app` and `lib` | n/a | S "inventory" | Only `providers/microsoft.ts`, `providers/resend.ts`, `lib/m365/graph.ts` (routes 1-3) and `lib/server/error-alert.ts` (23) call a provider; a new file doing so fails this test |

Dead code noted, not a path: `lib/email/sendEmail.ts` never sends (always returns a draft) and has no importers.

Controls proving the switch is the only difference: M "control" (mail/send reaches Graph once with the env cleared), D "control" (document send reaches Graph once with the env cleared).

## Paths NOT refused (gaps)

**G1. Error alerts (path 23).** `lib/server/error-alert.ts:118` calls `resend.emails.send` (`lib/resend.ts:3`) directly, with no `refusedRecipients` check. With the switch set and `ALERT_EMAIL_TO` + `RESEND_API_KEY` + `EMAIL_FROM` present on a production deployment, an alert e-mail still goes to `ALERT_EMAIL_TO` (test: `reportServerError` returns `{sent:true}`, one Resend call). The recipient is the operator, not a customer, but it is a real provider call under "outbound off". Suggested fix: in `reportServerError`, after the `no-sender` check (`error-alert.ts:~98`), add `if (refusedRecipients(to.split(","), process.env).length) return { sent: false, reason: "disabled" }`, or document that operators must also unset `ALERT_EMAIL_TO`. Operational workaround today: unset `ALERT_EMAIL_TO` together with setting the switch.

**G2. Supabase Auth e-mails (paths 24, 25, 26).** Password reset (`app/api/auth/reset/route.ts:51`), admin reset link (`app/api/admin/users/reset-link/route.ts:84`) and the accountant new-login invite (`app/api/integrations/accountant-invite/[token]/route.ts:84`) are sent by Supabase Auth's own mailer, outside Tolra's providers, and none consults `EMAIL_RECIPIENT_DOMAINS`. In the test the reset route answers 200 and the (fake) Supabase client is asked to send to `someone@example.com`. Suggested fix: in each of the three routes, before the Supabase call, `if (refusedRecipients([email], process.env).length)` return the same anti-enumeration answer for `auth/reset` (do not reveal) and a 403/503 with an honest message for the two admin routes. Without a code fix, switching these off requires the Supabase dashboard (disable e-mail templates / SMTP), which this audit cannot verify.

## Misleading refusal text (all refusals are correct; the words are not)

**M1. "This test site only sends to allowlisted addresses."** (`send-company-email.ts:194`) is the text for every `recipient_refused`. On a production deployment with outbound switched off it says "test site", which is wrong and sends users looking for an allowlist. It reaches users from `POST /api/email/send`, `/api/send-job` (`send-job/route.ts:64`), the chase approve route (via `sent.error`, `chase/approve.ts:~183`) and the test-send route (`resend-test-send.ts:54`). Suggested fix: when `EMAIL_RECIPIENT_DOMAINS` is set and `VERCEL_ENV !== "preview"`, say "E-mail sending is switched off on this site. Nothing was sent."; keep "test site" for previews.

**M1b. Approval queue (path 8)** maps the same refusal to 400 "Save a valid subject, address and complete message before approving." (`approve-draft.ts:115`, it tests `"error" in checked` without looking at `checked.code`) and returns `manual:true`, which invites Copy / Open in mail app. The user is told their draft is malformed. Suggested fix: when `checked.code === "recipient_refused"` return 403 with the M1 text (and `manual:false` if the intent is that nothing leaves from this deployment).

**M2. Invitations (paths 13, 14).** The refusal is folded into `NOT_SENT` ("Check the company's e-mail settings (Microsoft 365 or Resend) and try again", `invite-mail.ts:21`; accountant: `INVITE_NOT_SENT` "Copy the link and send it yourself", `accountant-invite-mail.ts:23`). The first sends admins to settings that are not the cause; the second is accurate and safe. Suggested fix: in `sendInviteLinkEmail` map `code === "recipient_refused"` to the M1 text.

**M3. Customer portal sign-in (path 18).** `sendPortalSigninEmail` returns `false` and the caller ignores it (`lib/portal/server.ts:92`, `.catch(() => false)`), so with outbound off every portal customer is silently unable to sign in (no mail, no message distinguishing "switched off"). Suggested fix: surface a "sign-in e-mail is switched off" state to the portal page, or accept it as intended.

**N3 (note, not a defect).** The statement route (path 6) is draft-only, yet the switch also stops the draft (`checkInput` runs before the draft is reserved) and the route answers 502 with the M1 text. Safe; arguably more refusal than needed.

## Reproduce

```
npx vitest run tests/unit/outbound-off-paths-*.test.ts
npx tsc --noEmit -p .
```
