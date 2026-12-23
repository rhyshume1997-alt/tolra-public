# 08. Office-user permissions: evidence pack

Question: can an Office user (role `office`) of one company do anything an admin only may do, or see or change another company's e-mail data?
Branch `claude/f-office-pack`, built on `claude/acceptance-combined` (e8df19ef). Fakes only: no database, no real e-mail, no deploy.

## 1. Existing role-gate evidence (38 tests, run again for this pack: 38 passed)

`tests/unit/office-user-email-permissions.test.ts` runs the real `requireProfile` with an Office session against the role list read from every e-mail-related API route file.

| Group | Result |
|---|---|
| Finds the e-mail routes (cannot pass by finding none) | pass |
| Office ALLOWED (7): chase/approve, chase/run, email/approve, email/provider-options, email/provider-status, email/send, email/statement, plus integrations/xero/after-issue | pass |
| Office REFUSED (26): email/resolve; integrations accountant-invite, accounting-status, invite, status, resend, resend/test-send; microsoft admin-consent, callback, connect, disconnect, return, test; xero batch, callback, choose, connect, disconnect, held, launch, mappings, send, test; mail/status | pass |
| Other companies, sessions, accounts (5): a session whose company differs from the profile's is refused; no sign-in (401) and deactivated user refused; user who must still change password can do nothing; a user who is not Office in the database is refused even if the profile says so; admin passes admin routes (control) | pass |

## 2. New tests (51, all passing)

### 2a. Company isolation, send side: `tests/unit/office-isolation-drafts.test.ts` (12)
Two companies (org-a, org-b) in one FakeDb; the caller is an Office user of org-a.
- Approve and send (`lib/email/approve-draft.ts`): a general draft, a chase draft and a quote draft of company B each return 404 for company A; nothing sent, provider never asked, no write, whole database unchanged (3 tests). A's own draft still sends, as A, only to its own address (control). B's draft stays `drafted` after A's attempts. A quote follow-up row of B does not let A approve B's quote draft. A row that claims the wrong company is refused even if a lookup leaked it (defence in depth).
- Chase approve (`lib/email/chase/approve.ts`): A approving B's chase draft is refused 404, nothing sent, `chase_record_sent` not called, data unchanged. The same call as B's own user reaches the send (proves the refusal is the company check, not a broken fixture).
- Statement send (`lib/email/customer-statement.ts` and the statement path of approve): A cannot build a statement for B's customer ("Customer not found"); A cannot approve B's statement draft (404); an A draft that names B's customer id is refused 409 at the current-data check, nothing sent.

### 2b. Company isolation, run side: `tests/unit/office-isolation-runs.test.ts` (9)
- Chase run (`lib/email/chase/run.ts`) for A: drafts only A's invoice, to A's customer address; B's invoice, address, chase step and a B pause row on the same invoice id are never used; no writes; a company with no steps of its own chases nothing though another company has overdue invoices.
- Quote follow-up pass (`lib/email/quote-followup/run.ts`) for A: B's not-delivered mail, reply, manual record link and follow-up row do not stop or alter A's draft; only A's quote is drafted, with A's template and name; B's quote is never drafted. `followupFacts` for A reads nothing of B (and the same rows do count for B, so the fixture is live).
- Template and company-name reads (`lib/email/schedules/store.ts`): A gets its own template, never B's; A has no template of its own for a key and B's is not returned; B's profile name is never used for A.

### 2c. Inbound e-mail: `tests/unit/office-isolation-inbox.test.ts` (12)
These helpers run in the person's own session and carry no company filter of their own, so separation is row level security (see limits).
- `loadInbox` / `countInbox` (`inbox-list.ts`): a session that sees only A's rows yields only A's e-mails and counts. A test states the dependency openly: given an unscoped client the loader returns all four rows.
- `loadLinkedEmails` (`components/inbound-email-links.tsx`): A's session yields A's linked e-mails only; a failed read shows nothing (null).
- Write helpers (`inbox-business.ts`, `inbox-list.ts`): hide, restore, sort, clear send only an e-mail id (and action), never a company; add/apply rule take no company; the database's "not found" (P0002) for another company's id becomes a fixed "no longer there" message and 42501 a fixed "you can't" message, with no data.
- None of the three modules mentions a service-role/admin client.

