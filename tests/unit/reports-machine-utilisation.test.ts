/**
 * Unit tests for machine utilisation reporting: pure calculation (clipping, overlap merging, DST-safe elapsed working days,
 * inactive/unconfigured/removed machines, fleet %) and loadReports integration (hidden gates, truncation, error isolation).
 */
import { describe, expect, it } from "vitest";

import { londonMonthsEnding, windowOf } from "@/lib/numbers";
import { loadReports } from "@/lib/reports/load-reports";
import { countElapsedWeekdays, machineUtilisation } from "@/lib/reports/machine-utilisation";

describe("countElapsedWeekdays", () => {
  it("counts elapsed UK calendar weekdays up to today inclusive, ignoring future days in the current month", () => {
    // 2026-11-01 is Sunday, 2026-11-02 is Monday ... 2026-11-06 is Friday (5 Mon-Fri days, 1 Sun = 6 days total).
    const now = new Date("2026-11-06T15:00:00Z");
    const win = windowOf(londonMonthsEnding(now, 1));
    const { byIsoWeekday, elapsedDays } = countElapsedWeekdays(win, now);
    expect(elapsedDays).toBe(6);
    expect(byIsoWeekday[1]).toBe(1); // Mon 2 Nov
    expect(byIsoWeekday[5]).toBe(1); // Fri 6 Nov
    expect(byIsoWeekday[6]).toBe(0); // Sat 7 Nov (not yet elapsed)
    expect(byIsoWeekday[7]).toBe(1); // Sun 1 Nov
  });

  it("handles UK spring/autumn DST transition months without skipping or doubling days", () => {
    // March 2026 has 31 days (clocks go forward 29 Mar); Oct 2026 has 31 days (clocks go back 25 Oct).
    const octEnd = new Date("2026-10-31T22:00:00Z");
    const win = windowOf(londonMonthsEnding(octEnd, 1));
    const { elapsedDays, byIsoWeekday } = countElapsedWeekdays(win, octEnd);
    expect(elapsedDays).toBe(31);
    const total = Object.values(byIsoWeekday).reduce((s, n) => s + n, 0);
    expect(total).toBe(31);
  });
});

describe("machineUtilisation", () => {
  it("clips runs to the window, merges overlapping runs on the same machine, and counts open runs to now", () => {
    // 1-month window starting 2026-11-01 (Sun), now = Fri 2026-11-06 12:00 UTC -> 5 Mon-Fri days -> 40h available at 8h/day.
    const now = new Date("2026-11-06T12:00:00Z");
    const win = windowOf(londonMonthsEnding(now, 1));
    const report = machineUtilisation(
      [
        { id: "m1", name: "Haas VF-2", hours_per_day: 8, working_days: [1, 2, 3, 4, 5], active: true },
        { id: "m2", name: "Mazak Lathe", hours_per_day: 8, working_days: [1, 2, 3, 4, 5], active: true },
      ],
      [
        // Clipped at window start (2026-11-01T00:00:00Z): 4h inside window.
        { machine_id: "m1", started_at: "2026-10-31T20:00:00Z", ended_at: "2026-11-01T04:00:00Z" },
        // Overlapping runs on m1: 08:00-14:00 and 10:00-16:00 -> merged = 8h (not 12h).
        { machine_id: "m1", started_at: "2026-11-02T08:00:00Z", ended_at: "2026-11-02T14:00:00Z" },
        { machine_id: "m1", started_at: "2026-11-02T10:00:00Z", ended_at: "2026-11-02T16:00:00Z" },
        // Open run on m1 from 04:00 to now (12:00) -> 8h. Total m1 = 20h / 40h = 50.0%.
        { machine_id: "m1", started_at: "2026-11-06T04:00:00Z", ended_at: null },
        // Bench run (machine_id null) ignored.
        { machine_id: null, started_at: "2026-11-03T08:00:00Z", ended_at: "2026-11-03T16:00:00Z" },
      ],
      win,
      now,
    );

    expect(report.rows).toEqual([
      { machineId: "m1", label: "Haas VF-2", active: true, actualHours: 20, availableHours: 40, utilisationPercent: 50 },
      { machineId: "m2", label: "Mazak Lathe", active: true, actualHours: 0, availableHours: 40, utilisationPercent: 0 },
    ]);
    expect(report.actualHours).toBe(20);
    expect(report.availableHours).toBe(80);
    expect(report.fleetUtilisationPercent).toBe(25);
  });

  it("handles inactive, unconfigured, and removed machines without polluting fleet utilisation %", () => {
    const now = new Date("2026-11-06T12:00:00Z");
    const win = windowOf(londonMonthsEnding(now, 1));
    const report = machineUtilisation(
      [
        { id: "m1", name: "Active Mill", hours_per_day: 8, working_days: [1, 2, 3, 4, 5], active: true },
        { id: "m2", name: "Zero Cap", hours_per_day: 0, working_days: [1, 2, 3, 4, 5], active: true },
        { id: "m3", name: "Old Drill", hours_per_day: 8, working_days: [1, 2, 3, 4, 5], active: false },
        { id: "m4", name: "Idle Retired", hours_per_day: 8, working_days: [1, 2, 3, 4, 5], active: false },
      ],
      [
        { machine_id: "m1", started_at: "2026-11-02T08:00:00Z", ended_at: "2026-11-02T18:00:00Z" }, // 10h / 40h = 25%
        { machine_id: "m2", started_at: "2026-11-03T08:00:00Z", ended_at: "2026-11-03T12:00:00Z" }, // 4h, no capacity
        { machine_id: "m3", started_at: "2026-11-04T08:00:00Z", ended_at: "2026-11-04T14:00:00Z" }, // 6h, inactive
        { machine_id: "gone", started_at: "2026-11-05T08:00:00Z", ended_at: "2026-11-05T10:00:00Z" }, // 2h, removed
      ],
      win,
      now,
    );

    // Idle retired machine (m4) is omitted; active configured fleet is m1 only (10h / 40h = 25%).
    expect(report.rows.map((r) => r.machineId)).toEqual(["m1", "m3", "m2", "removed"]);
    expect(report.rows.find((r) => r.machineId === "m3")).toMatchObject({
      label: "Old Drill (Inactive)",
      actualHours: 6,
      availableHours: null,
      utilisationPercent: null,
    });
    expect(report.rows.find((r) => r.machineId === "m2")).toMatchObject({
      actualHours: 4,
      availableHours: null,
      utilisationPercent: null,
    });
    expect(report.rows.find((r) => r.machineId === "removed")).toMatchObject({
      label: "Removed machine",
      actualHours: 2,
      availableHours: null,
      utilisationPercent: null,
    });
    expect(report.actualHours).toBe(22);
    expect(report.availableHours).toBe(40);
    expect(report.fleetUtilisationPercent).toBe(25);
  });

  it("floors available shift hours at a machine's created_at date so newly added machines are not under-reported", () => {
    // Window starts 2026-11-01 (Sun), now = Fri 2026-11-06 18:00 UTC -> full window has 5 Mon-Fri days (40h).
    // New machine added Thu 2026-11-05 -> only Thu + Fri = 2 working days (16h available).
    const now = new Date("2026-11-06T18:00:00Z");
    const win = windowOf(londonMonthsEnding(now, 1));
    const report = machineUtilisation(
      [
        { id: "old", name: "Existing Mill", hours_per_day: 8, working_days: [1, 2, 3, 4, 5], active: true, created_at: "2025-01-10T09:00:00Z" },
        { id: "new", name: "New 5-Axis", hours_per_day: 8, working_days: [1, 2, 3, 4, 5], active: true, created_at: "2026-11-05T08:00:00Z" },
      ],
      [
        { machine_id: "old", started_at: "2026-11-02T08:00:00Z", ended_at: "2026-11-02T16:00:00Z" }, // 8h / 40h = 20%
        { machine_id: "new", started_at: "2026-11-05T09:00:00Z", ended_at: "2026-11-05T17:00:00Z" }, // 8h / 16h = 50%
      ],
      win,
      now,
    );

    expect(report.rows).toEqual([
      { machineId: "new", label: "New 5-Axis", active: true, actualHours: 8, availableHours: 16, utilisationPercent: 50 },
      { machineId: "old", label: "Existing Mill", active: true, actualHours: 8, availableHours: 40, utilisationPercent: 20 },
    ]);
    expect(report.availableHours).toBe(56);
    expect(report.fleetUtilisationPercent).toBe(28.6);
  });
});

