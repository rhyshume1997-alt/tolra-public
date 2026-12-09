# Sender isolation (#833): final implementation as integrated on claude/acceptance-combined

Branch head when this was written: e8df19ef (acceptance-combined). Anchors are file:line at that commit.
No real send test was run: no Microsoft or Resend call was made, by anyone, for this pack. Proof is automated, with fake providers and fake databases (section 4).

Rules implemented:
1. No e-mail goes out through Resend or Microsoft for a company that is not authorised.
2. Microsoft is used only with that company's OWN delegated connection. Resend (the platform address from RESEND_API_KEY + EMAIL_FROM) is used only for a company named in EMAIL_RESEND_ORG_IDS, by explicit organisation id. A `*` authorises nobody.
3. Who may be written to is a deployment-wide recipient policy: EMAIL_RECIPIENT_DOMAINS (and any Vercel preview).

## 1. Where it is implemented

### 1.1 Provider selection: lib/email/send-company-email.ts
`selectProvider` (line 130). Before the hotfix (`git diff origin/production`) the last line was `return resendFromEnv(env, deps);`, i.e. any company without Microsoft fell back to the platform address. Now:
```ts
// 130-139
const token = await (deps.getToken ?? ((org) => getDelegatedAccessToken(org, { forSending: true })))(organizationId);
if (token) return deps.providers?.microsoft ? deps.providers.microsoft(token) : microsoftProvider(token, deps.fetch ?? fetch);
// Fail closed for EVERY kind ... A caller that forgot it gets no provider, never the platform's address.
if (!deps.resendAllowed || !(await deps.resendAllowed(organizationId).catch(() => false))) return null;
return resendFromEnv(env, deps);
```
- A thrown Microsoft error (needs reconnect) propagates; `sendCompanyEmail` (lines 249-253) turns it into `provider_error` "no other provider was used". Resend is never a fallback for a failed Microsoft connection.
- No `resendAllowed` callback = no Resend (fail closed). A rejected callback = no Resend.

`resendOrgAllowed` (line 147), the single allow-list rule:
```ts
const id = organizationId.trim().toLowerCase();
if (!id) return false;
const listed = (env.EMAIL_RESEND_ORG_IDS ?? "").split(/[\s,]+/).map((e) => e.trim().toLowerCase()).filter(Boolean);
return id !== "*" && listed.includes(id);
```
Exact id match only, case-insensitive, comma or space separated, unset = nobody, no wildcard. Read from the environment only (nothing a company types decides it).

`resendForCompany` (line 155): `resendOrgAllowed(...) ? resendFromEnv(env, deps) : null` (the explicit-choice helper).
`resendFromEnv` (line 166): needs RESEND_API_KEY and a parseable EMAIL_FROM, else null. `platformSender` (line 176) is the same function, for non-company mail only.

The no-provider outcome for a person pressing Send: `sendCompanyEmail` line 255:
```ts
if (selected === null && input.refuseWithoutProvider && !needsApproval) return { ok: false, error: NO_SENDING_SET_UP_MESSAGE, code: "no_provider" };
```
returned at line 255, before the database is touched (line 257), so nothing is reserved, saved or sent. `NO_SENDING_SET_UP_MESSAGE` is at line 159. Scheduled/draft-only customer mail (`needsApproval`, line 247) never selects a provider at all: it is a draft.

### 1.2 Resend authorisation with verified domain: lib/email/provider-status.ts
`resendOrgAllowed` (line 74, a byte-for-byte copy of the rule above) and `resendAllowedFor(organizationId)` (line 82): Resend configured AND `resendOrgAllowed` AND the EMAIL_FROM domain verified in Resend (`resendDomainVerified`, any error = false). This is the callback every route passes as `resendAllowed`. `emailProviderStatus` (line 96) reports the same choice to the UI (Microsoft connected, else Resend only if `resendAllowedFor`, else setup needed).

