/**
 * BOUNDARY (tests only): what the Job Board reads of the machine runs and the inspections.
 * Inputs: a stand-in database holding made-up jobs, runs and inspections, which cuts every answer, and each job's own list of runs, at a set number of
 * rows as the server does. Outputs: pass/fail.
 * Must not change: the run facts are every run of every unfinished job, in id order, or null; never a shorter list. A failed read is never "none".
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;
type Asked = { table: string; select: string; filters: Array<[string, string, unknown]>; order: string[] };
const h = vi.hoisted(() => ({ jobs: [] as Row[], runs: [] as Row[], inspections: [] as Row[], released: [] as Row[], cap: 1_000, asked: [] as Asked[], fail: (() => null) as (asked: Asked) => { message: string; code?: string } | null }));

vi.mock("@/lib/supabase", () => ({
  isSupabaseConfigured: true,
  supabase: {
    from: (table: string) => {
      const asked: Asked = { table, select: "", filters: [], order: [] };
      let range: [number, number] = [0, Infinity];
      const builder: unknown = new Proxy({}, {
        get: (_t, prop) => {
          if (prop === "then") return (done: (v: unknown) => void) => {
            h.asked.push(asked);
            const error = h.fail(asked);
            if (error) return Promise.resolve({ data: null, error }).then(done);
            let rows = table === "jobs" ? h.jobs : table === "machine_runs" ? h.runs : table === "job_inspections" ? h.inspections : h.released;
            for (const [op, column, value] of asked.filters) rows = rows.filter((row) => (op === "in" ? (value as unknown[]).includes(row[column]) : op === "is" ? (row[column] ?? null) === value : column === "end_source" || row[column] === value));
            const [first] = asked.order;
            rows = [...rows].sort((a, b) => (first?.endsWith(" down") && String(a[first.slice(0, -5)]) !== String(b[first.slice(0, -5)]) ? (String(a[first.slice(0, -5)]) < String(b[first.slice(0, -5)]) ? 1 : -1) : String(a.id) < String(b.id) ? -1 : 1));
            const data = rows.slice(range[0], Math.min(range[1] + 1, range[0] + h.cap)).map((row) => (asked.select.includes("machine_runs(")
              ? { id: row.id, machine_runs: h.runs.filter((run) => run.job_id === row.id).slice(0, h.cap).map((run) => Object.fromEntries(Object.entries(run).filter(([key]) => key !== "job_id"))) }
              : { ...row }));
            return Promise.resolve({ data, error: null }).then(done);
          };
          return (...args: unknown[]) => {
            if (prop === "select") asked.select = String(args[0]);
            if (prop === "eq" || prop === "is" || prop === "in") asked.filters.push([prop, String(args[0]), args[1]]);
            if (prop === "order") asked.order.push(`${args[0]}${(args[1] as { ascending?: boolean } | undefined)?.ascending === false ? " down" : ""}`);
            if (prop === "range") range = [Number(args[0]), Number(args[1])];
            if (prop === "limit") range = [0, Number(args[0]) - 1];
            return builder;
          };
        },
      });
      return builder;
    },
  },
}));

import { loadInspections, latestByJob } from "@/lib/inspection";
import { loadRunFacts } from "@/lib/jobs/board-data";
import { runFactsByJob } from "@/lib/machine-runs";

const id = (n: number) => String((n * 7919) % 100_003).padStart(6, "0");
const run = (n: number, job: string, over: Row = {}): Row => ({ id: id(n), job_id: job, machine_id: `m-${n % 3}`, started_at: "2026-11-10T09:00:00Z", ended_at: "2026-11-10T10:00:00Z", end_reason: "paused", ended_by: "p", ...over });
/** The runs of unfinished jobs in id order: what the read that started from the runs gave. */
const wanted = () => h.runs.filter((r) => h.jobs.some((j) => j.id === r.job_id && !j.finished_at)).sort((a, b) => (String(a.id) < String(b.id) ? -1 : 1));

beforeEach(() => { Object.assign(h, { jobs: [], runs: [], inspections: [], released: [], cap: 1_000, asked: [], fail: () => null }); });

