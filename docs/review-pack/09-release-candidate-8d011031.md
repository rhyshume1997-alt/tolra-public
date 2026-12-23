# Release candidate 8d011031: review pack index and acceptance evidence

Frozen at ChatGPT's instruction (14:18). **Freeze is not deploy approval.** Nothing has been deployed to production, no production SQL has been run, PR #832 is not merged. This file and the other docs commits after 8d011031 are documentation only (code diff against 8d011031 is empty).

- Repo / branch: `rhyshume1997-alt/tolra-public`, `claude/acceptance-combined`. Code frozen at **8d011031508b05510c7c01a6266936435e9aca67**.
- Production baseline `origin/production` has unrelated history; diffs are two-dot. `01-code-diff-vs-production.patch` (531 files, +41,406 / -3,652, screenshots and this folder excluded), `01-changed-files.txt`, `01-acceptance-commits.txt`.

## 1. Regression on 8d011031 (full run, run alone)
- `npx tsc --noEmit -p .`: clean (exit 0).
- `npx vitest run tests/unit`: **813 files passed, 11,975 passed, 4 skipped.** Log: `04-vitest-full-run-8d011031.log`.
- vitest exits 1 because of **one unhandled error after teardown** from `tests/unit/usersPreview.test.ts` (a `usePresence` timer firing after the environment closed). Seen on both full runs of this candidate (7ec2c0ea and 8d011031). **Not proven pre-existing**: the two files are byte-identical to production, but a full run of the production baseline (488138c1: 732 files, 10,555 passed, 4 skipped) exited 0 with no such error. The test passes 3 of 3 when run alone. So this looks like a timing-dependent leak that shows up in the larger suite; the suite on this candidate is **not fully green** (all assertions pass, exit code non-zero). A test-only fix (clear the timer or use fake timers in `usersPreview.test.ts`) is available if ChatGPT wants it before release; it would change the frozen commit.
- Skips: 3 live-key Anthropic contract tests, 1 xAI provider test (as before).
- **DB-level suites (`tests/db`, needs local Supabase/Docker): NOT run here** (Docker daemon unavailable). CI integration shards on PR #835 run them. The Office inbox isolation relies on row-level security that `tests/db` covers; until CI shows that green, treat it as unverified.

