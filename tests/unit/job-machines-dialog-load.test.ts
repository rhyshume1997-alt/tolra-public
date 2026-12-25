/**
 * BOUNDARY (module 2, Jobs): what the Machines dialog and the Job Board's machine column read (lib/job-machine-plan).
 * Inputs: a made-up company of machines, bookings, plan rows and jobs behind a stand-in for the database that cuts an answer at 1,000 rows.
 * Outputs: the dialog's machines, next free starts and clashes are exactly those worked out from the complete schedule (fetchSchedule), with
 * far fewer rows read; the board's plan is read past 1,000 rows.
 * Must not change: the comparison with fetchSchedule, which is what keeps the dialog and the Machine Schedule telling the same story.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;
const db = vi.hoisted(() => ({ tables: {} as Record<string, Record<string, unknown>[]>, reads: [] as { table: string; rows: number }[], fail: "" }));
vi.mock("@/lib/supabase", () => {
  const from = (table: string) => {
    const keep: ((row: Row) => boolean)[] = [];
    const order: [string, number][] = [];
    let range: [number, number] = [0, 999];
    const chain = {
      select: () => chain,
      eq: (column: string, value: unknown) => { keep.push((row) => row[column] === value); return chain; },
      not: (column: string) => { keep.push((row) => row[column] !== null); return chain; },
      or: (filter: string) => {
        const parts = filter.split(",").map((part) => part.split("."));
        keep.push((row) => parts.some(([column, test, value]) => (test === "neq" ? row[column] !== value : row[column] === value)));
        return chain;
      },
      order: (column: string, options?: { ascending?: boolean }) => { order.push([column, options?.ascending === false ? -1 : 1]); return chain; },
      range: (a: number, b: number) => { range = [a, b]; return chain; },
      then: (done: (answer: unknown) => unknown, failed: (error: unknown) => unknown) => {
        if (db.fail === table) return Promise.resolve({ data: null, error: { message: `${table} unavailable` } }).then(done, failed);
        const rows = (db.tables[table] ?? []).filter((row) => keep.every((test) => test(row))).sort((a, b) => {
          for (const [column, way] of order) if (a[column] !== b[column]) return (a[column] as string | number) < (b[column] as string | number) ? -way : way;
          return 0;
        }).slice(range[0], Math.min(range[1] + 1, range[0] + 1_000));
        db.reads.push({ table, rows: rows.length });
        return Promise.resolve({ data: rows, error: null }).then(done, failed);
      },
    };
    return chain;
  };
  return { isSupabaseConfigured: true, supabase: { from } };
});

import { jobMachineEntries, loadBoardJobMachines, loadJobMachinesForDialog, type PlanLink } from "@/lib/job-machine-plan";
import { defaultJobStart, fetchSchedule, planJobBookings, scheduleAll } from "@/lib/machine-schedule";

const NOW = new Date("2026-10-14T09:30:00Z");
const HOUR = 3_600_000;
const id = (kind: string, n: number) => `${kind}-${String(n).padStart(6, "0")}`;
const rowsRead = () => db.reads.reduce((sum, read) => sum + read.rows, 0);

/** 1,300 bookings on six machines over two years: most complete, the rest booked, running or split by day; and 1,500 jobs. */
function company() {
  const machines: Row[] = [
    { id: "m-1", name: "Mill 2", hours_per_day: 8, working_days: [1, 2, 3, 4, 5], active: true },
    { id: "m-2", name: "Lathe", hours_per_day: 10, working_days: [1, 2, 3, 4, 5, 6], active: true },
    { id: "m-3", name: "Saw", hours_per_day: null, working_days: null, active: true },
    { id: "m-4", name: "Borer", hours_per_day: 24, working_days: [1, 2, 3, 4, 5, 6, 7], active: true, type: "CNC" },
    { id: "m-5", name: null, hours_per_day: 8, working_days: [7], active: null },
    { id: "m-6", name: "Old mill", hours_per_day: 8, working_days: [1], active: false },
  ];
  const bookings = Array.from({ length: 1_300 }, (_, i): Row => {
    const start = new Date(NOW.getTime() + (i - 1_200) * 7 * HOUR);
    const day = start.toISOString().slice(0, 10);
    return {
      id: id("b", i), machine_id: `m-${(i % 6) + 1}`, job_id: i % 9 === 0 ? null : id("j", i % 400), job_no: `J-${i % 400}`, description: "", start_at: start.toISOString(),
      estimated_hours: (i % 5) + 1, hours_done: i % 7 === 0 ? 0.5 : 0, status: i % 25 === 0 ? "running" : i < 1_150 && i % 10 !== 0 ? "complete" : "booked", notes: null,
      day_plan: i % 40 === 0 ? [{ date: day, start: "08:00", end: "12:00" }] : null,
    };
  });
  const plan = Array.from({ length: 1_400 }, (_, i): Row => ({ id: id("p", i), job_id: id("j", i), machine_id: `m-${(i % 6) + 1}`, estimated_hours: 2, booking_id: null, position: i % 2, machines: { name: machines[i % 6].name } }));
  const jobs = Array.from({ length: 1_500 }, (_, i): Row => ({ id: id("j", i), job_no: `J-${i}`, created_at: new Date(NOW.getTime() - i * HOUR).toISOString() }));
  return { machines, machine_bookings: bookings, job_machines: plan, jobs };
}