describe("loadReports utilisation integration", () => {
  type Q = { table: string; ops: [string, string, unknown][] };
  function fake(answer: (q: Q) => Record<string, unknown>[] | Error) {
    const queries: Q[] = [];
    const client = {
      from(table: string) {
        const q: Q = { table, ops: [] };
        queries.push(q);
        const run = (from = 0, to = Infinity) => {
          const got = answer(q);
          return Promise.resolve(got instanceof Error ? { data: null, error: got } : { data: got.slice(from, to + 1), error: null });
        };
        const b: Record<string, unknown> = {};
        for (const op of ["gte", "lt", "is", "in", "not", "eq", "or"]) b[op] = (col: string, ...rest: unknown[]) => { q.ops.push([op, col, rest]); return b; };
        b.select = () => b;
        b.order = () => b;
        b.range = (from: number, to: number) => run(from, to);
        b.then = (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => run().then(ok, bad);
        return b;
      },
    };
    return { client, queries };
  }

  const NOW = new Date("2026-11-06T12:00:00Z");

  it("gates utilisation behind jobs and schedule hiddenSections without querying machines or runs", async () => {
    const { client, queries } = fake(() => []);
    const d = await loadReports(client, { now: NOW, months: 1, hiddenSections: ["schedule"] });
    expect(d.utilisation).toEqual({ state: "hidden", sections: ["schedule"] });
    expect(queries.some((q) => q.table === "machines" || q.table === "machine_runs")).toBe(false);
  });

  it("returns error state on read failure without affecting other cards", async () => {
    const { client } = fake((q) => (q.table === "machines" ? new Error("db fail") : []));
    const d = await loadReports(client, { now: NOW, months: 1 });
    expect(d.utilisation).toEqual({ state: "error" });
    expect(d.onTime.state).toBe("ok");
    expect(d.wip.state).toBe("ok");
  });

  it("loads machines and closed + open machine_runs and computes utilisation", async () => {
    const { client } = fake((q) => {
      if (q.table === "machines") return [{ id: "m1", name: "CNC 1", hours_per_day: 8, working_days: [1, 2, 3, 4, 5], active: true }];
      if (q.table === "machine_runs") {
        const isOpen = q.ops.some(([op, col, rest]) => op === "is" && col === "ended_at" && (rest as unknown[])[0] === null);
        return isOpen
          ? [{ id: "r2", machine_id: "m1", started_at: "2026-11-06T08:00:00Z", ended_at: null }]
          : [{ id: "r1", machine_id: "m1", started_at: "2026-11-02T08:00:00Z", ended_at: "2026-11-02T14:00:00Z" }];
      }
      return [];
    });
    const d = await loadReports(client, { now: NOW, months: 1 });
    expect(d.utilisation).toMatchObject({
      state: "ok",
      truncated: false,
      data: {
        actualHours: 10,
        availableHours: 40,
        fleetUtilisationPercent: 25,
      },
    });
  });
});
