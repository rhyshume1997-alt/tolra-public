/**
 * BOUNDARY (Numbers): the rows behind the last figures an admin saw, kept for a return visit or a change of months.
 * Inputs: the signed-in company and person, the months asked for, the rows of a finished load.
 * Outputs: the kept rows for exactly those months, else those of the shortest longer stretch (it holds every row the shorter one needs,
 * lib/numbers-figures.ts), else null.
 * Must not change: held in lib/dashboard-cache.ts, so in this tab's memory only, under company AND person, for five minutes, and
 * forgotten with the other kept lists (lib/kept-lists.ts). Only a load in which every list was read is kept. Rows read in an earlier
 * London month are never handed back: their months are no longer the ones asked for. Kept rows are only for showing, marked as updating,
 * until a fresh read is in; the caller checks that the person is an admin first.
 */
import { DASHBOARD_CACHE_TTL_MS, readDashboardCache, writeDashboardCache } from "@/lib/dashboard-cache";
import { toDateInput } from "@/lib/dates";
import { allRead, type NumbersRows } from "@/lib/numbers-figures";

const scopeOf = (userId: string, months: number) => `numbers:${userId}:${months}`;
const londonMonth = (date: Date) => toDateInput(date).slice(0, 7);

/** `stretches`: the months the page offers. */
export function readKeptNumbers(orgId: string | null, userId: string | null, months: number, stretches: readonly number[], now = new Date()): NumbersRows | null {
  if (!orgId || !userId) return null;
  for (const stretch of [...stretches].sort((a, b) => a - b)) {
    if (stretch < months) continue;
    const kept = readDashboardCache<NumbersRows>(orgId, scopeOf(userId, stretch), DASHBOARD_CACHE_TTL_MS, now.getTime());
    if (kept && londonMonth(kept.now) === londonMonth(now)) return kept;
  }
  return null;
}

export function writeKeptNumbers(orgId: string | null, userId: string | null, months: number, rows: NumbersRows, now = Date.now()): void {
  if (!orgId || !userId || !allRead(rows)) return;
  writeDashboardCache(orgId, scopeOf(userId, months), rows, now);
}
