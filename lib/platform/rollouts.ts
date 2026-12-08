// Platform owner Rollouts (module G). Inputs: the raw JSON body of POST /api/platform/rollouts, and what release 167's overview and apply functions
// return. Outputs: the catalogue of switches that can be rolled out, a checked input, whitelisted rows, fixed-wording refusals. Must not change:
// ONLY switches that already exist as "<name>:on" markers in organization_settings.hidden_nav are listed (their marker text is stored in companies'
// settings and is the same text as lib/reports/reports-switch.ts, lib/reports/revenue/revenue-switch.ts, lib/iso/iso-switch.ts,
// lib/jobs/planned-vs-actual-switch.ts, lib/jobs/ncr-register-switch.ts and components/tooly/tour/tour-switch.ts; tests pin each to its source);
// the list is also hard-coded in release 167's functions (a test pins the two together); nothing is on by default; no message from the database is
// ever shown; pure (no React, no I/O). The Sales Orders switch, Xero transfers, the customer portal and customer sign-off are NOT here: they are
// not plain markers (they clear another setting, or need the company's own second step and audit), so they stay with the company's admin.
// ONE grouped entry: "New design (all screens)", switch key NEW_DESIGN_SWITCH ("ui-v2:all"), which stands for every screen's own existing
// "ui-<screen>-v2:on" marker (NEW_DESIGN_MARKERS, pinned by a test to UI_V2_SKIN_ROUTES in components/ui/ui-v2-skin.tsx) and turns them on or
// off together. The database accepts it only once proposed release p183 (supabase/proposals/p183_rollouts_new_design.sql, which hard-codes the
// same 25 markers; a test pins them) is applied; until then it refuses "unknown switch" and nothing changes. p183's overview names the switch
// keys the database accepts ("switches"); 167's has no such key, so offeredSwitches() leaves "New design" off the screen until p183 is in. It never
// turns "reports:on" on.

export type RolloutSwitch = { marker: string; label: string; note: string };

/** The grouped "New design (all screens)" switch key. ON by default unless ui-v2:off (or per-screen :off markers) are present. */
export const NEW_DESIGN_SWITCH = "ui-v2:all";
export const NEW_DESIGN_OFF_MARKER = "ui-v2:off";

/** Every redesigned screen's own marker, in the order of UI_V2_SKIN_ROUTES (and of p183's list). */
export const NEW_DESIGN_MARKERS: readonly string[] = [
  "ui-jobs-v2:on", "ui-quotes-v2:on", "ui-customers-v2:on", "ui-invoices-v2:on", "ui-settings-v2:on", "ui-dashboard-v2:on", "ui-reports-v2:on",
  "ui-rfq-v2:on", "ui-purchase-orders-v2:on", "ui-suppliers-v2:on", "ui-delivery-notes-v2:on", "ui-approval-v2:on", "ui-time-v2:on", "ui-ai-v2:on",
  "ui-numbers-v2:on", "ui-email-v2:on", "ui-sales-orders-v2:on", "ui-schedule-v2:on", "ui-admin-activity-v2:on", "ui-admin-security-v2:on",
  "ui-admin-data-v2:on", "ui-admin-xero-v2:on", "ui-admin-integrations-v2:on", "ui-admin-users-v2:on", "ui-admin-iso-v2:on",
];

/** Per-screen opt-out markers, in the same order as NEW_DESIGN_MARKERS. */
export const NEW_DESIGN_OFF_MARKERS: readonly string[] = NEW_DESIGN_MARKERS.map((m) => m.replace(/:on$/, ":off"));

export const ROLLOUT_SWITCHES: readonly RolloutSwitch[] = [
  { marker: "reports:on", label: "Reports", note: "Operations reports (admin and office). Read only." },
  { marker: "reports-revenue:on", label: "Revenue reports", note: "Money figures, admin and office. Rhys's note: ask the company's accountant to sign off the first run." },
  { marker: "iso-templates:on", label: "ISO templates", note: "Draft ISO templates, admin only. Not certification evidence." },
  { marker: "job-time-variance:on", label: "Planned vs actual time", note: "Read-only panel on a job's worksheet." },
  { marker: "job-ncr-register:on", label: "NCR register", note: "Read-only non-conformance register on Jobs." },
  { marker: "tooly-admin-tour:on", label: "Tooly admin tour", note: "First-login tour for admins. Also needs the server flag TOOLY_ADMIN_TOUR_ENABLED." },
  { marker: NEW_DESIGN_SWITCH, label: "New design (all screens)", note: "The new look on every main screen (ON by default for every company). Turn OFF to restore the old look for a company; turn ON to clear any opt-out. Reports shows it only where Reports is also on." },
];

