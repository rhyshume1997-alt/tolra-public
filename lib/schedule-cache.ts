/**
 * BOUNDARY (module 2, Machine Schedule): the schedule a person last saw, kept in this tab's memory, and which reads of it are too old to use.
 * Inputs: the signed-in company's and person's ids with the schedule as it was read; every change made on the page; a start for every read.
 * Outputs: the schedule kept for exactly that company and that person, or null (nothing kept, older than 30 minutes, or an id missing); whether
 * a finished read may still be used.
 * Must not change: never written to disk, and separate from the offline copy (lib/offline, snapshot "schedule"); never given to another company
 * or another person; never older than 30 minutes; a change, a failed load or a sign-out drops everything kept, and a read that started before it
 * is never used. What is kept is for showing only (components/quotes/list-until-fresh.tsx), never for acting on.
 */
import { keptList } from "@/lib/kept-lists";
import type { fetchSchedule } from "@/lib/machine-schedule";

export const SCHEDULE_CACHE_TTL_MS = 30 * 60_000;
const MAX_ENTRIES = 4;

/** The machines, bookings and jobs, as lib/machine-schedule reads them. */
export type ScheduleRows = Awaited<ReturnType<typeof fetchSchedule>>;

type Id = string | null | undefined;

const entries = new Map<string, { storedAt: number; rows: ScheduleRows }>();
/** Counts the changes and sign-outs in this tab: a read that was running at one of them may hold the rows from before it. */
let changes = 0;

const keyOf = (orgId: Id, userId: Id): string | null => (orgId && userId ? `${orgId}::${userId}` : null);

/** The schedule this person last saw in this company, or null when there is none from the last 30 minutes. */
export function readScheduleCache(orgId: Id, userId: Id, now = Date.now()): ScheduleRows | null {
  const key = keyOf(orgId, userId);
  const entry = key ? entries.get(key) : undefined;
  if (!key || !entry) return null;
  const age = now - entry.storedAt;
  if (age < 0 || age > SCHEDULE_CACHE_TTL_MS) {
    entries.delete(key);
    return null;
  }
  return entry.rows;
}

/** Keeps a schedule just read from the server for this person in this company (bounded in memory). */
export function writeScheduleCache(orgId: Id, userId: Id, rows: ScheduleRows, now = Date.now()): void {
  const key = keyOf(orgId, userId);
  if (!key) return;
  entries.delete(key);
  entries.set(key, { storedAt: now, rows });
  while (entries.size > MAX_ENTRIES) {
    const oldest = entries.keys().next().value;
    if (oldest === undefined) break;
    entries.delete(oldest);
  }
}

/** Forgets every kept schedule and makes any read already on its way too old to use. For a change, a failed load, and signing out. */
export function clearScheduleCache(): void {
  changes += 1;
  entries.clear();
}

keptList(() => clearScheduleCache());

/** Call when a read of the schedule starts; `land()` when its rows arrive: false when a change was made meanwhile, so they may not be used. */
export function beginScheduleRead(): { land: () => boolean } {
  const before = changes;
  return { land: () => changes === before };
}

/**
 * Makes one change to a booking or a machine. What is kept goes at once, and again when the answer is in: a read made in between may hold the
 * rows from before the change. Also when it failed: the change can have been made although its answer was lost.
 */
export async function scheduleChange<T>(change: () => Promise<T>): Promise<T> {
  clearScheduleCache();
  try {
    return await change();
  } finally {
    clearScheduleCache();
  }
}
