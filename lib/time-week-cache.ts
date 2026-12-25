/**
 * BOUNDARY (module 2, Weekly hours): the weeks a person last looked at on "This week", kept in this tab's memory, and which reads of a week
 * are too old to keep.
 * Inputs: the signed-in company's and person's ids, the week, whose week it is (null: everyone the person may see), and the week as it was
 * read; a start for every read; every change to time or approvals made in this tab.
 * Outputs: the week kept for exactly that company, person, week and choice, or null (nothing kept, older than 30 minutes, or an id missing).
 * Must not change: never written to disk; never given to another company or person; a change, a failed load or a sign-out drops everything
 * kept, and a read that started before it is never kept. What is kept is for showing only, marked as updating, never for approving or
 * exporting (components/time/week-review.tsx).
 */
import { keptList } from "@/lib/kept-lists";
import type { PeopleMap } from "@/lib/people";
import type { JobInfo } from "@/lib/time-data";
import type { TimeSettings } from "@/lib/time-sheet";
import type { PersonWeek } from "@/lib/time-week";

export const WEEK_CACHE_TTL_MS = 30 * 60_000;
const MAX_ENTRIES = 6;

export type KeptWeek = { people: PersonWeek[]; settings: TimeSettings; jobs: Record<string, JobInfo>; names: PeopleMap };

type Id = string | null | undefined;

const entries = new Map<string, { storedAt: number; week: KeptWeek }>();
/** Counts the changes and sign-outs in this tab: a read that was running at one of them may hold the hours from before it. */
let changes = 0;

/** What a kept week belongs to; null (nothing kept, nothing read) until the company and the person are known. */
export const weekCacheKey = (orgId: Id, userId: Id, week: string, whose: Id): string | null =>
  orgId && userId ? `${orgId}::${userId}::${week}::${whose ?? "everyone"}` : null;

export function readWeekCache(key: string | null, now = Date.now()): KeptWeek | null {
  const entry = key ? entries.get(key) : undefined;
  if (!key || !entry) return null;
  const age = now - entry.storedAt;
  if (age < 0 || age > WEEK_CACHE_TTL_MS) {
    entries.delete(key);
    return null;
  }
  return entry.week;
}

/** Call when a read of a week starts; `keep()` with its answer keeps it, unless something was changed meanwhile. */
export function beginWeekRead(key: string | null): { keep: (week: KeptWeek, now?: number) => void } {
  const before = changes;
  return {
    keep: (week, now = Date.now()) => {
      if (!key || changes !== before) return;
      entries.delete(key);
      entries.set(key, { storedAt: now, week });
      while (entries.size > MAX_ENTRIES) entries.delete(entries.keys().next().value!);
    },
  };
}

/** Forgets every kept week and stops any read already on its way from being kept. For a change, a failed load, and signing out. */
export function clearWeekCache(): void {
  changes += 1;
  entries.clear();
}

keptList(() => clearWeekCache());
