/**
 * Actual machine utilisation per machine over a London calendar window: recorded cutting hours (`machine_runs`, overlapping runs on the
 * same machine merged so time is never double-counted, open runs ending at `now`) divided by each active machine's configured available
 * shift hours (`hours_per_day` x elapsed configured `working_days` in the window up to today UK time).
 *
 * Inputs: machines (with hours_per_day, working_days, active), machine_runs (started_at, ended_at), window { start, end, startAt, endAt },
 * and `now` (injected). Outputs: per-machine rows + fleet totals. No costs, no I/O, no React.
 * Must not change: pure calculation only; overlapping runs on one machine must never double-count; inactive or unconfigured machines are
 * never guessed as 0% or 100% (null percentage, excluded from the fleet utilisation denominator).
 */
import { calendarDate, toDateInput } from "@/lib/dates";

const HOUR_MS = 3_600_000;
const DEFAULT_WORKING_DAYS = [1, 2, 3, 4, 5] as const;

export type MachineCapacityRow = {
  id: string;
  name: string;
  hours_per_day?: number | string | null;
  working_days?: number[] | null;
  active?: boolean | null;
  created_at?: string | null;
};

export type UtilisationRunRow = {
  machine_id: string | null;
  started_at: string;
  ended_at: string | null;
};

export type UtilisationWindow = {
  /** Inclusive London YYYY-MM-DD start of the window. */
  start: string;
  /** Exclusive London YYYY-MM-DD end of the window (first day of next month). */
  end: string;
  /** ISO instant of London 00:00 on `start`. */
  startAt: string;
  /** ISO instant of London 00:00 on `end`. */
  endAt: string;
};

export type MachineUtilisationRow = {
  machineId: string;
  label: string;
  active: boolean;
  actualHours: number;
  availableHours: number | null;
  utilisationPercent: number | null;
};

export type MachineUtilisationReport = {
  rows: MachineUtilisationRow[];
  actualHours: number;
  availableHours: number;
  fleetUtilisationPercent: number | null;
  elapsedDays: number;
};

const round2 = (n: number) => Math.round(n * 100) / 100;
const round1 = (n: number) => Math.round(n * 10) / 10;

/** Merged length, in ms, of [start, end] intervals (overlaps counted once). */
function mergedMs(ranges: Array<[number, number]>): number {
  if (!ranges.length) return 0;
  const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
  let total = 0;
  let [curStart, curEnd] = sorted[0];
  for (let i = 1; i < sorted.length; i += 1) {
    const [start, end] = sorted[i];
    if (start <= curEnd) {
      if (end > curEnd) curEnd = end;
    } else {
      total += curEnd - curStart;
      curStart = start;
      curEnd = end;
    }
  }
  return total + (curEnd - curStart);
}

function parseYmd(ymd: string): [number, number, number] | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function dayBefore(ymd: string): string | null {
  const parts = parseYmd(ymd);
  if (!parts) return null;
  const d = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2] - 1));
  return d.toISOString().slice(0, 10);
}

/**
 * Counts how many calendar days in `[startYmd, lastYmd]` (both inclusive) fall on each ISO weekday (1 = Mon .. 7 = Sun),
 * plus the total elapsed calendar days. Pure UTC date stepping so UK DST transitions never skip or duplicate a day.
 */
export function countElapsedWeekdays(
  window: Pick<UtilisationWindow, "start" | "end">,
  now: Date,
): { byIsoWeekday: Record<number, number>; elapsedDays: number } {
  const byIsoWeekday: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0, 7: 0 };
  const windowLast = dayBefore(window.end);
  const startParts = parseYmd(window.start);
  if (!windowLast || !startParts) return { byIsoWeekday, elapsedDays: 0 };

  const todayLondon = toDateInput(now);
  const lastYmd = todayLondon < windowLast ? todayLondon : windowLast;
  if (lastYmd < window.start) return { byIsoWeekday, elapsedDays: 0 };

  const lastParts = parseYmd(lastYmd);
  if (!lastParts) return { byIsoWeekday, elapsedDays: 0 };

  const cursor = new Date(Date.UTC(startParts[0], startParts[1] - 1, startParts[2]));
  const endUtc = Date.UTC(lastParts[0], lastParts[1] - 1, lastParts[2]);
  let elapsedDays = 0;
  while (cursor.getTime() <= endUtc) {
    const isoDow = ((cursor.getUTCDay() + 6) % 7) + 1;
    byIsoWeekday[isoDow] += 1;
    elapsedDays += 1;
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return { byIsoWeekday, elapsedDays };
}