/** Every switch key the route accepts (the six markers and the grouped new-design key). */
export const ROLLOUT_MARKERS: readonly string[] = ROLLOUT_SWITCHES.map((s) => s.marker);
/** Every marker a company's "on" list may show: the six feature markers, legacy new-design :on markers, and new-design opt-out markers. */
export const ROLLOUT_COMPANY_MARKERS: readonly string[] = [
  ...ROLLOUT_MARKERS.filter((m) => m !== NEW_DESIGN_SWITCH),
  ...NEW_DESIGN_MARKERS,
  NEW_DESIGN_OFF_MARKER,
  ...NEW_DESIGN_OFF_MARKERS,
];
export const ROLLOUT_PHASE_MAX = 60;
export const ROLLOUT_COMPANIES_MAX = 200;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function switchLabel(marker: string): string {
  return ROLLOUT_SWITCHES.find((s) => s.marker === marker)?.label ?? marker;
}

/** The switches the screen offers: the six always (release 167 accepts them); "New design" only when the database's overview names it (p183). */
export function offeredSwitches(dbSwitches: readonly string[] | null | undefined): readonly RolloutSwitch[] {
  return ROLLOUT_SWITCHES.filter((s) => s.marker !== NEW_DESIGN_SWITCH || Boolean(dbSwitches?.includes(NEW_DESIGN_SWITCH)));
}

/** The markers a switch key covers: the 25 screen markers for the new design, otherwise the one feature marker. */
export function switchMarkers(marker: string): readonly string[] {
  return marker === NEW_DESIGN_SWITCH ? NEW_DESIGN_MARKERS : [marker];
}

/** Whether a company has a switch: feature switches default OFF; New design defaults ON unless ui-v2:off or per-screen :off markers are present. */
export function switchState(on: readonly string[], marker: string): "on" | "partly" | "off" {
  if (marker === NEW_DESIGN_SWITCH) {
    if (on.includes(NEW_DESIGN_OFF_MARKER)) return "off";
    const offCount = NEW_DESIGN_OFF_MARKERS.filter((m) => on.includes(m)).length;
    if (offCount === 0) return "on";
    return offCount === NEW_DESIGN_OFF_MARKERS.length ? "off" : "partly";
  }
  const markers = switchMarkers(marker);
  const have = markers.filter((m) => on.includes(m)).length;
  return have === 0 ? "off" : have === markers.length ? "on" : "partly";
}

export type RolloutInput = { switchMarker: string; organizationIds: string[]; on: boolean; phase: string };
export type RolloutCheck = { ok: true; value: RolloutInput } | { ok: false; error: string };

/** A listed switch, 1 to 200 distinct companies, on or off, and an optional phase label. Unknown keys are refused. */
export function checkRolloutInput(body: unknown): RolloutCheck {
  const bad = (error: string): RolloutCheck => ({ ok: false, error });
  if (!body || typeof body !== "object" || Array.isArray(body)) return bad("Choose a switch and the companies.");
  const { switchMarker, organizationIds, on, phase, ...rest } = body as Record<string, unknown>;
  if (Object.keys(rest).length > 0) return bad("Choose a switch and the companies.");
  if (typeof switchMarker !== "string" || !ROLLOUT_MARKERS.includes(switchMarker)) return bad("That is not a switch that can be rolled out.");
  if (typeof on !== "boolean") return bad("Say whether to turn it on or off.");
  if (!Array.isArray(organizationIds) || organizationIds.length < 1) return bad("Choose at least one company.");
  if (organizationIds.length > ROLLOUT_COMPANIES_MAX) return bad(`Choose no more than ${ROLLOUT_COMPANIES_MAX} companies at once.`);
  if (organizationIds.some((x) => typeof x !== "string" || !UUID.test(x))) return bad("Choose companies from the list.");
  const ids = (organizationIds as string[]).map((x) => x.toLowerCase());
  if (new Set(ids).size !== ids.length) return bad("Each company can be chosen once.");
  if (phase !== undefined && typeof phase !== "string") return bad("The phase must be text.");
  const label = (typeof phase === "string" ? phase : "").trim();
  if (label.length > ROLLOUT_PHASE_MAX) return bad(`Keep the phase name to ${ROLLOUT_PHASE_MAX} characters or fewer.`);
  return { ok: true, value: { switchMarker, organizationIds: ids, on, phase: label } };
}