beforeEach(() => { db.tables = company(); db.reads.length = 0; db.fail = ""; });

describe("the Machines dialog's read", () => {
  it.each([id("j", 0), id("j", 20), id("j", 51), id("j", 399), id("j", 1_399)])("%s: the same machines, rows, next free starts and clashes as from the complete schedule", async (jobId) => {
    const all = await fetchSchedule();
    const everything = rowsRead();
    db.reads.length = 0;
    const dialog = await loadJobMachinesForDialog(jobId);
    expect(rowsRead()).toBeLessThan(everything / 5);
    expect(db.reads.map((read) => read.table)).not.toContain("jobs");

    expect(dialog.machines).toEqual(all.machines);
    const links = db.tables.job_machines.filter((row) => row.job_id === jobId) as unknown as PlanLink[];
    expect(dialog.entries).toEqual(jobMachineEntries(jobId, links, all.bookings));

    // As components/job-machines-dialog.tsx works them out: this job's own bookings aside, on the machines in use.
    const live = all.machines.filter((machine) => machine.active);
    const before = scheduleAll(all.bookings.filter((b) => b.jobId !== jobId), live, NOW);
    const after = scheduleAll(dialog.bookings.filter((b) => b.jobId !== jobId), live, NOW);
    for (const machine of live) expect(defaultJobStart(machine, after, NOW)).toEqual(defaultJobStart(machine, before, NOW));
    let clashes = 0;
    for (let hours = -2_000; hours <= 800; hours += 5) {
      const start = new Date(NOW.getTime() + hours * HOUR); // a start in the past is looked at too: it may be typed
      const rows = live.map((machine) => ({ machineId: machine.id, hours: 3, start }));
      const planned = planJobBookings(rows, live, after, NOW);
      expect(planned).toEqual(planJobBookings(rows, live, before, NOW));
      clashes += planned.clashes.length;
    }
    expect(clashes).toBeGreaterThan(0);
  });

  it.each(["machines", "machine_bookings", "job_machines"])("%s can't be read: it says so, and nothing opens for editing", async (table) => {
    db.fail = table;
    await expect(loadJobMachinesForDialog(id("j", 20))).rejects.toMatchObject({ message: `${table} unavailable` });
  });
});

describe("the Job Board's machines", () => {
  it("every job's planned machine is there, past the 1,000 rows one answer holds", async () => {
    const board = await loadBoardJobMachines();
    for (let i = 0; i < 1_400; i += 1) expect(board?.get(id("j", i))?.map((chip) => chip.machine_id)).toContain(`m-${(i % 6) + 1}`);
    expect(db.reads.filter((read) => read.table === "job_machines").map((read) => read.rows)[0]).toBe(1_000);
  });

  it("a small company still asks once for each list, and shows the booking's hours and state", async () => {
    db.tables.job_machines = db.tables.job_machines.slice(0, 3);
    db.tables.machine_bookings = [{ id: "b", machine_id: "m-1", job_id: id("j", 0), estimated_hours: 6.5, status: "booked", start_at: NOW.toISOString(), machines: { name: "Mill 2" } }];
    const board = await loadBoardJobMachines();
    expect(db.reads).toHaveLength(2);
    expect(board?.get(id("j", 0))).toEqual([{ machine_id: "m-1", name: "Mill 2", hours: 6.5, booked: true, state: "booked", planned: true }]);
  });

  it("the plan can't be read: null (never a board that says no machines); the bookings can't be: the plan as it is", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    db.fail = "job_machines";
    expect(await loadBoardJobMachines()).toBeNull();
    db.fail = "machine_bookings";
    expect((await loadBoardJobMachines())?.get(id("j", 1))).toEqual([{ machine_id: "m-2", name: "Lathe", hours: 2, booked: false, state: null, planned: true }]);
  });
});
