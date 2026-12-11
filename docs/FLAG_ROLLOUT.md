<!--
BOUNDARY: documentation only. Inputs: the switches as they exist on main and the open PRs listed below (as read from GitHub). Outputs: a
checklist for turning each switch on. It changes no code, no flag and no company setting. Do not treat it as approval to turn anything on.
Keep it in step with docs/MODULES.md. PR states were read from GitHub on 2026-11-18; re-check them before relying on this.
-->

# Flag rollout checklist

Every switch below is OFF by default, except the Tooly tour in section 6 (ON by default by Rhys's decision, with an emergency off switch). Nothing is turned on by this document. Turning one on is a separate, explicit step that needs the approval named under it.

Approver: "Rhys" is the project owner and PM named in `docs/release/KNOWN-LIMITATIONS-AND-RECOVERY.md`. Where a company switch is involved, the company's own admin flips it, but only after Rhys's approval.

Common steps for every flag (do not skip):

1. The listed PRs are merged to `main` and CI is green on `main`.
2. Preview deployment built from that `main`, with the company switch OFF first, then ON for one test company only.
3. Rhys approves in writing (PR comment or message) naming the flag and the company.
4. Turn it on for one company, check, then widen. Turning it off again is the rollback.

---

## Database releases on production (as of 24 Nov 2026)

Read-only checks on quoteflow-prod (project qngvemzbdsvtydkbplpo), reported by Rhys. This records what he reported; nothing here applies or changes anything.

| Release | State on production | Verify result |
|---|---|---|
| 163 chase steps atomic | installed | all true (8) |
| 164 platform companies | installed | all true (9) |
| 165 owner issues | installed | all true (11) |
| 167 roadmap and rollouts | installed | all true (10) |
| 170 worksheet custom | applied 23 Nov 2026 at 23:10 with Rhys's yes; release file sha256 `41fedfd5aa49...efbea`; one transaction | all true (8 of 8); all 24 existing jobs have `worksheet_custom` = `{}` |

Nothing from 163 to 170 is left to apply. Applying these switched nothing on: the worksheet builder is still OFF. Releases 096 to 160 were NOT checked beyond their prerequisites existing, so this document says nothing about whether they are applied.

---

## 1. Reports (operations reports, module 7)

- **Current state:** OFF. Per-company marker `reports:on` in `organization_settings.hidden_nav`; absent means off (`lib/reports/reports-switch.ts`). Admin and office only.
- **PRs that must merge first:** none outstanding. [#544](https://github.com/rhyshume1997-alt/tolra-public/pull/544) (Retry on Reports and Revenue, Revenue link, browser acceptance spec) is merged (2026-11-17). Also on main: #483 (reports), #490 (access gate), #501 (menu link), #503 (settings switch).
- **Check on Preview:**
  - Switch OFF: `/reports` shows "Reports are switched off for your company." and no report data loads; the menu link is hidden.
  - Switch ON: admin and office see the page; workshop and viewer are redirected to `/dashboard`.
  - No costs are shown anywhere; figures match the Jobs pages for the same job.
  - Retry works after a forced load failure.
  - `tests/e2e/reports.spec.ts` passes against the Preview.
- **Approve before on:** Rhys.

## 2. Revenue (reports, module 7)

- **Current state:** OFF. Per-company marker `reports-revenue:on` in `hidden_nav` (`lib/reports/revenue/revenue-switch.ts`). Admin and office only. Separate from the Reports switch.
- **PRs that must merge first:** none outstanding. [#544](https://github.com/rhyshume1997-alt/tolra-public/pull/544) (adds the Revenue link and the acceptance spec) is merged. Reports (section 1) should be proven first because Revenue is reached from the same area.
- **Check on Preview:**
  - Switch OFF: "Revenue reports are switched off for your company."
  - Invoiced basis and cash basis are shown separately and never added together; quote pipeline is never counted as revenue.
  - A person with the "invoices" section hidden sees the "Invoices are hidden" notice, never a 0 figure.
  - Totals agree with the invoice list and payments for a test company, to the penny.
  - `tests/e2e/revenue.spec.ts` passes against the Preview.
- **Approve before on:** Rhys. Because these are money figures, also ask the company's accountant or finance owner to sign off the first run.

## 3. ISO templates (module 9)

- **Current state:** OFF. Per-company marker `iso-templates:on` in `hidden_nav` (`lib/iso/iso-switch.ts`). Admin only.
- **PRs that must merge first:** none outstanding. [#545](https://github.com/rhyshume1997-alt/tolra-public/pull/545) (on/off switch and "Records present" wording, consolidating #511 and #514) is merged (2026-11-17). #511, #514 and #512 are still open drafts that #545 supersedes; they are not needed and should be closed unmerged by Rhys. On main the switch card is rendered from `components/iso/iso-pack-view.tsx`, so #512 (Settings mount) is not required for the switch to have a screen; confirm this on Preview.
- **Check on Preview:**
  - Switch OFF: the ISO page shows the off notice.
  - Switch ON: admin only; office, workshop and viewer cannot open it.
  - The gap checklist says "Records present", not a bare "Met".
  - Downloads are draft templates; each carries the wording that it needs company review and is not certification evidence.
  - No AI, no saved documents.
  - `tests/e2e/iso-templates.spec.ts` passes against the Preview.
- **Approve before on:** Rhys (wording of the checklist and templates is customer-facing).

## 4. Customer portal (module 10)

- **Current state:** OFF at two levels. The server flag `CUSTOMER_PORTAL_ENABLED` must be exactly `"true"` (unset is off; `lib/portal/flag.ts`). The company switch (release 154 functions, off by default) must also be on. Both are enforced on the server.
- **PRs that must merge first:**
  - [#546](https://github.com/rhyshume1997-alt/tolra-public/pull/546) (staff admin, release 154 database proofs, browser acceptance) is merged (2026-11-18), as is #500 (staff administration, unmounted). Nothing further needed from these.
  - [#526](https://github.com/rhyshume1997-alt/tolra-public/pull/526) (mounts Portal contacts on a saved customer, module 5), so staff can invite someone. Still an open draft, and its base is `feat/portal-staff` (already merged via #500), so it needs retargeting to `main` before it can land. Portal contacts are not mounted on Customers on main yet.
  - [#528](https://github.com/rhyshume1997-alt/tolra-public/pull/528) (browser acceptance) is an open draft already included in #546; it does not need to merge separately.
  - [#527](https://github.com/rhyshume1997-alt/tolra-public/pull/527) (browser acceptance of the Customers contacts mount, open draft) comes after #526, not before.
  - Release 154 (`supabase/release/154_customer_portal_signin.release.sql`) applied to the database. Migrations need explicit release approval; this document does not authorise it.
  - Already on main: #495, #498, #499, #505, #520.
- **Check on Preview:**
  - Server flag unset: every portal route refuses with the single generic refusal.
  - Server flag `"true"` but company switch off: still refused, and the refusal does not say whether the contact, code or company exists.
  - Both on, one test company: a contact is invited, receives the sign-in e-mail from the platform's verified Resend sender (`EMAIL_FROM`, not a company mailbox), signs in, sees only their own quotes and jobs, signs out.
  - Wrong code, reused code and rate-limit boundaries all give the same generic refusal.
  - No e-mail address, name, IP, code, ref or token appears in logs or audit rows; the customer never sees `sends` or `email`.
  - `middleware.ts` is unchanged by this rollout (it belongs to module 1).
- **Approve before on:** Rhys for the platform flag on Vercel (Preview first, then Production) and for the company switch.

## 5. Accounting transfers (Xero; module 6)

- **Current state:** OFF per company. The Xero transfer switch is `xero_transfer_hold.enabled`, created by release 149 with every existing company set to `false` ("installed off"). The app treats a missing function, row or read error as OFF (`lib/integrations/xero/launch-hold.ts`). Sage and QuickBooks offer connections and read-only invoice checks only; they do not send.
- **PRs that must merge first:** no PR is a hard prerequisite. #510 is not enough on its own to turn this on. Release 149 is already in the repo, but it must be confirmed applied to the target database (the release preflight rows say so). [#510](https://github.com/rhyshume1997-alt/tolra-public/pull/510) (open draft) only adds browser acceptance for Xero organisation confirmation. Turning transfers on also depends on the Preview checks below, the NOT VERIFIED switch-off rules being checked, and Rhys's approval. The Sage and QuickBooks PRs ([#518](https://github.com/rhyshume1997-alt/tolra-public/pull/518), [#523](https://github.com/rhyshume1997-alt/tolra-public/pull/523), [#524](https://github.com/rhyshume1997-alt/tolra-public/pull/524)) are not needed for Xero transfers. They are all open drafts (#523 is stacked on #518); keep them out of this rollout unless Rhys says otherwise. [#517](https://github.com/rhyshume1997-alt/tolra-public/pull/517) is "DO NOT MERGE" (open draft).
- **Check on Preview:**
  - Switch OFF: nothing is sent or retried; the message "Xero transfers are off for this company" shows.
  - Turning ON needs the company's second sign-in step on and an authenticator code from the last 15 minutes (release 149).
  - Mapping shows "Mapped" (no outstanding accounts or tax rates) for the test company.
  - Use a Xero demo organisation, not a live one. Send one invoice and confirm the Xero record matches the Tolra invoice (contact, lines, VAT, total).
  - Switch OFF in the middle of a send: the next provider call is not made and the row goes back to pending.
  - Known gap: the exact switch-off rules (including whether a fresh code is needed) are marked NOT VERIFIED in `docs/release/KNOWN-LIMITATIONS-AND-RECOVERY.md`; check the function before relying on it.
- **Approve before on:** Rhys, separately for each company. Do not turn it on "to test" on a live company. Rolling back release 149 itself also needs Rhys's separate approval.

## 6. Tooly tours (module 11)

- **Current state:** ON by default for every company (Rhys's decision; the one switch in this document that is not off by default). No env var and no company marker is needed. The emergency off switch is the server env var `TOOLY_TOUR_DISABLED`, exactly `"true"` (`components/tooly/tour/tour-switch.ts`); set it in Vercel and redeploy to turn the tour off for everyone. The older `TOOLY_ADMIN_TOUR_ENABLED` and the three `tooly-*-tour:on` markers are no longer read. A viewer never gets a tour.
- **What it is:** a fixed script of plain-words steps (admin 23, office 17, workshop 13) that points at screens and never clicks, saves or sends. No AI, no keys, no new table. It opens by itself the first time a person signs in. Each step has a note ("What happens here and how it gets produced") they can open. A person who skips or finishes it is not shown it again (the saved flag in `lib/auth/tour-flag.ts`), and can replay it from a small button on the Dashboard.
- **Check on Preview:**
  - Nothing set: an admin, an office user and a workshop user each see their own tour (23, 17 and 13 steps) the first time they sign in; a viewer sees none.
  - `TOOLY_TOUR_DISABLED=true`: nothing shows for anyone.
  - Office and workshop: a page switched off for the person (Admin > Users > Page access, or the company menu) is skipped or named as off, never walked to.
  - Skip tour, then reload: the tour does not come back, and a Replay tour button shows in Account Settings (on any page). Replay starts at step 1.
  - Open the note on a step: it explains the step and closes again on the next step.
- **Game look:** a third, separate company marker `tooly-game-tour:on` switches the full-screen look on (dimmed page, spotlight, Tooly and a speech bubble). It does not make a tour appear on its own. Check on Preview with the env flag, a view marker and this marker: the page is dimmed and a click on it does nothing, the spotlight follows each step, the bubble moves clear of the thing pointed at, Skip tour and Replay still work, and with the marker removed the small card comes back.
- **Approve before on:** Rhys (the wording is staff-facing, and turning it on is a Vercel env change plus a company setting).

## 7. Owner console: Companies (module 15)

- **Current state:** OFF. One server flag, `PLATFORM_COMPANIES_ENABLED` (exactly "true"); with it off the two routes answer 404 (to a platform owner; anyone else is refused by the owner guard first) and the panel renders nothing. Platform owners only (the existing `/platform` guard).
- **What it is:** a Companies card on `/platform`: every company with its people, jobs and invoices (issued ones separately), and Close or Reopen per company. Close needs the company's exact name typed, a reason and an authenticator code under 15 minutes old, and is refused for the company the owner is inside. Nothing is deleted; Reopen undoes a Close.
- **Needs:** release 164 applied on that database. It is applied and verified on production (quoteflow-prod) as of 24 Nov 2026: see "Database releases on production" above. The panel shows "Couldn't load the company counts" on a database without it.
- **Check on Preview:** flag unset: nothing shows and `/api/platform/companies` answers 404. Flag on, signed in as a platform owner at the second step: counts are right; Close with a wrong name is refused; Close then Reopen round-trips; a company admin cannot call either route.
- **Approve before on:** Rhys (Close locks a live company's staff out at once).

## 8. New design, all screens (UI v2; owner console Rollouts, module G)

- **Current state:** OFF for every company. Each main screen has a finished redesign behind its own company marker `ui-<screen>-v2:on` in `hidden_nav` (25 markers; the list is `UI_V2_SKIN_ROUTES` in `components/ui/ui-v2-skin.tsx`). Absent means the old look. Settings > Costing is the one card already drawn in the new look for everyone (it was built only with the new components), which is why it looks different from the rest today.
- **What it is:** one entry on Platform > Rollouts, "New design (all screens)" (switch key `ui-v2:all`, `NEW_DESIGN_SWITCH` in `lib/platform/rollouts.ts`). Turning it on for chosen companies sets all 25 markers together; turning it off removes all 25. Each company shows On, Partly on or Off. One log row per change. It changes how screens look, not what they do or who can see them. It never turns Reports on: the Reports screen's new look (`ui-reports-v2:on`) shows only where Reports (`reports:on`, section 1) is also on.
- **Needs, in order:**
  1. This change merged to `main`, CI green.
  2. `PLATFORM_ROLLOUTS_ENABLED` exactly `"true"` on the environment, and release 167 applied on that database (the Rollouts screen itself).
  3. Proposed release 183 applied on that database: `supabase/proposals/p183_rollouts_new_design.sql` (rollback `p183_rollouts_new_design.rollback.sql`, rehearsal and verify block in `p183_rollouts_new_design.rehearsal.md`). Until it is, the screen does not offer the entry (it says it becomes available once release 183 is applied). Before applying: rehearse 183 on a Supabase scratch project (outstanding; see the rehearsal note). Applying 183 on production needs Rhys's yes on that exact file after a fresh backup; it switches nothing on by itself.
- **Check on Preview:**
  - Entry OFF for the test company: every screen shows the old look.
  - Turn it on for "Tolra Test Workshop" only: Jobs, Quotes, Customers, Invoices, Settings, Dashboard and the rest show the new look for that company; another company still sees the old look. The company shows "On" on Rollouts.
  - Reports: with `reports:on` off the Reports screen stays off; with it on, Reports shows the new look.
  - Turn it off: every screen is back to the old look at the next load, and the company shows "Off".
  - A company with only some markers (set by hand) shows "Partly on"; turning on adds only the missing ones.
  - The rollout log shows one "New design (all screens)" row per change, with who, when and which companies.
- **Approve before on:** Rhys, per company. Start with the test company, then one real company, then widen. Turning it off is the rollback; rolling back release 183 itself does not remove markers already set, so turn the entry off everywhere first (the rollback's notice names any company still on, and the rehearsal note has the one-line clean-up).

---

## Not covered

- AI helper, AI assistant, AI finance check, e-mail and Microsoft 365 switches are also off by default but were not in the request. [#551](https://github.com/rhyshume1997-alt/tolra-public/pull/551) (Tooly Step 2: Tooly as the AI helper face) is open (not draft, not merged) as of 2026-11-18; it has no checklist here.
- This list was built from the repo and PR titles and states read from GitHub. PR contents were not reviewed, so "must merge first" is the best reading of the titles and stacking notes. Rhys should confirm it before anyone relies on it.