- **CI on the candidate:** `ci.yml` only runs on pushes to `main` and on pull requests, and this branch has no merge base with `main`, so CI had never run on it (PR #835 tests a workflow file on `main`, not this code). A manual CI run was dispatched on the branch at 90e174b5 (run 48324109061: unit, integration shards 1 to 3 including `npm run test:db` on a disposable Supabase, browser suite). Result to be added; **if it fails or does not run the Inbox DB tests (inbox-threading-184, record-links-186, attachments-187, business-inbox-200), Inbox stays off.** There is no DB test for p201.

## 2. Scratch acceptance (Chrome, JNR scratch zjibfowsuvudlizafgbs, builds 487122f7 to 8d011031)
- Invoice chaser (manual and scheduled): PASS. 4 drafts (INV-9201, 9202, 9203, 9207 at the remaining 400); paid, paused, claimed and other-company excluded; no duplicates; nothing sent by the run.
- p201 quote follow-up applied to scratch at ChatGPT's and Rhys's yes (self-check passed; table, RLS, one admin/office policy, service-role-only function, no writes for logged-in users verified).
  - Retest 1 PASS: saved at 7 days, OFF, persists after reload.
  - Retest 2 PASS: schedules-acceptance run 1 made exactly one draft (QUO-9101), none for 9102 to 9106; run 2 added none. Schedule then switched OFF.
  - Retest 3 PASS: QUO-9101 set to accepted (by SQL, status only, no job), Approve refused with "This quote has been accepted, rejected or replaced, so it isn't followed up. Do not send this follow-up." (stale-quote text, not the switch text); nothing sent; QUO-9101 then restored to sent.
  - Retest 4 PASS on 7eed9cf8: with `EMAIL_RECIPIENT_DOMAINS=outbound-off.invalid`, Approve on a draft to `zz-test@blocked.invalid` refused with "Sending is switched off on this site for this address. Nothing was sent."; draft stayed queued; no sent row. Setting restored to the two authorised addresses afterwards (build 8d011031).
- Retest 5 (labels, Sent tab, highlighting, Office user): Chrome running on 8d011031 at 14:18; result to be added.

### Incidents, stated plainly
1. **INV-9203 (12:55): an unplanned real send** to Rhys's own authorised gmail. Chrome approved a chase draft whose address was on the scratch allow list, so the switch (correctly) allowed it. Microsoft then returned "Rejected by the receiving server" (the known 550 5.7.708 block). Left as is on ChatGPT's instruction.
2. **QUO-9190 (13:38): my test design error.** I set the switch to `outbound-off.invalid` and used `zz-test@outbound-off.invalid`, which is on that allow list, so it was permitted and submitted to Microsoft (an invalid domain; reached no person). Not a switch defect. Test redone with `zz-test@blocked.invalid`: refused. Unit test added (`recipient-policy.test.ts`): allow list semantics.
3. Rows left for cleanup after review: both sent rows, all ZZ customers, QUO-9101 to 9106, 9190, 9191, INV-9201 to 9207, open drafts.

## 3. Reminder and follow-up approval defects (ChatGPT 10:20): evidence they are fixed
- `lib/email/approve-draft.ts`: a follow-up record that cannot be checked refuses with 409 and **no manual-send offer** (test `quote-followup-approve.test.ts`, "cannot be checked ... does not offer the manual send").
- `lib/email/quote-followup/run.ts`: reply/bounce/undelivered/already-followed-up reads are complete (ids in chunks of 100, every page, an unreadable page throws). Test: a genuine reply after 1,500 automatic ones still stops the chase (`quote-followup-run.test.ts`).
- Invoice reminders: `chase-synthetic-proof.test.ts` (4 tests): no duplicates, paid/paused/claimed excluded, part-paid uses the remaining balance, a draft refused (409) at approval after payment with a counting mailer never called.
- p201 SQL revision 2 against ChatGPT 09:55 items a to f: `sql/p201_quote_followup.sql`, `.rollback.sql`, and `sql/p201-rehearsal/` (local PostgreSQL 16: 18 pass, 0 fail, 8 concurrent calls made one draft, isolation, rollback refusal while a send is unresolved, re-apply works), plus the scratch apply above.

## 4. Outbound switch (ChatGPT 09:55 and 10:20)
- `EMAIL_RECIPIENT_DOMAINS` is a deployment-wide ALLOW list. Evidence: `outbound-switch-off.test.ts`, `outbound-off-paths-{mail,documents,system}.test.ts` (fake providers, every direct send path), `recipient-policy.test.ts`; `docs/audit/outbound-off-paths.md`; scratch retest 4.
- Fixed in this candidate: error-alert e-mail guarded; `lib/m365/route.ts` uses the shared `onRecipientAllowlist`; refusal wording "Sending is switched off on this site for this address. Nothing was sent."
- Exempt by decision, documented: Supabase Auth mails (password reset, admin reset link, accountant invite).
- With the switch on, also blocked: customer statement drafts' sending, document send buttons, timesheet e-mails, portal sign-in codes. Rhys must accept this deployment-wide effect before it is set in production.

## 5. Office permissions
`08-office-permissions.md`: 38 permission tests (real `requireProfile` with an Office session) plus 51 isolation and admin-page tests. Limit: inbox helpers rely on row-level security (`tests/db`, see 1).

## 6. Settings audit
`docs/audit/settings-wiring-matrix.md` (55 rows). Fixed: D1, D2 (update 184/197 notes only when actually missing), D4 (template reads filter by company). Deferred with limitations documented: D3 (unused non-atomic chase steps editor), D5 (whole-jsonb rewrite race). Code and schema evidence only, no full browser click-through.

## 7. Responsive and design
`docs/screenshots/` (42 PNGs, 1536/768/390, light and dark, mock data, no horizontal overflow); `docs/design-work-log.md`. **Tooly float-button overlap: deferred**, documented with three options. No green tick found for a not-delivered e-mail (red X / red badge).

## 8. Wording
Needs Approval, Quotes, Business Finances, Needs Checking (display text only, no route or permission change): `docs/wording-changes.md`. Leftover "Approval Queue" blurbs in `lib/email/**` fixed in 06ca1175; to be verified in final testing.

## 9. Production SQL dependencies (nothing runs without Rhys's yes at each step)
- The required list comes **only** from running `supabase/verify/release_preflight.sql` read-only on production (see `docs/release/RELEASE_CANDIDATE_PLAN.md` section 2); no blanket apply; each file self-checks; rollbacks alongside in `sql/`. Candidate files from the earlier mapping: p184, p186, p187, p188, p199, p200, p196, p191, p193 (p193 needs p191 and p196; p186 and p188 need p184); p201 only if Rhys includes it. Feature-to-file mapping still to be checked by ChatGPT.

## 10. Backup, deploy and rollback
`docs/release/RELEASE_CANDIDATE_PLAN.md` (prepared, not run): backup first; Vercel promotion of a fresh Production-target build of this commit with the prove-production-config checklist (env names only, production DB ref, switch value); after a failed self-check stop and inspect, no automatic rollback; **the rollback does NOT keep the outbound switch or sender isolation**: proved by running this candidate's outbound tests against production code 488138c1, which honours `EMAIL_RECIPIENT_DOMAINS` only on preview deployments and still falls back to the platform Resend address for any company without Microsoft. A plain promotion of the previous deployment therefore re-opens both. Options (a) fresh old-commit build with Resend credentials removed, (b) fix forward, (c) ship #833 first, are in `RELEASE_CANDIDATE_PLAN.md` section 5 for ChatGPT and Rhys to choose.

## 11. Open decisions for Rhys
1. Disable outgoing business e-mail in production for this release (deployment-wide, with the effects in section 4).
2. Polling fallback: PR #836 (scratch-only workflow; needs `ready` label, merge, secrets). Production polling stays off.
3. Include p201 in this release or not.
4. Production SQL list (from the preflight), then production deploy, each a separate yes.

## 12. Known limits
Microsoft outbound is **unverified** (550 5.7.708; case 2612070050002815; INV-9203 bounced). No real Microsoft delivery to a customer has been proven. A paid-tenant send test is the proof still missing.
