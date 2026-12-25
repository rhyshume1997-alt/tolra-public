/**
 * BOUNDARY (module 7, Dashboard): one read of the jobs in play gives the same counts as the database filters it stands for.
 * Inputs: made-up jobs in every combination of status, stage, times and dates, and the filters as they are sent to the database.
 * Outputs: pass/fail. Must not change: the expected side is worked out from the filter strings themselves, so a change to either rule shows here.
 */
import { describe, expect, it } from "vitest";

import { ACTIVE_JOBS_FILTER, type ActiveJob, activeJobFigures, loadActiveJobs } from "@/lib/dashboard/active-jobs";
import { jobsByStatus, workloadDue } from "@/lib/dashboard-analytics";
import { OPEN_JOBS_FILTER, RUNNING_JOBS_FILTER, openJobsDueFilter } from "@/lib/job-flow";
import { HAS_REQUIRED_DATE_FILTER, NOT_CANCELLED_JOBS_FILTER, onTimeJobCount } from "@/lib/job-status";

type Row = Record<string, string | null>;

/** Splits "a,and(b,c),d" at the commas outside brackets. */
function parts(filter: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i <= filter.length; i += 1) {
    if (filter[i] === "(") depth += 1;
    else if (filter[i] === ")") depth -= 1;
    else if (i === filter.length || (filter[i] === "," && depth === 0)) { out.push(filter.slice(start, i)); start = i + 1; }
  }
  return out;
}
/** One term as the database answers it: a comparison with a missing value is never true. */
function matches(row: Row, term: string): boolean {
  if (term.startsWith("and(")) return parts(term.slice(4, -1)).every((part) => matches(row, part));
  const [column, ...rest] = term.split(".");
  const value = row[column];
  const op = rest.join(".");
  if (op === "is.null") return value === null;
  if (op === "not.is.null") return value !== null;
  if (value === null) return false;
  const wanted = rest.slice(1).join(".");
  if (rest[0] === "eq") return value === wanted;
  if (rest[0] === "neq") return value !== wanted;
  if (rest[0] === "lt") return value < wanted;
  if (rest[0] === "lte") return value <= wanted;
  if (rest[0] === "gte") return value >= wanted;
  throw new Error(`not a filter this test knows: ${term}`);
}
const or = (row: Row, filter: string) => parts(filter).some((part) => matches(row, part));

const TODAY = "2026-11-20";
const END = "2026-11-27";
const DAYS = [null, "2026-11-19", TODAY, "2026-11-24", END, "2026-11-28"];
const AT = "2026-11-10T09:00:00Z";
const rows: Row[] = [];
for (const status of [null, "cancelled", "Cancelled", "CANCELLED", " cancelled", "on_track", "complete", "archived"])
  for (const stage of [null, "rework", "Rework", "inspection", "complete"])
    for (const started_at of [null, AT]) for (const finished_at of [null, AT]) for (const inspected_at of [null, AT])
      for (const date_required of DAYS) for (const due_date of DAYS)
        rows.push({ id: String(rows.length).padStart(6, "0"), job_no: null, customer: null, status, stage, started_at, finished_at, inspected_at, date_required, due_date });

describe("the jobs figures from one read", () => {
  const read = rows.filter((row) => or(row, ACTIVE_JOBS_FILTER));
  const figures = activeJobFigures(read as ActiveJob[], TODAY, END);
  const live = (row: Row) => or(row, NOT_CANCELLED_JOBS_FILTER);
  const unfinished = (row: Row) => row.finished_at === null && live(row);
  const count = (test: (row: Row) => boolean) => rows.filter(test).length;
  const due = `and(date_required.gte.${TODAY},date_required.lte.${END}),and(due_date.gte.${TODAY},due_date.lte.${END})`;
  const late = `date_required.lt.${TODAY},and(date_required.is.null,due_date.lt.${TODAY})`;

  it("leaves some jobs unread, so the counts are proved over more than what is read", () => {
    expect(read.length).toBeGreaterThan(0);
    expect(read.length).toBeLessThan(rows.length);
  });
  it("open jobs, and those due", () => {
    expect(figures.openJobs).toBe(count((row) => or(row, OPEN_JOBS_FILTER) && live(row)));
    expect(figures.openDue).toBe(count((row) => or(row, openJobsDueFilter(TODAY, END)) && live(row)));
  });
  it("late, and on time", () => {
    const lateCount = count((row) => unfinished(row) && or(row, late));
    expect(figures.late).toBe(lateCount);
    expect(figures.onTime).toBe(onTimeJobCount(count((row) => unfinished(row) && or(row, HAS_REQUIRED_DATE_FILTER)), lateCount));
  });
  it("the workshop's running and due", () => {
    expect(figures.running).toBe(count((row) => or(row, RUNNING_JOBS_FILTER) && live(row)));
    expect(figures.unfinishedDue).toBe(count((row) => unfinished(row) && or(row, due)));
  });
  it("the panels are worked out over exactly the open jobs that were read before", () => {
    const open = rows.filter((row) => or(row, OPEN_JOBS_FILTER) && live(row));
    expect(figures.open.map((job) => job.id)).toEqual(open.map((job) => job.id));
    expect(jobsByStatus(figures.open, TODAY)).toEqual(jobsByStatus(open, TODAY));
    expect(workloadDue(figures.open, TODAY)).toEqual(workloadDue(open, TODAY));
  });
  it("no jobs is 0, which only a read that worked can say", async () => {
    expect(activeJobFigures([], TODAY, END)).toMatchObject({ openJobs: 0, openDue: 0, late: 0, onTime: 0, running: 0, unfinishedDue: 0 });
    const client = (answer: unknown) => { const b: Record<string, unknown> = {}; for (const m of ["select", "or", "order"]) b[m] = () => b; b.range = async () => answer; return { from: () => b } as never; };
    expect(await loadActiveJobs(client({ data: [], error: null }))).toEqual([]);
    expect(await loadActiveJobs(client({ data: null, error: { message: "offline" } }))).toBeNull();
  });
  it("a mistyped year is later than today, as the database orders dates", () => {
    const job = { ...rows[0], status: null, stage: null, finished_at: null, inspected_at: null, date_required: "20260-01-01", due_date: null } as unknown as ActiveJob;
    expect(activeJobFigures([job], TODAY, END)).toMatchObject({ late: 0, onTime: 1, openDue: 0 });
  });
});