describe("the Job Board's run facts", () => {
  beforeEach(() => {
    h.jobs = Array.from({ length: 2_300 }, (_, i) => ({ id: `job-${id(i)}`, created_at: `2026-${String((i % 12) + 1).padStart(2, "0")}-01`, finished_at: i % 4 === 3 ? "2026-11-01T10:00:00Z" : null }));
    h.runs = Array.from({ length: 3_000 }, (_, i) => run(i, String(h.jobs[(i * 13) % 2_000].id), i % 11 ? {} : { ended_at: null, end_reason: null, ended_by: null }));
  });

  it("are the runs of every unfinished job, in id order, and none of a finished one", async () => {
    const facts = await loadRunFacts();
    expect(facts).toEqual(wanted());
    expect(facts!.length).toBeGreaterThan(2_000);
    expect(runFactsByJob(facts)).toEqual(runFactsByJob(wanted()));
  });

  it("are the same text when nothing changed, whatever order each job's runs come in", async () => {
    const before = JSON.stringify(await loadRunFacts());
    h.runs.reverse();
    expect(JSON.stringify(await loadRunFacts())).toBe(before);
  });

  it("hold every run of a job with more runs than one answer can", async () => {
    h.jobs = [{ id: "busy", created_at: "2026-11-01", finished_at: null }, { id: "calm", created_at: "2026-11-02", finished_at: null }];
    h.runs = [...Array.from({ length: 2_500 }, (_, i) => run(i, "busy")), run(9_000, "calm")];
    expect(await loadRunFacts()).toEqual(wanted());
  });

  it("are null, never a shorter list, when a read fails or there are more unfinished jobs than a list may hold", async () => {
    h.fail = (asked) => (asked.table === "jobs" ? { message: "offline" } : null);
    expect(await loadRunFacts()).toBeNull();
    h.fail = () => null;
    h.jobs = Array.from({ length: 20_001 }, (_, i) => ({ id: `j-${String(i).padStart(6, "0")}`, created_at: "2026-11-01", finished_at: null }));
    h.runs = [run(1, "j-000001")];
    expect(await loadRunFacts()).toBeNull();
    h.jobs = [{ id: "busy", created_at: "2026-11-01", finished_at: null }];
    h.runs = Array.from({ length: 1_500 }, (_, i) => run(i, "busy"));
    h.fail = (asked) => (asked.table === "machine_runs" ? { message: "offline" } : null);
    expect(await loadRunFacts()).toBeNull();
  });

  it("still carry the reason an admin gave for a release", async () => {
    h.jobs = [{ id: "a", created_at: "2026-11-01", finished_at: null }];
    h.runs = [run(1, "a", { end_reason: "admin_released" })];
    h.released = [{ job_id: "a", ended_at: "2026-11-10T10:00:00+00:00", end_reason: "Machine needed" }];
    expect(await loadRunFacts()).toEqual([{ ...h.runs[0], release_reason: "Machine needed" }]);
  });
});

describe("the inspections the board reads", () => {
  const record = (n: number, over: Row = {}): Row => ({ id: id(n), job_id: `job-${n % 4}`, result: n % 3 ? "pass" : "fail", disposition: n % 2 ? "rework" : null, inspected_at: `2026-11-${String(28 - n).padStart(2, "0")}T10:00:00Z`, measured_notes: "long", ...over });

  it("are the columns its line needs, newest first; one job's are read in full", async () => {
    h.inspections = Array.from({ length: 12 }, (_, i) => record(i));
    const all = await loadInspections();
    expect(h.asked[0]).toMatchObject({ select: "id, job_id, result, inspected_at, disposition", order: ["inspected_at down"] });
    expect(latestByJob(all).get("job-1")).toMatchObject({ id: id(1), result: "pass", disposition: "rework" });
    await loadInspections("job-1");
    expect(h.asked[1]).toMatchObject({ select: "*", filters: [["eq", "job_id", "job-1"]] });
  });

  it("are read whole on a database with no disposition column; any other failure throws", async () => {
    h.inspections = [record(1)];
    h.fail = (asked) => (asked.select === "*" ? null : { code: "42703", message: "column job_inspections.disposition does not exist" });
    expect(await loadInspections()).toHaveLength(1);
    h.fail = () => ({ message: "offline" });
    await expect(loadInspections()).rejects.toMatchObject({ message: "offline" });
  });
});
