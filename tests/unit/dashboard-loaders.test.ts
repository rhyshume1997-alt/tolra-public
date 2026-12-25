/**
 * BOUNDARY (module 7, Dashboard): what each part of the dashboard asks the database for, and what it says when a read fails.
 * Inputs: a stand-in database that notes every request and can fail any of them; made-up rows. Outputs: pass/fail.
 * Must not change: the first screen never waits for another part's reads; a hidden tile is not read; two parts that need the same rows send one
 * request; a failed read is null, never 0, and is asked for again.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { loadAttention } from "@/lib/attention-load";
import { createDashboardReads } from "@/lib/dashboard/dashboard-reads";
import { loadFinished, loadMachines, loadMoney, loadToday, loadWork } from "@/lib/dashboard/load-overview";
import { clockRecordsNow } from "@/lib/dashboard/load-team-week";
import { loadWorkshopData } from "@/lib/dashboard/load-workshop";
import { dashboardTileKeysFor } from "@/lib/dashboard-tiles";
import { clockedInNow, loadClockedIn } from "@/lib/floor-attendance";
import { settingsFromRow, type AttendanceEvent } from "@/lib/time-sheet";

vi.mock("@/lib/db-features", async (original) => ({ ...(await original<object>()), databaseHas068: async () => true }));

type Request = { table: string; select: string; calls: Array<[string, ...unknown[]]> };
const NOW = new Date("2026-11-20T10:00:00Z");
const ADMIN = new Set(dashboardTileKeysFor("admin"));
const OFFICE = new Set(dashboardTileKeysFor("office"));

/** `fail`: which requests fail. An "rpc:" table is a database function. */
function database(tables: Record<string, unknown[]> = {}, rpcs: Record<string, unknown> = {}) {
  const sent: Request[] = [];
  const state = { fail: (() => false) as (request: Request) => boolean };
  const answer = (request: Request, data: unknown, count: number) => (state.fail(request) ? { data: null, count: null, error: { message: "offline" } } : { data, count, error: null });
  const from = (table: string) => {
    const request: Request = { table, select: "", calls: [] };
    sent.push(request);
    const builder: Record<string, unknown> = new Proxy({}, {
      get: (_t, prop) => {
        if (prop === "then") return (done: (v: unknown) => void) => Promise.resolve().then(() => done(answer(request, tables[table] ?? [], (tables[table] ?? []).length)));
        return (...args: unknown[]) => { if (prop === "select") request.select = String(args[0]); request.calls.push([String(prop), ...args]); return builder; };
      },
    });
    return builder;
  };
  const rpc = (fn: string) => { const request = { table: `rpc:${fn}`, select: "", calls: [] }; sent.push(request); return Promise.resolve(answer(request, rpcs[fn] ?? [], 0)); };
  return { client: { from, rpc } as never, sent, state, names: () => sent.map((r) => r.table).sort() };
}
const RPCS = {
  dashboard_open_quotes: { open_count: 2, open_pence: 35000, accepted_count: 1 }, dashboard_quotes_sent: { count: 4 }, dashboard_quotes_won: { count: 3, undated: 1 },
  dashboard_quote_outcomes: { accepted: 1, sent: 2, expired: 0, rejected: 0, expired_sent: 0 }, dashboard_rfqs_to_quote: { outstanding: 5 },
  dashboard_money_owed: { to_confirm: 1, invoices: 2, owed_pence: 150000, not_due: 30000, late_1_30: 120000, late_31_60: 0, late_60_plus: 0 },
};
let quiet: ReturnType<typeof vi.spyOn>;
beforeEach(() => { quiet = vi.spyOn(console, "error").mockImplementation(() => undefined); return () => quiet.mockRestore(); });

