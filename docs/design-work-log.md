# Design work log (UI V2)

Status as at the acceptance-combined branch (6d57b23e). Record only: no redesign was done in this pass.

## Original UI V2 references

One design note per screen, each stating what the redesign reuses and what is presentation only, plus the responsive matrix it was checked against:

- `docs/dashboard-ui-v2.md`, `docs/quotes-ui-v2.md`, `docs/jobs-ui-v2.md`, `docs/invoices-ui-v2.md`, `docs/delivery-notes-ui-v2.md`, `docs/settings-ui-v2.md`, `docs/email-ui-v2.md` (Inbox), `docs/approval-ui-v2.md`
- `docs/numbers-ui-v2.md`, `docs/customers-ui-v2.md`, `docs/suppliers-ui-v2.md`, `docs/purchase-orders-ui-v2.md`, `docs/sales-orders-ui-v2.md`, `docs/rfq-ui-v2.md`, `docs/schedule-ui-v2.md`, `docs/time-ui-v2.md`, `docs/reports-ui-v2.md`, `docs/ai-ui-v2.md`
- Admin: `docs/admin-activity-ui-v2.md`, `admin-data`, `admin-integrations`, `admin-iso`, `admin-security`, `admin-users`, `admin-xero` (all `docs/admin-*-ui-v2.md`)

## Implementation commits (from `git log --all -i --grep`)

- 2026-11-24/25 per-screen redesign batches: PR #616 Invoices, #617 Jobs, merged through `batch/redesign-3` to `-7`; screen PRs #629 admin-data, #630 rfq, #631 sales-orders, #632 delivery-notes, #633 ai, #634 admin-users, #635 admin-xero, #636 admin-security (merge commits 12311fc5, 88cd4a34, 358645dc, 23c5872b, 7c00006b, cd97f9b7, d736d17e, 9677c9d5)
- 8e088cfc Extract Quotes and Invoices presentation code to keep pages under their size ceilings
- e89e18c7 Premium sweep: skin old shared controls on v2 screens, Settings tabs, wire Schedule (#614); 1a3f081f skin review fixes (merged in 26aa4671, #641)
- aebf60fa Premium sweep 2 (Replay tour, switch and select restyle, setup guide)
- 461ba729 / 897b7775 (#753) "New design (all screens)" rollout switch
- 3f6c8753 Shared UI v2 components (SegmentedControl, Sheet, form fields, StatTile)
- 7810ea8b Go-live fixes, default-ON UI v2
- e2b86d8f, ab7fbbfc UI v2 skin (rem sizes, stacked records use StackedRows); e2e updates 20e7b6f9, e587f3cd
- 7b816767 Inbox on the new design

## Outstanding visual issues

1. **Tooly overlaps the right edge of rows and cards (deferred, not trivial).** `components/tooly/tooly-float.tsx` is a `fixed bottom-0 right-0 p-4` button (56 px plus a "Hide" chip, about 72 px wide and 90 px tall from the corner). `<main>` already has `pb-24`/`pb-28`, so the last row clears it at the end of the page, but while scrolling it covers the last value in a row or card at any width: seen over "Average days late" on Invoices at 1536, bottom-right stat tiles on Job Board and Quotes at 390 and 768, and the right end of Numbers rows. A right gutter on `<main>` would fix it but costs about 72 px of every screen, which is a lot at 390 px, so it needs a decision. Options: (a) gutter only from `desk:` up (`desk:pr-24`) and accept overlap on phones; (b) collapse Tooly to a small edge tab that expands on tap, so it only covers 24 px; (c) on phones, dock Tooly into the top bar. Nothing was changed. Note the raise-an-issue button and the Next dev badge (dev only) also sit bottom-left/right and should be considered in the same pass.
2. **Screenshot findings at 390 px.** No horizontal overflow on any of the 7 screens in light or dark (see `docs/screenshots/overflow-log.json`). On empty mock data the "Add your name" banner plus the setup guide push the page title and first content well below the fold on Settings and Quotes; stat tiles stack one per row on Quotes (long scroll) but two per row on Job Board, which is inconsistent.
3. Screenshots are mock data only (empty lists), so populated table and list layouts at 390 px (long customer names, many columns) were not exercised here; the per-screen matrices in the `*-ui-v2.md` notes cover those with fixtures.
