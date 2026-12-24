# Tolra SaaS Modules

Break work into these. Agents own one module at a time. Cross-module changes require a separate task that only updates interfaces.

## 1. Auth / Company / Users / Admin
- Allowed: `app/(dashboard)/admin/users/**`, `app/api/admin/**`, `lib/company.ts`, `lib/use-user.ts`, `lib/auth/**`, `lib/mfa-*`, `middleware.ts`, related components
- Goal: Stable multi-tenant login, MFA, permissions, company isolation. Freeze after verification.
- Interface: `getCompanyContext()`, `requireRole()`, user save/update functions.

## 2. Jobs / Schedule / Time / Workshop
- Allowed: `app/(dashboard)/jobs/**`, `app/(dashboard)/schedule/**`, `app/(dashboard)/time/**`, `lib/job-*`, `lib/machine-*`, `lib/time-*`, related components
- Goal: Extract board, status flows, machine plans, time sheets from god pages into components/hooks. Core workshop flow solid.
- Extracted Jobs board boundary: `lib/jobs/board-filters.ts`, `lib/jobs/board-data.ts`, `lib/jobs/status-flows.ts`, `components/jobs/job-board-cells.tsx`, `components/jobs/job-board-card.tsx`, `components/jobs/job-board-dialogs.tsx`.
- Also owns (read-only, off by default, admin and office): `lib/jobs/**` (planned vs actual #471: `planned-vs-actual*.ts`, `load-planned-vs-actual.ts`; NCR register #469: `ncr-register*.ts`, `load-ncr-register.ts`) and its UI `components/jobs/planned-vs-actual-panel.tsx`, `components/jobs/ncr-register.tsx`, `components/jobs/jobs-reports-settings-card.tsx`. The report functions are SELECT-only and write nothing; the reports (module 7) call them and never import internals beyond these.
- Cancelling (admin and office; also opened from Sales Orders): `lib/jobs/cancel-order.ts` (the only writer of a cancelled job or a cancelled order), `lib/jobs/board-tab.ts`, `components/jobs/cancel-order-dialog.tsx`. Every read of unfinished jobs, in any module, uses `isCancelledJob` or `NOT_CANCELLED_JOBS_FILTER` from `lib/job-status.ts`.

## 3. Quotes / RFQ / Sales Orders
- Allowed: `app/(dashboard)/quotes/**`, `app/(dashboard)/rfq/**`, `app/(dashboard)/sales-orders/**`, `lib/quote-*`, `lib/quotes/**`, `lib/rfq-*`, `components/quotes/**`, related
- Goal: Extract pricing, status, conversion logic.
- Current: `quotes/page.tsx` extracted quote model/pricing helpers (`lib/quotes/quote-model.ts`) and workflow action dialogs (`components/quotes/quote-action-dialogs.tsx`).
- Ticked rows together: quotes `lib/quotes/quote-bundle.ts`, `components/quotes/selected-quote-actions.tsx` and `quote-email-queue.ts`; sales orders `lib/sales-orders/ack-bundle.ts`, `lib/sales-orders/sales-order-row.ts`, `components/sales-orders/selected-order-actions.tsx` and `sales-order-email-queue.ts`. Convert checks the order as it is now: `lib/sales-orders/act-on-open-orders.ts`; Despatch and Put back to open: `lib/sales-orders/despatch-status.ts`. A cancelled or closed order (`isClosedOrder`) is never converted, despatched, acknowledged or given another customer PO. Nothing is sent before a person presses Send in the box that opens.

## 4. Invoices / Delivery Notes / Purchase Orders / Payments / Receivables
- Allowed: `app/(dashboard)/invoices/**`, `app/(dashboard)/delivery-notes/**`, `app/(dashboard)/purchase-orders/**`, related lib files (`invoice-*`, `lib/invoices/**`, `delivery-*`, `purchase-*`, `payments.ts`)
- Goal: Extract totals, linking, void/write-off, financial integrity. Lock after verification.
- Extracted Invoices boundary: `lib/invoices/invoice-model.ts`, `components/invoices/invoice-action-dialogs.tsx`, `components/invoices/invoice-payments-section.tsx`, `lib/invoices/record-payment.ts`, `components/invoices/extra-payment-question.tsx` (a payment above the balance).

## 5. Customers / Suppliers
- Allowed: `app/(dashboard)/customers/**`, `app/(dashboard)/suppliers/**`, related lib
- Goal: Simple CRUD + linking. Low risk.

## 6. Integrations (Xero, AI, Email, M365, Costing Engine, Resend)
- Allowed: `lib/integrations/**`, `lib/ai/**`, `lib/accounting/**`, `components/integrations/**`, `app/api/accounting/[provider]/[action]/route.ts`, related API routes, settings cards
- Goal: Isolated, off-by-default, feature-flagged per company. Deployed only when verified.
- Do not touch core financial or job logic.

## 7. Dashboard / Reports / Numbers / Shared UI
- Allowed: `app/(dashboard)/dashboard/**`, `app/(dashboard)/numbers/**`, `components/ui/**`, shared hooks, charts
- Goal: Read-only or thin. No business rules here.
- Reporting: revenue (PM-approved R0): `app/(dashboard)/reports/revenue/**`, `components/reports/revenue/**`, `lib/reports/revenue/**`. Read only, off by default, admin and office. Invoiced and cash basis shown separately and never added; quote pipeline never counted as revenue.
- Reporting, operations (#483, excluding revenue above): `app/(dashboard)/reports/page.tsx`, `components/reports/*` (cards and `reports-view.tsx`), top-level `lib/reports/*.ts` only, not `lib/reports/revenue/**` (`load-reports`, `reports-switch`, `on-time-completion`, `wip-ageing`, `machine-hours-variance`, `ncr-trend`, `last-despatch`). Read only (SELECT under the person's own session), off by default (`reports:on` marker in `hidden_nav`), admin and office. No costs shown. Figures come from `lib/jobs` functions (module 2); no business rules here beyond the report maths in `lib/reports`.

## 8. Database / Migrations / Releases
- Allowed: `supabase/**` ONLY when task explicitly says "migration allowed" and lists the file.
- Goal: Versioned, verified, never broken. Agents do not invent SQL.

## 9. ISO templates (PM-approved 6a)
- Allowed: `app/(dashboard)/admin/iso/**`, `components/iso/**`, `lib/iso/**`
- Goal: Admin-only, off by default, downloadable draft templates. No AI, no SQL, no saved documents. Outputs need company review and are not certification evidence.

## 10. Customer portal
- Allowed: `app/portal/**`, `app/api/portal/**`, `lib/portal/**`, `components/portal/**`, `tests/{unit,db,e2e}/portal-*`
- Goal: Customer sign-in, quotes and jobs view. Off by default: needs both the server flag `CUSTOMER_PORTAL_ENABLED` (exactly "true") AND the company switch. All authorisation lives in the release 154 functions (service role only).
- Rules: one generic refusal, and nothing ever says whether a contact, code, document or account exists. No TOTP. Never show the customer `sends` or `email`. Never log or audit an e-mail address, name, IP, code, ref or token. Sign-in e-mails go only through the platform's verified Resend sender (`EMAIL_FROM`); never through a company's Microsoft 365 mailbox and never written to `email_history`. The platform flag and the company switch are both enforced on the server before any portal work.
- Frozen elsewhere: `middleware.ts` belongs to module 1; any portal change to it is its own PR with explicit approval.

## 11. Tooly (scripted tours: admin, office, workshop)
- Allowed: `components/tooly/**` (the Tooly face and float; the tours are under `components/tooly/tour/**`), `tests/unit/tooly-*`
- Goal: a scripted tour per view that POINTS at screens and never clicks, saves or sends. Admin 23, office 17 and workshop 13 mandatory fixed steps (`tour-steps.ts`, `role-tour-steps.ts`); no AI, no quiz, no answers; works with AI off. A viewer has none.
- ON by default for every company (Rhys's decision; the exception to the off-by-default rule): no env var and no company marker is needed to see the tour. The only switch is the emergency server off switch `TOOLY_TOUR_DISABLED` (exactly "true" turns it off). The older `TOOLY_ADMIN_TOUR_ENABLED` and the markers `tooly-admin-tour:on`, `tooly-office-tour:on`, `tooly-workshop-tour:on` are no longer read.
- First sign-in (module H): the tour opens by itself for a person who has not seen it (no extra switch; the two switches above still decide whether it exists). Each step has a closed-by-default note "What happens here and how it gets produced" (`tour-notes.ts`, one per step id, pinned by a test). "Skip tour" closes it and saves the seen flag. Once seen, "Replay tour" is a shared action (`tour-replay.ts`: `requestTourReplay()`, answered by the host in `admin-tour.tsx`, which the shell mounts on every dashboard route) offered only in Account Settings, on any page (never the float, a Log out neighbour or middleware); replay starts at step 1 and does not clear the flag.
- Game look (default ON for every company and role; no marker needed; `tooly-game-tour:on` is kept as an export and decides nothing; `TOOLY_TOUR_DISABLED=true` still turns the whole tour off).
- Saved "done" flag: module 1 (`lib/auth/tour-flag.ts`, auth user_metadata plus a browser copy). This module only calls it.
- Mounting the tour in the shell, the float and dialog layering belong to the Shell (module 7) and are their own PR. Quiz results need their own table later (not allowed here).

## 12. Owner Home (platform owner's first screen)
- Allowed: `lib/platform/owner-home/**`, `components/platform/owner-home*.tsx`, `app/api/platform/owner-home/**`, `tests/unit/owner-home*`; and only the small gate in `app/platform/page.tsx` (it wraps the existing page, which is otherwise untouched).
- Goal: the platform owner's home at `/platform`: companies with status and counts, New company, Enter company, simple metrics. Read only, no AI, no e-mail, no SQL of its own.
- Off by default: the server env flag `PLATFORM_OWNER_HOME_ENABLED` (exactly "true"). Off means `/platform` is the existing company list.
- Counts: all come through `lib/platform/owner-home/counts.ts`; the Companies screen's counts function (release 164) joins there and nowhere else. Open issues are read defensively (0 if the table is absent).
- Reuses, never changes: `platform_list_organizations`, `platform_create_organization` (via `POST /api/platform/organizations`), `platform_enter_organization`.

## 14. Issues (Raise an issue and the owner inbox; modules C and E, release 165)
- Allowed: `components/issues/**`, `lib/issues/**`, `components/platform/issues-inbox.tsx`, `app/platform/issues/**`, `app/api/platform/issues/**`, `supabase/**/165_*` and `owner_issues_165.sql`, `tests/{unit,db}/*issues*`, `tests/db/owner-issues-165.test.ts`
- Goal: any signed-in person (every role) can tell the Tolra team something went wrong; the platform owner triages across all companies. In-app only: no e-mail, no AI.
- Off by default at two levels: the per-company marker `issues:on` in `hidden_nav` (enforced by `raise_issue` in the database and hides the button) AND, for the owner inbox, the server env flag `OWNER_ISSUES_ENABLED` (exactly "true").
- Data: `public.issues` (companies read only their own, no direct writes) and `public.issue_owner_notes` (owner notes and PR link; no browser grant or policy). Writes go only through `raise_issue`, `platform_list_issues` and `platform_update_issue`.
- Shell mount: one line in `components/dashboard-shell.tsx` (module 7) renders `RaiseIssueButton`; nothing else in the shell changes. The `/platform/issues` page is reached by URL; linking it from the Companies screen (`app/platform/page.tsx`) is a separate change.

## 15. Owner console: Companies (platform owner only)
- Allowed: `app/platform/**`, `app/api/platform/**`, `components/platform/**`, `lib/platform/**`, `tests/{unit,db,e2e}/platform-*`. `lib/server/platform.ts` (the owner guard) is shared: this module only calls it.
- Goal: screens for the platform owner (Rhys) across all companies: Companies (counts, Close or Reopen), then the issues inbox, metrics, roadmap and rollouts, each in its own PR. Every screen is off by default behind its own server flag (exactly "true"; after the owner guard the route answers 404 when off), uses the owner's OWN session and the release's database function (never the service role), sends no email and makes no AI call.
- Companies: flag `PLATFORM_COMPANIES_ENABLED`; needs release 164 (`platform_company_overview`, `platform_set_organization_status`). Nothing is deleted: Close only sets a company's status; it needs the typed name, a reason and an authenticator code under 15 minutes old.
- Fixes to the product stay PRs, tests and deploys: nothing here edits live code.

## 16. Worksheet builder (module K)
- Allowed: `lib/worksheet-builder/**`, `components/worksheet-builder/**`, `tests/unit/worksheet-builder-*`, `tests/postgres/worksheet-custom-170.proof.sql`, `docs/WORKSHEET_BUILDER.md`, and (release 170, a numbered phase after 167, not applied anywhere) `supabase/proposals/p170_worksheet_custom.sql`, `supabase/release/170_worksheet_custom.*`, `supabase/verify/worksheet_custom_170.sql`.
- Goal: a company designs its own job worksheet from a fixed palette of safe blocks; saved layouts sit beside Basic and JNR sheet in Print layout. Off by default (`worksheet-builder:on` in `hidden_nav`, admin).
- Rules: Basic and JNR sheet are not edited and stay the defaults (golden snapshot `tests/unit/__snapshots__/worksheet-builder-golden.test.ts.snap` is never updated to get a change through). Internal sign-off, traceability and inspection (and customer sign-off while its switch is on) cannot be removed. Custom fields live only in `jobs.worksheet_custom`; signed-off worksheets never change.
- Touches other modules only through these hooks, each a few lines: the Print layout picker and card (`components/print-layout-picker.tsx`, `components/print-layout-settings-card.tsx`, `lib/print-layout.ts` keeps the builder state when Company details is saved), the two print pages, the Settings page mount, and `components/job-worksheet-form.tsx` (one `JobCustomFields` mount, renders nothing unless the builder is on).

## Shared
- `lib/utils.ts`, types, zod schemas: only if the task lists them.
- Prefer new files under `lib/<module>/` or `components/<module>/` for extractions.

Future-proof: Each module exposes a small set of functions. Other modules call them; they never import internals.

## 15. Document templates (module J)
- Allowed: `components/pdf/templates/**`, `components/document-templates/**`, `lib/document-templates/**`, `docs/DOCUMENT_TEMPLATES.md`, `tests/unit/document-template-*`, `tests/support/document-template-fixtures.ts`, `tests/fixtures/document-templates/**`.
- Goal: each company picks one printed design per document type (quote, invoice, purchase order, delivery note). Off by default (company setting `documentTemplates.enabled`). Default `classic` is today's layout exactly (black and white); brand colours on Modern and Minimal are a separate per-company switch, off by default; issued documents keep the design they were created with; figures, VAT, totals, bank details, payment wording and numbering are identical in every design.
- Call-site only edits elsewhere: `components/pdf/*PDF.tsx` pass the design through, `lib/company.ts` (parse and keep the stored value), `lib/document-snapshot.ts` (stamp the snapshot date), `app/(dashboard)/settings/page.tsx` (mount the card), purchase-order and delivery-note pages (issue date). The job worksheet print layout is NOT part of this module.

## 13. Company look (installed app)
- Allowed: `lib/company-look/**`, `components/company-look/**`, `app/manifest.webmanifest/route.ts`, `app/api/pwa-icon/route.tsx`, `tests/unit/company-look-*`; plus the small wiring in `app/login/page.tsx`, `app/login/login-form.tsx` and `app/layout.tsx` (manifest link).
- Goal: each company's installed app (name, theme colour, icon) shows only that company's own look, taken from the same public sign-in branding; neutral Tolra otherwise.
- Off by default: needs the server env flag `BRANDED_APP_ENABLED` (exactly "true") AND the company's existing "Branded sign-in page" switch (active company only). No SQL (company profile is JSON), no AI, no email.
- Rules: only the public sign-in fields ever appear (name, tagline, primary colour, slug, version, logo). Unknown, inactive, opted-out and flag-off all give the same neutral answer. Branded responses are `private` with `Vary: Cookie`.