describe("what the owner's first screen asks for", () => {
  it("Today: the money call and the RFQ call only; with Needs attention, one jobs read and one archive read of each kind", async () => {
    const db = database({}, RPCS);
    const reads = createDashboardReads(db.client, NOW);
    const [today] = await Promise.all([loadToday(reads, ADMIN), loadAttention(db.client, "admin", { jobs: reads.activeJobs, archived: reads.archived })]);
    expect(today).toMatchObject({ moneyOwed: 1500, unpaidInvoices: 2, rfqsToQuote: 5, attentionFailed: false });
    expect(today.attention.map((item) => item.title)).toEqual(["1 imported invoice: payment to confirm"]);
    const names = db.names();
    expect(names.filter((name) => name === "jobs")).toHaveLength(1);
    expect(names.filter((name) => name === "quotes")).toHaveLength(1);
    expect(names.filter((name) => name === "record_archive_state")).toHaveLength(2);
    expect(names.length).toBeLessThanOrEqual(13);
    for (const other of ["invoice_payments", "credit_notes", "machine_runs", "machine_bookings", "job_inspections", "email_history"]) expect(names).not.toContain(other);
  });

  it("the whole of the owner's dashboard shares its reads: the jobs in play, the archived quotes, the issued invoices and the runs go once each", async () => {
    const db = database({}, RPCS);
    const reads = createDashboardReads(db.client, NOW);
    await Promise.all([loadToday(reads, ADMIN), loadAttention(db.client, "admin", { jobs: reads.activeJobs, archived: reads.archived })]);
    await Promise.all([loadMoney(reads, ADMIN), loadWork(reads, ADMIN), loadFinished(reads, ADMIN), loadMachines(reads, ADMIN)]);
    const names = db.names();
    // The jobs in play, and the finished ones.
    expect(names.filter((name) => name === "jobs")).toHaveLength(2);
    expect(names.filter((name) => name === "record_archive_state")).toHaveLength(2);
    expect(names.filter((name) => name === "machine_runs")).toHaveLength(1);
    // Needs attention, issued in six months, paid in six months, and the count of all paid.
    expect(names.filter((name) => name === "invoices")).toHaveLength(4);
    expect(names).not.toContain("job_machines");
    expect(names.length).toBeLessThanOrEqual(30);
  });
});

describe("a hidden tile is not read", () => {
  const without = (...hidden: string[]) => new Set([...ADMIN].filter((key) => !hidden.includes(key)));
  it("nothing shown, nothing asked", async () => {
    const db = database({}, RPCS);
    const reads = createDashboardReads(db.client, NOW);
    const none = new Set<string>();
    const [today] = await Promise.all([loadToday(reads, none), loadMoney(reads, none), loadWork(reads, none), loadFinished(reads, none), loadMachines(reads, none)]);
    expect(db.sent).toEqual([]);
    expect(today).toMatchObject({ moneyOwed: null, attentionFailed: false });
  });
  it("each read goes only for the tiles that use it", async () => {
    const asked = async (keys: Set<string>) => {
      const db = database({}, RPCS);
      const reads = createDashboardReads(db.client, NOW);
      await Promise.all([loadMoney(reads, keys), loadWork(reads, keys), loadFinished(reads, keys), loadMachines(reads, keys)]);
      return db.names();
    };
    expect(await asked(without("quotes-won"))).not.toContain("rpc:dashboard_quotes_won");
    expect(await asked(without("right-first-time"))).not.toContain("job_inspections");
    expect(await asked(without("avg-days-to-pay", "quote-pipeline", "per-machine-hour", "revenue-trend", "this-month-revenue", "top-customers"))).not.toContain("invoices");
    expect(await asked(without("revenue-trend", "this-month-revenue"))).not.toContain("invoice_payments");
    expect(await asked(without("machine-load", "cutting-time"))).not.toContain("machines");
    expect(await asked(without("cutting-time", "per-machine-hour", "jobs-vs-estimate"))).not.toContain("machine_runs");
  });
  it("the office asks for no money, no count of paid invoices and no planned hours", async () => {
    const db = database({}, RPCS);
    const reads = createDashboardReads(db.client, NOW);
    const [, , work] = await Promise.all([loadToday(reads, OFFICE, true), loadMoney(reads, OFFICE), loadWork(reads, OFFICE, true), loadFinished(reads, OFFICE), loadMachines(reads, OFFICE)]);
    expect(work.quotes).toMatchObject({ rfqsToQuote: 5, openQuotes: 2, quotesSentThisMonth: null });
    for (const name of ["invoices", "invoice_payments", "credit_notes", "overview_owed_snapshots", "machine_runs", "rpc:dashboard_money_owed", "rpc:dashboard_quotes_sent", "rpc:dashboard_quotes_won"]) expect(db.names()).not.toContain(name);
    expect(db.sent.some((request) => request.select.includes("job_machines"))).toBe(false);
  });
});

