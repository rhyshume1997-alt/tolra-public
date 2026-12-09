# Release candidate plan, backup and rollback (PREPARED ONLY)

Nothing in this file has been run. No production SQL has been run, nothing has been deployed to production, PR #832 is not merged. Every step marked **[YES]** needs Rhys's explicit yes at that moment. The exact commit is fixed after ChatGPT's final review; the review pack (`docs/review-pack/`) is regenerated on it.

## 0. Facts to settle first (read only)
1. Which update files production already has: run `supabase/verify/release_preflight.sql` on production (read only) **[YES]** and keep the output. I cannot check production from here; the plan below assumes production has everything before p184.
2. `origin/production` and the acceptance branch have unrelated histories (no merge base). A normal merge is not possible. The deploy is therefore one of: (a) push the release-candidate commit to the `production` branch as a reviewed, explicit overwrite, or (b) a Vercel deployment of the candidate commit promoted to production. Either is **[YES]**. The previous production deployment id is recorded before and is the rollback target.
3. Hotfix #833 (sender isolation) is already integrated in the acceptance branch; do not also merge the old #833 branch.

## 1. Backup (before any SQL) **[YES]**
1. Supabase production project: take a fresh backup (dashboard Backups > create, or `pg_dump` of the `public` and `security_audit` schemas) and record its timestamp. Point-in-time recovery must be on.
2. Record the current production Vercel deployment id (the rollback target) and the environment-variable NAMES in use (never values).
3. Export the `organization_settings` rows (feature switch markers) and `email_schedules`, `chase_steps` so settings can be compared after.

## 2. SQL, in this order (each file self-checks; rollback file beside it)
From `supabase/release-plan.json`: 167, p183, p184, p186, p187, p188, p191, p192, p196, p193, p194, p197 (hold), p198, p199, p200. Dependencies: p193 needs p191 and p196; p186 and p188 need p184. Then migration 147 cutover for JNR delivery notes.
- **p201 (quote follow-up) is separate**: applied to scratch first after ChatGPT's review and Rhys's yes; it is not part of the first production release unless Rhys decides after scratch acceptance. The app works without it (the card says "not available").
- Run order discipline: one file at a time, read the self-check result, stop at the first FALSE. Never run a rollback file as forward input.
- Production applies SQL **after** the app deploys in this repo's convention ("production applies migrations by hand AFTER the app deploys"), but this release's pages need p184/p186/p188/p196 first; the new screens say "a database update is needed" until then and nothing breaks. Recommended: SQL first (additive), then deploy.

## 3. Deploy **[YES]**
1. Final regression green on the exact commit (`npx tsc --noEmit`, `npx vitest run tests/unit`).
2. Deploy to production as in section 0.2. Production environment: keep `EMAIL_RESEND_ORG_IDS` (JNR only), keep the mail poller disabled until approved, `CRON_SECRET` present. Do not set `EMAIL_RECIPIENT_DOMAINS` on production.
3. Feature switches stay OFF everywhere; switch on per company in order inbox-flow, goods-in, supplier-bills.
4. Smoke test: sign in; Inbox opens (or says a database update is needed); an Office user cannot open admin pages; Approvals shows nothing auto-sent; no outbound e-mail was sent.

## 4. Outbound e-mail can be switched off without stopping inbound
- Deployment-wide switch: set `EMAIL_RECIPIENT_DOMAINS` to a domain that matches no one (e.g. `outbound-off.invalid`). Every send is refused before any provider is called; the inbound read paths (`inbox.ts`, `/api/cron/mail-poll`, `/api/mail/poll`) never send. Proven by `tests/unit/outbound-switch-off.test.ts`.
- Limits, stated plainly: there is no per-company outbound switch; the refusal message says "recipient not allowed", not "outbound is off". Removing the variable restores sending.
- Microsoft's own outbound block (Support case 2612070050002815, error 550 5.7.708) is outside Tolra; Rhys and Microsoft Support.

## 5. Rollback
- **App:** promote the previous production deployment (id from 1.2); the deploy is the only thing reverted.
- **Switches:** turn the three per-company switches off (hides the screens; data stays).
- **SQL:** each update has a rollback file in `docs/review-pack/sql/` (and `supabase/proposals`/`supabase/release`). Rolling back drops what the update added (for example p200 loses hide/restore decisions; stored e-mails stay). Use only if the backup restore is not preferred; a backup restore is the last resort and loses data written after the backup.
- **Decision rule:** if the smoke test fails before any switch is on, roll the app back and leave additive SQL in place (it is inert). If SQL itself fails its self-check, stop and run that file's rollback.