### 1.3 Recipient policy: lib/email/recipient-policy.ts
```ts
export function onRecipientAllowlist(address, list)  // line 6: "example.com" / "@example.com" = domain, "a@example.com" = one address
export function recipientsRestricted(env)            // line 14: VERCEL_ENV==="preview" OR any non-empty EMAIL_RECIPIENT_DOMAINS entry
export function refusedRecipients(addresses, env)    // line 19: [] when unrestricted, else every address not on the list
```
Enforced twice: in `checkInput` (send-company-email.ts line 194, `recipient_refused`) and as the last line of defence inside each provider: lib/email/providers/resend.ts:20 and lib/email/providers/microsoft.ts:43 (`refusedRecipients(...).length` returns `failed / recipient_refused` before any network call). A restricted deployment with an empty list refuses everyone.

### 1.4 POST /api/send-job: app/api/send-job/route.ts
- line 5-6 imports `NO_SENDING_SET_UP_MESSAGE`, `selectProvider`, `resendAllowedFor`.
- line 63: `checkInput(... process.env)` applies the recipient policy (403 on `recipient_refused`). Line 19/42: `EMAIL_RECIPIENT_DOMAINS` also widens the job-recipient rule (an allow-listed address is accepted as a job recipient).
- line 67: `provider = await selectProvider(profile.organization_id, { resendAllowed: (o) => resendAllowedFor(o) })`; a throw gives 502 "No other provider was used" (line 68).
- line 71, the decisive refusal, before `reserve_job_email` (line 75):
```ts
if (provider === null) return NextResponse.json({ status: "failed", code: "no_provider", error: NO_SENDING_SET_UP_MESSAGE }, { status: 409 });
```
Production had `selectProvider(profile.organization_id)` with no callback, so the Resend fallback applied to everyone.

### 1.5 Xero invite mails: lib/integrations/invite-mail.ts
- `sendInviteLinkEmail` (line 22): `sendCompanyEmail(... refuseWithoutProvider: true)` with `{ resendAllowed: (o) => resendAllowedFor(o), ...deps }` (line 34). `no_provider` gives the plain NO_PROVIDER text (line 20, 36-38).
- `sendInviteCodeEmail` (line 42): `checkInput` (recipient policy, line 47), then `selectProvider(..., { resendAllowed: (o) => resendAllowedFor(o, { env }), ...deps, env })` (line 54); null or "refused" gives NOT_SENT, nothing sent (line 55).

### 1.6 Accountant invite: lib/integrations/accountant-invite-mail.ts
Line 33: Resend only if `resendOrgAllowed(input.organizationId, env)` (imported from provider-status), else `INVITE_NO_SENDER` (line 34), the admin copies the link. Mock provider refused on any deployment (`VERCEL_ENV`). `checkInput` applies the recipient policy (line 35). Never uses the company mailbox.

### 1.7 Other call sites that pick a provider (all pass the callback)
- app/api/email/send/route.ts:181 `{ db: supabase, resendAllowed: (org) => resendAllowedFor(org) }` with `refuseWithoutProvider: true` (line ~176).
- app/api/email/approve/route.ts:20-23 and app/api/chase/approve/route.ts:47-49: `selectProvider(org, { resendAllowed })`; the admin's explicit Resend choice (`resend:`) is also gated by `resendAllowedFor`; lib/email/approve-draft.ts:124-133 returns 503 when it is null.
- app/api/email/provider-options/route.ts:12: Resend is offered to an admin only if `resendAllowedFor`.
- app/api/reopen-requests/notify/route.ts:63 and lib/email/schedules/timesheet.ts:175: pass `resendAllowedFor` (timesheet: unlisted company gets a draft).
- lib/email/resend-test-send.ts:48: the admin's own-address Resend test is refused (409 not_configured) unless `resendOrgAllowed`.
- Platform-only, not company mail: lib/portal/mail.ts:33 (customer portal sign-in code, `platformSender`, recipient policy still applied through `checkInput`). lib/server/error-alert.ts:118 sends developer error alerts with its own Resend client to the configured ops address (not a company send, not gated by EMAIL_RESEND_ORG_IDS, no customer data).
- Legacy single-mailbox Microsoft routes (app/api/mail/send/route.ts -> lib/m365/graph.ts sendMail) do not use selectProvider. lib/m365/route.ts `mailGuard` (line 46): admin only, the company's own delegated token first (line 52); the legacy shared mailbox only when the caller's company equals MS_ORGANIZATION_ID (line 63, else 403); recipient policy via `recipientAllowed` (line 83).