describe("a failed read", () => {
  const all = async (fail: (request: Request) => boolean, tables: Record<string, unknown[]> = {}) => {
    const db = database(tables, RPCS);
    db.state.fail = fail;
    const reads = createDashboardReads(db.client, NOW);
    const [today, money, work, finished, machines] = await Promise.all([loadToday(reads, ADMIN), loadMoney(reads, ADMIN), loadWork(reads, ADMIN), loadFinished(reads, ADMIN), loadMachines(reads, ADMIN)]);
    return { db, reads, today, money, work, finished, machines };
  };
  it("everything failing: every figure is null, none is 0", async () => {
    const { today, money, work, finished, machines } = await all(() => true);
    const { attention, attentionFailed, ...figures } = today;
    expect([attention, attentionFailed]).toEqual([[], true]);
    const { dueBy, quotes, ...jobs } = work;
    expect(dueBy).toBe("2026-11-27");
    for (const [name, value] of Object.entries({ ...figures, ...money, ...jobs, ...quotes, ...finished, ...machines })) expect(value, name).toBeNull();
  });
  it("only what depends on it is blank", async () => {
    const { money, machines, work } = await all((request) => request.table === "credit_notes" || request.table === "machines");
    expect(money).toMatchObject({ invoiced: null, customers: null, thisMonthRevenue: 0 });
    expect(machines).toMatchObject({ machines: null, cutting: null, perMachineHour: { value: null } });
    expect(work).toMatchObject({ openJobs: 0, paidInvoices: 0 });
  });
  it("planned hours that can't be read blank Jobs vs estimate, and Finished on time still has its jobs", async () => {
    const jobs = [{ id: "j1", finished_at: "2026-11-12T10:00:00Z", date_required: "2026-11-13", due_date: null }];
    const { finished } = await all((request) => request.select.includes("job_machines"), { jobs });
    expect(finished.vsEstimate).toBeNull();
    expect(finished.onTime?.at(-1)).toMatchObject({ finished: 1, percent: 100 });
  });
  it("is asked for again; one that worked is not", async () => {
    const { db, reads } = await all((request) => request.table === "jobs");
    db.state.fail = () => false;
    db.sent.length = 0;
    const [work] = await Promise.all([loadWork(reads, ADMIN), loadMachines(reads, ADMIN)]);
    expect(work.openJobs).toBe(0);
    expect(db.names().filter((name) => !name.startsWith("rpc:"))).toEqual(["jobs"]);
    reads.forget();
    db.sent.length = 0;
    await loadMachines(reads, ADMIN);
    expect(db.names()).toEqual(["invoices", "machine_bookings", "machine_runs", "machines"]);
  });
});

describe("jobs vs estimate with the plans read alongside the jobs", () => {
  it("counts only jobs finished in the last 90 days, each with its own planned hours", async () => {
    const run = (job: string, hours: number, end: string) => ({ id: `r-${job}`, job_id: job, machine_id: "m1", started_at: new Date(Date.parse(end) - hours * 3_600_000).toISOString(), ended_at: end });
    const db = database({
      jobs: [
        { id: "recent", finished_at: "2026-11-02T10:00:00Z", date_required: null, due_date: null, job_machines: [{ job_id: "recent", estimated_hours: 4 }, { job_id: "recent", estimated_hours: "6" }] },
        { id: "old", finished_at: "2026-07-02T10:00:00Z", date_required: null, due_date: null, job_machines: [{ job_id: "old", estimated_hours: 1 }] },
        { id: "unplanned", finished_at: "2026-11-03T10:00:00Z", date_required: null, due_date: null, job_machines: [] },
      ],
      machine_runs: [run("recent", 12, "2026-11-01T20:00:00Z"), run("old", 50, "2026-07-01T20:00:00Z"), run("unplanned", 7, "2026-11-02T20:00:00Z")],
    });
    const { vsEstimate } = await loadFinished(createDashboardReads(db.client, NOW), ADMIN);
    expect(vsEstimate).toEqual({ value: { percent: 120, jobs: 1, over: 1 } });
  });
});

