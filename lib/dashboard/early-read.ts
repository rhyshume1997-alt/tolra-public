/**
 * BOUNDARY (module 7, Dashboard): the first screen's reads, begun before the page is there: at the tap that opens it, behind the choice of view, or
 * while a refresh is still confirming the person (lib/early-read.ts, lib/confirmed-reads.ts).
 * Inputs: the view, the company, the person. Outputs: `earlyRead` for the menu and the app's opening; the names of the parts, so the page
 * (lib/dashboard/use-overview.ts) finds what is on its way or in already.
 * Must not change:
 * - each view asks only what its own page asks, with the same functions: the owner's Today; the workshop's and viewer's own figures, which hold no
 *   money and no quotes; for the office only its Needs Checking list, which holds no amount. The office's quote figures wait for the page itself,
 *   because which pages an office person may open is not known until they are confirmed;
 * - a tile this device knows to be hidden is not read. That is a hint: the page asks by itself for whatever it finds missing;
 * - what fails here is not in hand and is never the page's answer: the page asks for it once itself (lib/dashboard/dashboard-reads `begunEarly`);
 * - nothing is shown, kept or put on the device here, and the day is part of the question: another day's figures have other dates;
 * - so is the number of changes to invoices, payments, delivery notes and purchase orders noted by their own list pages in this tab: one noted after the reads began and
 *   before the page is drawn makes the page ask by itself, as it would have without them.
 */
import type { AttentionRole, AttentionSection } from "@/lib/attention-items";
import { loadAttention } from "@/lib/attention-load";
import { createDashboardReads, type DashboardReads } from "@/lib/dashboard/dashboard-reads";
import { loadToday, todayFailed, type TileKeys } from "@/lib/dashboard/load-overview";
import { loadWorkshopData, workshopFailed } from "@/lib/dashboard/load-workshop";
import { stoppable } from "@/lib/dashboard/queries";
import { dashboardTileKeysFor } from "@/lib/dashboard-tiles";
import { toDateInput } from "@/lib/dates";
import type { PageRead } from "@/lib/early-read";
import { module4Changes } from "@/lib/invoices/invoice-cache";
import { cleanColumns, columnVisibility, deviceViewStorageKey, effectiveHidden, getOrgSettingsSnapshot, orgSettingsStorageKey } from "@/lib/org-settings";
import { supabase } from "@/lib/supabase";

export const DASHBOARD_PATH = "/dashboard";
export const dashboardQuestion = (role: string, day = toDateInput(new Date())) => `the ${role} dashboard on ${day}, after ${module4Changes()} changes`;

/** The tiles with a figure on the owner's first screen, and the workshop's tiles that are read together. */
export const TODAY_KEYS = ["leaks", "needs-attention", "money-owed", "money-by-age", "quote-pipeline"];
export const WORKSHOP_KEYS = dashboardTileKeysFor("workshop").filter((key) => key !== "needs-attention" && key !== "whole-floor");

/** What a part is called. `wanted`: its tiles, sorted, with a space between (lib/dashboard/use-loaded useWantedKeys). */
export const overviewPart = (office: boolean, name: string, wanted: string) => `${office ? "office" : "admin"}:${name}:${wanted}`;
export const workshopPart = (wanted: string) => `workshop:${wanted}`;
export const ATTENTION_PART = "attention";

export const tileSet = (wanted: string): TileKeys => new Set(wanted.split(" ").filter(Boolean));

const attentionFailed = (sections: AttentionSection[]) => sections.some((section) => section.failed);

/** The attention list from this visit's shared reads. */
export const attentionFrom = (reads: DashboardReads, client: NonNullable<typeof supabase>, role: AttentionRole) =>
  reads.part(ATTENTION_PART, () => loadAttention(client, role, { jobs: reads.activeJobs, archived: reads.archived }), attentionFailed);

const stored = (key: string | null): unknown => {
  try {
    return JSON.parse((key && window.localStorage.getItem(key)) || "{}");
  } catch {
    return {};
  }
};

/** The tiles as this device last knew them to be shown: the settings read already, else the copy from the last visit. */
function shownHere(userId: string, orgId: string): (key: string) => boolean {
  const settings = getOrgSettingsSnapshot();
  if (settings.loaded) return columnVisibility("dashboard", effectiveHidden(settings, "dashboard"));
  const company = stored(orgSettingsStorageKey(userId, orgId)) as { hiddenColumns?: unknown };
  return columnVisibility("dashboard", effectiveHidden({ hiddenColumns: cleanColumns(company.hiddenColumns), deviceColumns: cleanColumns(stored(deviceViewStorageKey(userId, orgId))) }, "dashboard"));
}

export function askDashboard(database: NonNullable<typeof supabase>, role: AttentionRole, { userId, orgId }: { userId: string; orgId: string }, signal: AbortSignal) {
  const client = stoppable(database, signal) as NonNullable<typeof supabase>;
  const reads = createDashboardReads(client);
  const isShown = shownHere(userId, orgId);
  const wanted = (keys: string[]) => keys.filter(isShown).sort().join(" ");
  const parts: Array<Promise<unknown>> = [];
  if (role === "admin") {
    const keys = wanted(TODAY_KEYS);
    parts.push(reads.part(overviewPart(false, "today", keys), () => loadToday(reads, tileSet(keys)), (data) => todayFailed(data, tileSet(keys))));
  } else if (role !== "office") {
    const keys = wanted(WORKSHOP_KEYS);
    parts.push(reads.part(workshopPart(keys), () => loadWorkshopData(client, userId, reads.activeJobs, tileSet(keys)), workshopFailed));
  }
  if (isShown("needs-attention") || (role === "admin" && isShown("leaks"))) parts.push(attentionFrom(reads, client, role));
  reads.begunEarly();
  let settled = false;
  const answer = Promise.all(parts);
  const done = () => { settled = true; };
  answer.then(done, done);
  /** `settled`: nothing more is on its way. */
  return { reads, answer, settled: () => settled };
}
export type DashboardAsk = ReturnType<typeof askDashboard>;

const VIEWS = ["admin", "office", "workshop", "viewer"];

export const earlyRead: PageRead<DashboardAsk> = {
  question: ({ role }) => (supabase && role && VIEWS.includes(role) ? dashboardQuestion(role) : null),
  ask: ({ role, userId, orgId }, signal) => askDashboard(supabase!, role as AttentionRole, { userId, orgId }, signal),
};
