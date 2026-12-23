> **CURRENT (14:20): release candidate frozen at code commit 8d011031. Start with `09-release-candidate-8d011031.md`.** Sections below date from earlier builds; where they differ, 09 is current. The full-diff patch is now `01-code-diff-vs-production.patch`, the full test log `04-vitest-full-run-8d011031.log`.

# Tolra Microsoft 365 / ERP release candidate — review pack for ChatGPT

Nothing here has been deployed to production and no production SQL has been run. PR #832 is not merged. Hotfix PR #833 is draft.

## 1. Code
- Repo: https://github.com/rhyshume1997-alt/tolra-public
- Branch: `claude/acceptance-combined`
- Final SHA: see `git log -1` on the branch (code last changed at a88686d6; later commits are docs only). Hotfix #833 is now integrated on this branch (4 commits cherry-picked, conflicts resolved keeping the stricter acceptance rule; hotfix test expectations adapted).
- Production baseline: `origin/production` = `488138c116…`. The histories are unrelated (no merge base), so the diff is two-dot: `git diff origin/production HEAD`.
- Full diff vs production: `01-full-diff-vs-production.patch` (440 files, +36,497 / −3,464). 39 commits: `01-acceptance-commits.txt`.
- Changed files: `01-changed-files.txt` (name-status).
- Sender-isolation hotfix, separate: branch `claude/sender-isolation-hotfix` (PR #833, base production). Diff vs production: `01-sender-isolation-hotfix-vs-production.patch`; commits `01-hotfix-commits.txt`. Now integrated into the acceptance branch (it was 6 conflicts; resolved). The acceptance branch already enforces `resendAllowed` (EMAIL_RESEND_ORG_IDS) in provider selection; the hotfix adds refusal for send-job and Xero invite. The two must be reconciled before production.

## 2. SQL
Files in `sql/` (proposal + rollback each, plus `release-plan.json`). Apply order from release-plan.json (go-live): 167, p183, p184, p186, p187, p188, p191, p192, p196, p193, p194, p197 (hold), p198, p199, p200. Dependencies: p193 needs p191 and p196; p186/p188 need p184.
This candidate's new work needs, on top of what production has: **p196 → p191 → p193**, plus p184/p186/p187/p188/p199/p200 as ordered above. Not applied on scratch: p194, p167, p183 (scratch results below only cover what was applied).
Migration 147 (DLN numbering hold): on production JNR a cutover is required before delivery notes work.
- Applied and tested on scratch (zjibfowsuvudlizafgbs): p184, p186, p187, p188, p191, p193, p196, p199, p200. Each file has a `.rehearsal.md` in `supabase/proposals/`.
- Scratch results: p191/p193 self-checks passed; behavioural tests in rolled-back transactions (receipts, void, bill flags, approve-with-flags needs a reason, nothing pays/posts/sends). Backup schema `backup_pre_p191` taken on scratch first.
- Feature switches (markers in `organization_settings.hidden_nav`, per company, default off): `inbox-flow:on`, `goods-in:on`, `supplier-bills:on`. Activation order: inbox-flow → goods-in → supplier-bills.
- Scratch vs production differences: Marpet's `dln_numbering_pending` row was deleted on scratch only (no delivery notes existed); production JNR still needs the 147 cutover; production mail poller disabled; EMAIL_RECIPIENT_DOMAINS restricts scratch to two addresses; EMAIL_RESEND_ORG_IDS lists JNR only on production.

## 3. Security
Real excerpts: `03-security-code.md`. Covers company isolation (carry route, Goods in guard and RLS, org-scoped RPC reads), recipient policy, sender isolation, Microsoft token handling (tokens decrypted only in memory under per-company context, `getDelegatedAccessToken`), approval guards, bill suggestions (names only, amounts never read). Office permission: Goods in requires admin/office + section + switch.
Human approval before external send: every customer/supplier email requires an explicit human send; chase drafts only. AI sets no prices and records no money; supplier bills are entered by a person and approval never pays, posts or sends.
Limits: a full route-by-route audit of all 440 files was not done; the excerpts cover the changed routes and RPCs I touched. Ask for any further route.

## 4. Tests on final SHA
- `npx tsc --noEmit -p .`: clean.
- `npx vitest run tests/unit`: 789 files passed, **11,711 passed, 4 skipped, 791 files** (full log `04-vitest-full-run-final.log`). Skips: 3 in ai-provider-anthropic-contract (live key), 1 in xai-provider (live key). "PO matching skipped" lines in the log are expected log output from tests, not failures.
- DB-level suites against a local Postgres: 47 failures pre-existing on the unmodified base (missing Xero/Sliq/AI proposals); Docker unavailable, so `scripts/test-supplier-side-proposals.mjs` could not run.
- **Polling with no browser open: NOT proven.** PR #834 (workflow only, scratch-only, refuses production) awaits Rhys: merge it, set secrets ACCEPTANCE_CRON_SECRET and ACCEPTANCE_BYPASS_TOKEN and variable ACCEPTANCE_URL, then show 2 scheduled runs. GitHub scheduled workflows only run from the default branch; `mail-poll-acceptance.yml` exists only on this branch. It needs the workflow on the default branch plus secrets ACCEPTANCE_CRON_SECRET and ACCEPTANCE_BYPASS_TOKEN and variable ACCEPTANCE_URL. That needs Rhys's approval.
- Chrome browser acceptance: PASS for f3fcff8a items and for no-Microsoft by-hand flow on Marpet. Retest of 684f72ed pending (see section 6).

## 5. Deployment
1. Take a Supabase backup of production. 2. Apply SQL in section 2 order, running each file's rehearsal self-check; rollback files are alongside. 3. Reconcile and merge hotfix #833 first (sender isolation). 4. Deploy the branch to production only with Rhys's approval. 5. Switch on per company: inbox-flow, then goods-in, then supplier-bills. 6. Smoke test: sign in, open Inbox, link an email, book goods in on a test PO, enter and approve a bill with a flag reason, check Approvals shows nothing sent, confirm no outbound email.
Env var names only: CRON_SECRET, EMAIL_RESEND_ORG_IDS, EMAIL_RECIPIENT_DOMAINS (scratch only), MS_CLIENT_ID, MS_TENANT_ID, MS_CLIENT_SECRET, INTEGRATIONS_ENCRYPTION_KEY, NEXT_PUBLIC_SITE_URL, SUPABASE_SERVICE_ROLE_KEY.
Rollback: SQL rollback files; switches off per company; redeploy previous production deployment.

## 6. Open items
- Background polling unproven (above). Production poller stays disabled until approved.
- Microsoft outbound blocked externally: error 550 5.7.708, Microsoft Support case 2612070050002815. Outbound delivery is **unverified**. Incoming and ERP flow do not depend on it.
- Awaiting Chrome retest of 684f72ed: NM-88215 link to PO-0008, QUO-0021 customer PO review, top card excluding undeliverable quotes, blank "This note", Marpet delivery note, RFQ→quote→job drawing continuity, job drawing revisions.
- Assumptions/deferrals: no quantity or price extraction from customer POs (review compares PO numbers only); RFQ document carry runs once at quote save; quote status stays Sent after a bounce (shown as not delivered, excluded from counts); PO-0008 was marked received before Goods in, so its bill will flag no_receipt; usability notes F2, F4–F7, F9, F14–F16, F19–F22 deferred; requirements matrix not updated beyond recorded evidence.
- Microsoft is optional: Marpet (no mailbox, switch off) completed RFQ, quote, job, PO and invoice by hand; delivery note blocked by numbering hold, fixed on scratch data, production needs the 147 cutover.

- Sender isolation (#833) implementation and automated tests, with real code: `07-sender-isolation-833.md`. No real send test was run; automated tests prove neither Microsoft nor Resend is called, and nothing is reserved or saved, when a company is unauthorised.
- Marpet no-order delivery note: Chrome PASS (closed). Drawing continuity and live inbound suggestions: ready for acceptance, waiting on one fresh inbound test email (Rhys approval). PR #834 waiting on Rhys (`ready` label, 3 settings).