function availableHoursForMachine(machine: MachineCapacityRow, byIsoWeekday: Record<number, number>): number | null {
  if (machine.active === false) return null;
  const hpd = Number(machine.hours_per_day);
  if (!Number.isFinite(hpd) || hpd <= 0) return null;
  const rawDays = machine.working_days === undefined || machine.working_days === null ? DEFAULT_WORKING_DAYS : machine.working_days;
  const uniqueDays = new Set<number>();
  for (const d of rawDays) {
    if (Number.isInteger(d) && d >= 1 && d <= 7) uniqueDays.add(d);
  }
  if (!uniqueDays.size) return null;
  let workingDaysCount = 0;
  for (const d of uniqueDays) workingDaysCount += byIsoWeekday[d] ?? 0;
  return workingDaysCount > 0 ? workingDaysCount * hpd : null;
}

export function machineUtilisation(
  machines: readonly MachineCapacityRow[],
  runs: readonly UtilisationRunRow[],
  window: UtilisationWindow,
  now: Date,
): MachineUtilisationReport {
  const lo = Date.parse(window.startAt);
  const hi = Math.min(Date.parse(window.endAt), now.getTime());
  const rangesByMachine = new Map<string, Array<[number, number]>>();

  if (Number.isFinite(lo) && Number.isFinite(hi) && hi > lo) {
    for (const run of runs) {
      if (!run.machine_id) continue;
      const rawStart = Date.parse(run.started_at);
      const rawEnd = run.ended_at ? Date.parse(run.ended_at) : hi;
      if (!Number.isFinite(rawStart) || !Number.isFinite(rawEnd)) continue;
      const start = Math.max(rawStart, lo);
      const end = Math.min(rawEnd, hi);
      if (end <= start) continue;
      const list = rangesByMachine.get(run.machine_id);
      if (list) list.push([start, end]);
      else rangesByMachine.set(run.machine_id, [[start, end]]);
    }
  }

  const windowWeekdays = countElapsedWeekdays(window, now);
  const weekdayCache = new Map<string, Record<number, number>>([[window.start, windowWeekdays.byIsoWeekday]]);
  const weekdaysFrom = (startYmd: string): Record<number, number> => {
    const cached = weekdayCache.get(startYmd);
    if (cached) return cached;
    const computed = countElapsedWeekdays({ start: startYmd, end: window.end }, now).byIsoWeekday;
    weekdayCache.set(startYmd, computed);
    return computed;
  };
  const { elapsedDays } = windowWeekdays;
  const knownIds = new Set(machines.map((m) => m.id));
  const rows: MachineUtilisationRow[] = [];

  let totalActualRaw = 0;
  let activeConfiguredActualRaw = 0;
  let totalAvailableRaw = 0;

  for (const machine of machines) {
    const isActive = machine.active !== false;
    const actualRaw = mergedMs(rangesByMachine.get(machine.id) ?? []) / HOUR_MS;
    if (!isActive && actualRaw <= 0) continue;

    const createdYmd = calendarDate(machine.created_at);
    const effectiveStart = createdYmd && createdYmd > window.start ? createdYmd : window.start;
    const availableRaw = availableHoursForMachine(machine, weekdaysFrom(effectiveStart));
    totalActualRaw += actualRaw;
    if (isActive && availableRaw !== null && availableRaw > 0) {
      activeConfiguredActualRaw += actualRaw;
      totalAvailableRaw += availableRaw;
    }

    rows.push({
      machineId: machine.id,
      label: isActive ? machine.name : `${machine.name} (Inactive)`,
      active: isActive,
      actualHours: round2(actualRaw),
      availableHours: availableRaw === null ? null : round2(availableRaw),
      utilisationPercent: availableRaw !== null && availableRaw > 0 ? round1((actualRaw / availableRaw) * 100) : null,
    });
  }

  let removedMs = 0;
  for (const [machineId, list] of rangesByMachine) {
    if (!knownIds.has(machineId)) removedMs += mergedMs(list);
  }
  if (removedMs > 0) {
    const removedHours = removedMs / HOUR_MS;
    totalActualRaw += removedHours;
    rows.push({
      machineId: "removed",
      label: "Removed machine",
      active: false,
      actualHours: round2(removedHours),
      availableHours: null,
      utilisationPercent: null,
    });
  }

  rows.sort((a, b) => {
    const aPct = a.utilisationPercent ?? -1;
    const bPct = b.utilisationPercent ?? -1;
    if (bPct !== aPct) return bPct - aPct;
    if (b.actualHours !== a.actualHours) return b.actualHours - a.actualHours;
    return a.label.localeCompare(b.label);
  });

  return {
    rows,
    actualHours: round2(totalActualRaw),
    availableHours: round2(totalAvailableRaw),
    fleetUtilisationPercent: totalAvailableRaw > 0 ? round1((activeConfiguredActualRaw / totalAvailableRaw) * 100) : null,
    elapsedDays,
  };
}