describe("the workshop view", () => {
  it("reads no money and no quotes, and shares its jobs with Needs attention", async () => {
    const db = database();
    const reads = createDashboardReads(db.client, NOW);
    const keys = new Set(dashboardTileKeysFor("workshop"));
    const [data] = await Promise.all([loadWorkshopData(db.client, "person", reads.activeJobs, keys), loadAttention(db.client, "workshop", { jobs: reads.activeJobs, archived: reads.archived })]);
    expect(data).toMatchObject({ running: 0, dueThisWeek: 0, deliveryNotes: 0, priorityJobs: [], bookings: [], myJobs: [] });
    for (const name of ["invoices", "quotes", "record_archive_state", "credit_notes", "invoice_payments", "purchase_orders"]) expect(db.names()).not.toContain(name);
    // The jobs in play once, the next five to do, and this person's own.
    expect(db.names().filter((name) => name === "jobs")).toHaveLength(3);
  });
  it("a failed read is a dash, and hidden cards are not read", async () => {
    const db = database();
    db.state.fail = () => true;
    const reads = createDashboardReads(db.client, NOW);
    expect(await loadWorkshopData(db.client, "person", reads.activeJobs, new Set(dashboardTileKeysFor("workshop")))).toMatchObject({ running: null, dueThisWeek: null, deliveryNotes: null, priorityJobs: null, bookings: null, myJobs: null });
    db.sent.length = 0;
    await loadWorkshopData(db.client, "person", reads.activeJobs, new Set(["delivery-notes"]));
    expect(db.names()).toEqual(["delivery_notes"]);
  });
});

describe("RFQs waiting for clarification", () => {
  it("an RFQ that has a quote is left out, told from the quotes that come with it", async () => {
    const rfq = (id: string, quotes: unknown) => ({ id, customer: "Sample Works", description: "Bracket", status: "clarification", created_at: "2026-11-10T09:00:00Z", quotes });
    const db = database({ rfqs: [rfq("a", []), rfq("b", [{ id: "q1" }]), rfq("c", null)] });
    const section = (await loadAttention(db.client, "admin")).find((s) => s.id === "rfqs-clarification")!;
    expect(section).toMatchObject({ count: 2, failed: false });
    expect(section.items.map((item) => item.key).sort()).toEqual(["rfq-a", "rfq-c"]);
    db.state.fail = (request) => request.table === "rfqs";
    expect((await loadAttention(db.client, "admin")).find((s) => s.id === "rfqs-clarification")).toMatchObject({ failed: true });
  });
});

describe("clocked in now, from the week's records", () => {
  it("gives the count the clock read on its own gives, whatever else is in the week", async () => {
    const at = (time: string, user_id: string, action: AttendanceEvent["action"]) => ({ id: `${user_id}-${time}`, user_id, action, at: time, supersedes: null }) as AttendanceEvent;
    // Day before yesterday: a forgotten clock-out, outside the window; today: one in, one on a break, one gone home.
    const week = [
      at("2026-11-17T08:00:00Z", "forgot", "in"), at("2026-11-20T07:55:00+00:00", "in", "in"), at("2026-11-20T08:00:00Z", "break", "in"), at("2026-11-20T09:50:00Z", "break", "break_start"),
      at("2026-11-20T06:00:00Z", "home", "in"), at("2026-11-20T09:00:00Z", "home", "out"),
    ];
    const settings = settingsFromRow(null);
    const alone = { from: (table: string) => {
      const filters: Record<string, string> = {};
      const b: Record<string, unknown> = { select: () => b, order: () => b, gte: (_c: string, v: string) => { filters.lo = v; return b; }, lt: (_c: string, v: string) => { filters.hi = v; return b; },
        limit: async () => ({ data: week.filter((e) => Date.parse(e.at) >= Date.parse(filters.lo) && Date.parse(e.at) < Date.parse(filters.hi)), error: null }), maybeSingle: async () => ({ data: null, error: null }) };
      return table ? b : b;
    } } as never;
    const expected = await loadClockedIn(alone, NOW);
    expect(expected).toEqual({ clockedIn: 2, onBreak: 1 });
    expect(clockedInNow(clockRecordsNow(week, NOW), settings, NOW)).toEqual(expected);
  });
});
