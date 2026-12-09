# Mail polling fallback (scratch only)

## Why GitHub's schedule can stay silent

The `mail-poll-acceptance` workflow uses a cron schedule (`*/10 * * * *`). GitHub does not guarantee scheduled runs:

- A newly merged schedule can take a while to register before its first run.
- Timing is best effort; runs are delayed under load.
- Under high load, scheduled runs can be dropped entirely.
- Scheduled workflows are disabled after 60 days of repository inactivity.

## What the loop does

`.github/workflows/mail-poll-acceptance-loop.yml` does not depend on cron punctuality. One run stays alive for up to about 55 minutes
(timeout 58) and calls `GET /api/cron/mail-poll` on the scratch deployment every 5 minutes, about 11 polls per run. Each call prints
only a UTC timestamp, the HTTP status and the count-only JSON answer. A sparse hourly schedule (`7 * * * *`) restarts it, and it can be
started manually. After 3 consecutive failed calls it stops with a failure.

Safety is the same as `mail-poll-acceptance`: `ACCEPTANCE_URL` must match `https://tolra-scratch-2f*.vercel.app`, production hosts
(`tolra.co.uk`, `quoteflow-jnr`) are refused, the secrets `ACCEPTANCE_CRON_SECRET` and `ACCEPTANCE_BYPASS_TOKEN` are masked and never
echoed, requests are GET only, permissions are `{}`, and there is no deploy step and no repository code run.

Overlap: the loop has its own concurrency group (no cancel), and it can overlap with `mail-poll-acceptance`. That is harmless: the
database claim (`mailbox_sync_claim`) makes a concurrent poll skip, and messages are unique per company and message id.

## How to start it and what evidence to capture

1. GitHub: Actions > mail-poll-acceptance-loop > Run workflow (branch main). Rhys or Chrome can do this, then close the browser.
2. After 55 minutes, open the run log and capture the lines like `[2026-..Z] poll 7/11 HTTP 200` plus the count-only JSON, showing
   N polls taken with no browser open, and the final `Loop finished: N/11 polls succeeded` line.

## Production

Production polling is DISABLED until Rhys approves. Vercel Hobby allows only one daily cron, so production polling needs either Vercel
Pro cron every 5 to 15 minutes, or an authorised external caller using the production `CRON_SECRET`. Neither is set up by these workflows.
