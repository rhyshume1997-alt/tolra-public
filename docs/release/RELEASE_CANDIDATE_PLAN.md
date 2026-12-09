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

## 2. SQL (only what the release candidate proves it needs; each file self-checks; rollback file beside it)
The candidate's code does NOT require every file in `supabase/release-plan.json`. The required list is derived from the code: a file is listed here only if a screen or route in this candidate reads a column or function it adds (the screens say "a database update is needed" otherwise), and the mapping file-to-feature must be written next to this plan and checked by ChatGPT before Rhys approves any SQL. Not claimed required without that proof: p167, p183, p192, p194, p197, p198 (unrelated or held). Likely required for the e-mail and inbox work: p184, p186, p187, p188, p199, p200, plus p196, p191, p193 for goods in and bills; migration 147 cutover for JNR delivery notes. Dependencies: p193 needs p191 and p196; p186 and p188 need p184.
**If a file's self check fails: STOP and inspect. Do not run its rollback automatically** (a rollback can itself lose data); decide with the output in front of ChatGPT and Rhys.
- **p201 (quote follow-up) is separate**: applied to scratch first after ChatGPT's review and Rhys's yes; it is not part of the first production release unless Rhys decides after scratch acceptance. The app works without it (the card says "not available").
- Run order discipline: one file at a time, read the self-check result, stop at the first FALSE. Never run a rollback file as forward input.
- Production applies SQL **after** the app deploys in this repo's convention ("production applies migrations by hand AFTER the app deploys"), but this release's pages need p184/p186/p188/p196 first; the new screens say "a database update is needed" until then and nothing breaks. Recommended: SQL first (additive), then deploy.

## 3. Deploy **[YES]**
1. Final regression green on the exact commit (`npx tsc --noEmit`, `npx vitest run tests/unit`).
2. Deploy by **Vercel promotion** of the exact candidate deployment (preferred over overwriting the `production` branch). Before promoting, prove the candidate deployment is configured as production: list the environment-variable NAMES set for the Production target (never values) and confirm the candidate was built with that target's environment, that `NEXT_PUBLIC_SUPABASE_URL` resolves to the production project (compare the project ref only), that `EMAIL_RECIPIENT_DOMAINS` is not set, and that the candidate never points at the scratch database `zjibfowsuvudlizafgbs`. A scratch preview build uses scratch variables, so promote a build made with the Production environment (a fresh Production-target deployment of the same commit), not the scratch build. Production environment: keep `EMAIL_RESEND_ORG_IDS` (JNR only), keep the mail poller disabled until approved, `CRON_SECRET` present. Leave `EMAIL_RECIPIENT_DOMAINS` UNSET on production in normal running (setting it restricts every company's e-mail; it is the emergency off switch in section 4, and only Rhys, accepting the deployment-wide effect, sets it).
3. Feature switches stay OFF everywhere; switch on per company in order inbox-flow, goods-in, supplier-bills.
4. Smoke test: sign in; Inbox opens (or says a database update is needed); an Office user cannot open admin pages; Approvals shows nothing auto-sent; no outbound e-mail was sent.

## 4. Outbound e-mail can be switched off without stopping inbound
- Deployment-wide switch: set `EMAIL_RECIPIENT_DOMAINS` to a domain that matches no one (e.g. `outbound-off.invalid`). Every send is refused before any provider is called; the inbound read paths (`inbox.ts`, `/api/cron/mail-poll`, `/api/mail/poll`) never send. Proven by `tests/unit/outbound-switch-off.test.ts`.
- Limits, stated plainly: there is no per-company outbound switch; the refusal message says "recipient not allowed", not "outbound is off". Removing the variable restores sending.
- Microsoft's own outbound block (Support case 2612070050002815, error 550 5.7.708) is outside Tolra; Rhys and Microsoft Support.

## 5. Rollback
- **App:** promote the previous production deployment (id from 1.2); the deploy is the only thing reverted.
- **Switches:** turn the three per-company switches off (hides the screens; data stays).
- **SQL:** each update has a rollback file in `docs/review-pack/sql/` (and `supabase/proposals`/`supabase/release`). Rolling back drops what the update added (for example p200 loses hide/restore decisions; stored e-mails stay). A rollback is run only on a deliberate decision, never automatically. A backup restore is the last resort and loses data written after the backup.
- **Decision rule:** if the smoke test fails before any switch is on, roll the app back and leave additive SQL in place (it is inert). If a SQL file fails its self-check, **stop and inspect**; do not run its rollback or any other file to get past it; the decision is taken with the output in front of ChatGPT and Rhys.