### 2d. Pages / middleware: `tests/unit/office-pages-admin.test.ts` (18)
Same harness as `middleware-route-roles.test.ts` (not edited). Office goes to /dashboard and admin gets through for: /admin, /admin/integrations (+preview), /admin/integrations/xero-organisation (+preview), /admin/users, /admin/data, /admin/activity, /admin/compliance, /admin/iso, /settings (+preview, documents-preview; the e-mail schedules and templates write UI lives in Settings), /numbers. Every folder under `app/(dashboard)/admin` is discovered from disk and refused to Office, workshop and viewer. Trailing-slash and deeper look-alike paths are refused. The pages an Office user is meant to use (/email, /inbox, /approval, /quotes, /customers, /invoices) stay open to Office and admin and closed to workshop and viewer. Signed out goes to /login.

## 3. Quote follow-up coverage (existing tests, unchanged)

| File | What each test proves |
|---|---|
| `quote-followup-approve.test.ts` (6) | still due: sent once to the customer on file; refused and nothing sent once accepted, rejected or expired; refused after a genuine reply (e-mail's own link or manual record link) but not after an automatic reply; refused when the quote's sending e-mail bounced; fail closed when the follow-up record lookup fails, whoever drafted; only a definitely missing table lets an ordinary quote draft through |
| `quote-followup-run.test.ts` (6) | the pass drafts only the one due quote, to the customer's address, sends nothing; a manual record link counts as a reply, automatic mail does not; another company's link to the same ids does not count; a second run makes no duplicate; a 10-day setting drafts nothing for a 9-day-old quote; before the database update it drafts nothing and says so |
| `quote-followup-replied.test.ts` (3) | linked e-mail after sending counts, earlier/unlinked/bounce does not; a failed read finds none; the rule: ok after 7 days and each stop reason refused |
| `quote-followup.test.ts` (11 cases) | the follow-up strip: 7-day boundaries, UK date of sentAt, created-date fallback, valid-until window, excluded statuses, expired never listed, pence sums, nothing rendered for loading/failed/other roles, pills |

Isolation additions: section 2a (A cannot approve B's quote draft) and 2b (A's pass ignores B's facts).

## 4. Honest limits

- Role gates and company-scoped queries are tested with fakes (the real `requireProfile` and middleware; FakeDb for queries). FakeDb applies the filters the code asks for. A missing `organization_id` filter would be caught only where a test holds the other company's rows, which these do; it is not a proof about SQL.
- Inbox list, counts and linked-e-mail loaders and the inbox write RPCs have no company filter in application code. Their isolation is row level security and the SECURITY DEFINER functions. That is covered by `tests/db`, which needs the local Supabase and was NOT run here. Until it is run, treat inbound-e-mail isolation as unproven at database level.
- Several server paths read with the service role by design (cron passes, chase/follow-up runs); they are company-scoped by explicit `organization_id` filters, tested in 2b. `listEnabledSchedules` deliberately reads every company's schedules for the cron and is not tested for isolation.
- Chrome's real Office sign-in (a real browser session as an Office user, on the live site) is still a manual check; nothing here drives a browser.
- No isolation defect was found in the code read for this pack.

## 5. Follow-up coverage list

1. Run `tests/db` against local Supabase for: inbound_emails and record links select/update as a company-A Office user vs company B rows; hide/restore/sort/clear RPCs with B's ids (expect P0002/42501); chase_record_sent and quote_followup_create_draft with a foreign company.
2. Browser check (tests/e2e/roles.spec.ts style) with a real Office login: admin pages redirect, Settings e-mail schedule form absent, Approve and send works for A's draft only.
3. Two-company test of the e-mail send routes end to end (route -> requireProfile -> approveDraft) rather than the pieces.
4. `listEnabledSchedules` and the cron entry points: assert each pass is called with that schedule's own company only.
5. Office user with a secondary role of admin (middleware `holdsAdmin` paths) at the page level.
6. Portal (customer) cookie against the e-mail pages is covered in middleware-route-roles.test.ts; add the e-mail API routes.