export type RolloutCompany = { organizationId: string; name: string; slug: string; status: string; on: string[] };
export type RolloutLogRow = { id: string; createdAt: string; actorEmail: string; switchMarker: string; turnedOn: boolean; phase: string; orgNames: string[]; changed: number };
/** `switches`: the switch keys the database says it accepts (p183 onward), or null when it does not say (release 167). */
export type RolloutOverview = { companies: RolloutCompany[]; log: RolloutLogRow[]; switches: string[] | null };

/** The database's overview, whitelisted. Only listed markers (the six and the 25 new-design ones) are kept in a company's "on" list. Null when it is not the expected shape. */
export function parseRolloutOverview(data: unknown): RolloutOverview | null {
  if (!data || typeof data !== "object") return null;
  const d = data as Record<string, unknown>;
  if (!Array.isArray(d.companies) || !Array.isArray(d.log)) return null;
  const companies: RolloutCompany[] = [];
  for (const row of d.companies) {
    if (!row || typeof row !== "object") continue;
    const r = row as Record<string, unknown>;
    if (typeof r.organization_id !== "string" || typeof r.name !== "string" || typeof r.slug !== "string" || typeof r.status !== "string") continue;
    companies.push({ organizationId: r.organization_id, name: r.name, slug: r.slug, status: r.status, on: Array.isArray(r.on) ? r.on.filter((x): x is string => typeof x === "string" && ROLLOUT_COMPANY_MARKERS.includes(x)) : [] });
  }
  const log: RolloutLogRow[] = [];
  for (const row of d.log) {
    if (!row || typeof row !== "object") continue;
    const r = row as Record<string, unknown>;
    if (typeof r.id !== "string" || typeof r.created_at !== "string" || typeof r.actor_email !== "string" || typeof r.switch !== "string" || typeof r.turned_on !== "boolean" || typeof r.changed !== "number") continue;
    log.push({ id: r.id, createdAt: r.created_at, actorEmail: r.actor_email, switchMarker: r.switch, turnedOn: r.turned_on, phase: typeof r.phase === "string" ? r.phase : "",
      orgNames: Array.isArray(r.org_names) ? r.org_names.filter((x): x is string => typeof x === "string") : [], changed: r.changed });
  }
  const switches = Array.isArray(d.switches) ? d.switches.filter((x): x is string => typeof x === "string" && ROLLOUT_MARKERS.includes(x)) : null;
  return { companies, log, switches };
}

export type RolloutResult = { logId: string; switchMarker: string; turnedOn: boolean; requested: number; changed: number };

/** The apply function's answer, whitelisted. Null when it is not the expected shape. */
export function parseRolloutResult(data: unknown): RolloutResult | null {
  if (!data || typeof data !== "object") return null;
  const d = data as Record<string, unknown>;
  if (typeof d.log_id !== "string" || typeof d.switch !== "string" || typeof d.turned_on !== "boolean" || typeof d.requested !== "number" || typeof d.changed !== "number") return null;
  return { logId: d.log_id, switchMarker: d.switch, turnedOn: d.turned_on, requested: d.requested, changed: d.changed };
}

export type RolloutRefusal = { status: number; error: string };

/** Fixed wording for what the database refused. Nothing was changed in any of these cases (one transaction). */
export function rolloutRefusal(error: { code?: string | null; hint?: string | null } | null | undefined): RolloutRefusal {
  if (error?.code === "22023" && error.hint === "unknown_switch") return { status: 400, error: "That is not a switch that can be rolled out." };
  if (error?.code === "22023" && error.hint === "company_not_active") return { status: 409, error: "A switch can only be turned on for an active company. Nothing was changed." };
  if (error?.code === "22023") return { status: 400, error: "Check the switch, the companies and the phase name. Nothing was changed." };
  if (error?.code === "P0002") return { status: 404, error: "A chosen company was not found. Reload the page. Nothing was changed." };
  if (error?.code === "42501") return { status: 403, error: "Forbidden" };
  return { status: 500, error: "Couldn't change the switch. Nothing was changed; check the log before trying again." };
}