## 2. Decision table

| Send path | Who may trigger | Provider used | What refuses |
|---|---|---|---|
| POST /api/email/send (invoice, quote, PO, delivery note, credit note, sales order, statement, RFQ, reminder, timesheet, job) | admin, office (not support) | Microsoft if the company has its own usable connection; else Resend only if `resendAllowedFor`; else none | no provider: 409 `no_provider` (NO_SENDING_SET_UP_MESSAGE), nothing reserved or saved (send-company-email.ts:255). Broken Microsoft: `provider_error`, no Resend (line 252). Recipient off-list: `recipient_refused` |
| POST /api/send-job | admin, office | same selection | line 71: 409 `no_provider` before `reserve_job_email`; line 68: 502 on Microsoft error; line 64: 403 recipient policy |
| Approve queued draft (/api/email/approve), chase approve | admin/office; explicit Resend only admin and only after a certain failure | same selection; explicit Resend only if `resendAllowedFor` | `no_provider` 409 (draft stays); explicit Resend 503 "not set up for this company"; 403 for non-admin |
| Scheduled / draft-only customer mail | the scheduler (no user) | none: saved as a draft (`needsApproval`, send-company-email.ts:247) | never sends without a person's approval |
| Xero invite link | admin | selection with `resendAllowedFor`, `refuseWithoutProvider` | NO_PROVIDER message, not sent |
| Xero invite code | the invited person's request | selection with `resendAllowedFor` | null/refused: NOT_SENT, no send |
| Accountant invite e-mail | admin, explicit click | Resend only if `resendOrgAllowed`; never Microsoft | INVITE_NO_SENDER (copy link) |
| Resend admin test send | admin, to own address | Resend only if `resendOrgAllowed` | 409 not_configured; rate limit 1/min |
| Reopen-request notice, timesheet schedule | system on behalf of a company | selection with `resendAllowedFor` | draft/no send (`emailed:false`) |
| Portal sign-in code | customer | platform Resend (not a company e-mail) | recipient policy only |
| Legacy mailbox routes (/api/mail/*) | admin | company delegated token, or legacy mailbox only for MS_ORGANIZATION_ID | 403 for another company; recipient policy |

Every path above also hits the recipient policy (EMAIL_RECIPIENT_DOMAINS / preview) in `checkInput` and in both providers.

## 3. Test results (sender-isolation tests only, run one file at a time with vitest on this branch, e8df19ef)

"47 tests" is correct: it is `sender-isolation.test.ts` (22) plus `send-job.test.ts` (25), the pair the earlier draft ran. The isolation tests actually live in more files; counts below are the real vitest results.

| File | Tests | Result | Covers |
|---|---|---|---|
| tests/unit/sender-isolation.test.ts | 22 | 22 passed | selectProvider/resendOrgAllowed/resendForCompany, sendCompanyEmail refusals (incl. 9 kinds), caller pin |
| tests/unit/send-job.test.ts | 25 | 25 passed | /api/send-job incl. the no-provider refusal (line 106) |
| tests/unit/sender-isolation-acc.test.ts | 8 | 8 passed | wildcard/unlisted, every kind fails closed, caller pin incl. portal |
| tests/unit/resend-org-gate-routes.test.ts | 7 | 7 passed | chase approve, job send, provider-options, every route asks resendAllowedFor |
| tests/unit/wm-ms-isolation.test.ts | 17 | 17 passed | Microsoft per-company tokens, no cross-company token, no request-field redirect |
| tests/unit/f3-resend-test-send.test.ts | 20 | 20 passed | Resend test send gate |
| tests/unit/accountant-invite-send.test.ts | 9 | 9 passed | accountant invite |
| tests/unit/xero-invite-151.test.ts | 37 | 37 passed | Xero invite mails |
| tests/unit/b4-provider-selection.test.ts | 10 | 10 passed | provider status/selection |
| tests/unit/outbound-switch-off.test.ts | 9 | 9 passed | outbound switch-off |
| Total | 164 | 164 passed, 0 failed | |

Commands: `npx vitest run tests/unit/<file>.test.ts` per file; the full suite was not run.

## 4. What proves neither Microsoft nor Resend is called when unauthorised

- Microsoft is never chosen without the company's own token: `selectProvider` only builds it from `getToken(organizationId)`. sender-isolation.test.ts uses `getToken: noToken` for every refusal case, so the Microsoft factory is unreachable there; wm-ms-isolation.test.ts (2) (lines 235-300) proves company A with no/needs_reconnect/disconnected connection never receives company B's token or mailbox, and the legacy mailbox only for MS_ORGANIZATION_ID.
- Resend not called, by assertion:
  - sender-isolation.test.ts:69 `expect(resend.send).not.toHaveBeenCalled()` for the unauthorised Send; :70 `rpc` not called (nothing reserved/saved); :79 the same for each of 9 kinds; :86 broken Microsoft connection, no Resend even for a listed company; :94 draft-only message never sends.
  - sender-isolation.test.ts:20,23,40,41,52,55,57 `toBeNull()`: no provider for unlisted, other-org, wildcard, missing keys.
  - sender-isolation-acc.test.ts: `it.each` of kinds alert/job/test/invoice/undefined gets `null`; refused Send equals `{ ok:false, error: NO_SENDING_SET_UP_MESSAGE, code:"no_provider" }`.
  - send-job.test.ts:110-112 and :227-228: 409 `no_provider`, no `reserve_job_email` call, `sends` empty.
  - resend-org-gate-routes.test.ts:57-58 (chase approve: 409, `sends` empty, draft stays), :66 (explicit Resend choice refused, `sends` empty), :71-74 (job send: nothing sent, `db.rpc` not called with `reserve_job_email`); :90-110 pin that each route passes `resendAllowedFor` and that only named files call selectProvider/resendFromEnv/platformSender.
  - f3-resend-test-send.test.ts: `sendMock` and `rpc` not called for every refusal (lines 55-209).
  - accountant-invite-send.test.ts: no mail when no send flag (line 58).
- Wildcard: sender-isolation.test.ts:36-41 (`*` authorises nobody, also for `resendForCompany`).
- Caller pin: sender-isolation.test.ts (platform sender exceptions) and sender-isolation-acc.test.ts fail if a new file calls `resendFromEnv`/`platformSender`, so a new route around the check needs a reviewed test change.

## 5. Known limits and findings

- No real send test was done (no Microsoft or Resend call); all proof is unit tests with fakes. A staging smoke test (one company not listed, one listed) is still advisable before go-live.
- Production environment: `EMAIL_RESEND_ORG_IDS` must list the JNR organisation id only (exact uuid, no `*`; a wildcard is ignored). If it is unset, Resend sends for nobody and companies without a Microsoft connection get `no_provider` or a draft. The code cannot check that the deployed value is right; that is an operator check. `RESEND_API_KEY` and `EMAIL_FROM` belong to one business, so the list must name only that business.
- EMAIL_RECIPIENT_DOMAINS is deployment-wide, not per company: if set on production it restricts every company's mail (including Microsoft, in both providers) to that list. Production should leave it unset; set it only on preview/test deployments. A Vercel preview with the variable unset refuses everyone.
- Defect (low, fails closed): lib/m365/route.ts:90 `recipientAllowed` handles entry `"@example.com"` wrongly (`entry.includes("@")` compares the whole address), while the shared lib/email/recipient-policy.ts:10 treats `@domain` as a domain. So the legacy /api/mail/* routes refuse a recipient that the main mailer would allow when the list uses the `@domain` form. It is over-restrictive only, no leak. Not changed here (file ownership); also present on origin/production.
- Duplication (not a defect today): `resendOrgAllowed` exists twice, send-company-email.ts:147 and provider-status.ts:74, with identical code; drift would split the rule. Accountant-invite uses the provider-status copy, `resendForCompany` the other.
- The accountant invite and the Resend admin test check `resendOrgAllowed` only (not domain verification); the other routes also require a verified sender domain via `resendAllowedFor`.
- lib/server/error-alert.ts and lib/portal/mail.ts send from the platform address by design (not company mail).
