/**
 * BOUNDARY (tests only): the complete lists the dashboard and the reports ask for newest first.
 * Inputs: made-up jobs, quotes, invoices and inspections; a stand-in database that sorts and pages as it is asked to, or hands rows back in another
 * order altogether. Outputs: pass/fail.
 * Must not change: no figure depends on the order its rows came in; past a list's limit the newest are kept and the list says it is not complete.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

import { loadAttention } from "@/lib/attention-load";
import { createDashboardReads } from "@/lib/dashboard/dashboard-reads";
import { loadFinished, loadMachines, loadMoney, loadToday, loadWork } from "@/lib/dashboard/load-overview";
import { dashboardTileKeysFor } from "@/lib/dashboard-tiles";
import { loadMoneyTiles, quoteTilesFromReads } from "@/lib/dashboard-tile-figures";
import { londonMonthsEnding } from "@/lib/numbers";
import { numbersView, type NumbersRows } from "@/lib/numbers-figures";
import { loadReports, REPORT_JOB_ROW_CAP } from "@/lib/reports/load-reports";
import { invoicedByCustomer } from "@/lib/reports/revenue/by-customer";
import { invoicedByPart } from "@/lib/reports/revenue/by-part";
import { invoicedRevenue } from "@/lib/reports/revenue/invoiced";
import { loadRevenue, type Read } from "@/lib/reports/revenue/load-revenue";
import { pipelineQuotes } from "@/lib/reports/revenue/pipeline";

vi.mock("@/lib/db-features", async (original) => ({ ...(await original<object>()), databaseHas068: async () => true }));

type Row = Record<string, unknown>;
const NOW = new Date("2026-11-20T10:00:00Z");
const NEWEST = ["created_at down", "id"];
const ADMIN = new Set(dashboardTileKeysFor("admin"));
const id = (n: number) => `${String((n * 7919) % 100_003).padStart(8, "0")}-0000-4000-8000-000000000000`;
const at = (n: number) => new Date(NOW.getTime() - (n % 170) * 86_400_000 - (n % 5) * 3_600_000).toISOString();
const range = <T,>(n: number, make: (i: number) => T) => Array.from({ length: n }, (_, i) => make(i));

/** A few of everything, with the amounts and hours that add up differently in another order when they are added as fractions. */
const ROWS: Record<string, Row[]> = {
  jobs: range(1_300, (i) => ({
    id: id(i), job_no: `J-${i}`, customer: `Customer ${i % 7}`, is_internal: false, status: i % 40 ? "on_track" : "cancelled", stage: i % 9 ? "machining" : "rework", created_at: at(i), started_at: i % 3 ? at(i + 9) : null,
    finished_at: i % 2 ? at(i) : null, inspected_at: i % 4 === 1 ? at(i) : null, date_required: i % 6 ? at(i + 3).slice(0, 10) : null, due_date: at(i + 1).slice(0, 10), job_machines: [{ job_id: id(i), estimated_hours: 0.1 + (i % 13) * 0.17 }],
  })),
  invoices: range(1_250, (i) => ({
    id: id(i), invoice_ref: `INV-${i}`, customer: ["Acme Ltd", "ACME LTD", "Bolt Co", " Bolt Co", null][i % 5], job_id: id(i), status: ["sent", "paid", "draft", null, "void"][i % 5], subtotal: 0.1 + i, vat: 0.02, carriage: 0, total: 0.12 + i * 1.01,
    vat_enabled: true, amount_paid: i % 3 ? 0 : 0.07, credited_amount: 0, refunded_amount: 0, due_date: at(i).slice(0, 10), payment_unverified: i % 50 === 0, invoice_date: i % 4 ? at(i).slice(0, 10) : null, created_at: at(i), paid_at: at(i % 60),
  })),
  quotes: range(1_270, (i) => ({
    id: id(i), quote_ref: `QUO-${i}`, version: 1, customer: `Customer ${i % 7}`, status: ["draft", "sent", "accepted", "rejected", "sent"][i % 5], valid_until: i % 3 ? "2026-11-30" : at(i).slice(0, 10), total_value: 0.1 + i * 0.7, vat_enabled: i % 2 === 0,
    sent_at: at(i), accepted_at: at(i % 30), rfq_id: null, created_at: at(i),
  })),
  // Each job is inspected more than once, some of them at the same moment: the one with the lower id is the first.
  job_inspections: range(1_200, (i) => ({ id: id(i), job_id: `job-${i % 400}`, result: i % 3 ? "pass" : "fail", inspected_at: at((i % 400) + (i % 7 === 0 ? 0 : i % 11)) })),
  machine_runs: range(700, (i) => ({ id: id(i), job_id: id(i), machine_id: `m-${i % 3}`, started_at: at(i + 1), ended_at: new Date(Date.parse(at(i + 1)) + ((i % 17) + 1) * 777_000).toISOString() })),
  machines: range(3, (i) => ({ id: `m-${i}`, name: `Mill ${i}` })),
  invoice_line_items: range(900, (i) => ({ id: id(i), invoice_id: id(i), quantity: 1, unit_price: 0.1 + i * 1.01, sales_order_line_id: null, line_kind: "manual" })),
  quote_line_items: range(900, (i) => ({ id: id(i), quote_id: id(i), quantity: 3, unit_price: 0.1 + i * 0.01, declined: false })),
};

/** The lists whose order was changed. Every other one always comes as it is asked for. */
const TURNED = new Set(["jobs", "quotes", "invoices", "job_inspections"]);

/**
 * `sorted`: answers as the database does (sorted as asked, 1,000 rows at a time). Otherwise the order asked for is ignored: `byId` as every list was
 * once read, or the other way round. Filters are not applied: the figures work out their own rows.
 */
function database(tables: Record<string, Row[]>, how: "sorted" | "byId" | "backwards" = "sorted") {
  const asked: Array<{ table: string; columns: string; order: string[]; /** Rows picked by their ids, a few at a time: not a complete list. */ picked: boolean }> = [];
  const from = (table: string) => {
    let columns = "";
    const order: string[] = [];
    let picked = false;
    let paged = false;
    let cut: [number, number] = [0, 999];
    const builder: Record<string, unknown> = new Proxy({}, {
      get: (_t, prop) => {
        if (prop === "then") return (done: (v: unknown) => void) => {
          const keys = how === "sorted" || !TURNED.has(table) ? order : how === "byId" ? ["id"] : ["id down"];
          const data = [...(tables[table] ?? [])].sort((a, b) => {
            for (const key of keys) {
              const [column, down] = key.split(" ");
              const [x, y] = [String(a[column]), String(b[column])];
              if (x !== y) return (x < y ? -1 : 1) * (down ? -1 : 1);
            }
            return 0;
          }).slice(cut[0], Math.min(cut[1] + 1, cut[0] + 1_000));
          if (paged) asked.push({ table, columns, order, picked });
          return Promise.resolve({ data, count: (tables[table] ?? []).length, error: null }).then(done);
        };
        return (...args: unknown[]) => {
          if (prop === "select") columns = String(args[0]);
          if (prop === "order") order.push(`${args[0]}${(args[1] as { ascending?: boolean } | undefined)?.ascending === false ? " down" : ""}`);
          if (prop === "in" && args[0] === "id") picked = true;
          if (prop === "range") { paged = true; cut = [Number(args[0]), Number(args[1])]; }
          return builder;
        };
      },
    });
    return builder;
  };
  const missing = { data: null, error: { code: "PGRST202", message: "" } }; // so the reads from before the tile functions run
  return { client: { from, rpc: async () => missing } as unknown as SupabaseClient, asked };
}
const RANGE = { from: "2026-06-01", to: "2026-11-20" };
const got = <T,>(read: Read<T>) => { if (!("rows" in read)) throw new Error("not read"); return read.rows; };

async function dashboard(client: SupabaseClient) {
  const reads = createDashboardReads(client, NOW);
  return {
    today: await loadToday(reads, ADMIN), money: await loadMoney(reads, ADMIN), work: await loadWork(reads, ADMIN), finished: await loadFinished(reads, ADMIN), machines: await loadMachines(reads, ADMIN),
    attention: (await loadAttention(client, "admin", { jobs: reads.activeJobs, archived: reads.archived })).filter((section) => !section.id.startsWith("rfqs")),
  };
}

describe("lists asked for newest first", () => {
  it("are asked for by when they were made, then by id", async () => {
    const { client, asked } = database(ROWS);
    await dashboard(client);
    await loadReports(client, { now: NOW });
    await loadRevenue(client, RANGE);
    await loadMoneyTiles(client as never, "2026-11-20");
    const complete = asked.filter((read) => ["jobs", "quotes", "invoices"].includes(read.table) && !read.picked);
    expect(new Set(complete.map((read) => `${read.table} ${read.columns}`)).size).toBeGreaterThan(9);
    // The reports' finished jobs are the one list in another order: by when they were finished.
    for (const { table, columns, order } of complete) expect([NEWEST.join(), "finished_at down,id"], `${table}: ${columns}`).toContain(order.join());
    expect(complete.filter((read) => read.order[0] === "finished_at down").every((read) => read.columns.includes("is_internal"))).toBe(true);
    expect(asked.find((read) => read.columns === "job_id, result, inspected_at")?.order).toEqual(["inspected_at down", "id"]);
  });

  it("give the dashboard the figures it had when they came by id, and any other order gives them too", async () => {
    const before = await dashboard(database(ROWS, "byId").client);
    expect(before.finished.rft!.jobs).toBe(400);
    expect(before.finished.vsEstimate!.value!.jobs).toBeGreaterThan(100);
    expect(before.today.moneyOwed).toBeGreaterThan(1_000);
    expect(await dashboard(database(ROWS).client)).toEqual(before);
    // Inspections at the same moment are told apart by id, which "backwards" turns round, so only the other parts can be compared.
    const { finished, ...rest } = await dashboard(database(ROWS, "backwards").client);
    const { finished: was, ...others } = before;
    expect(rest).toEqual(others);
    expect({ onTime: finished.onTime, vsEstimate: finished.vsEstimate }).toEqual({ onTime: was.onTime, vsEstimate: was.vsEstimate });
  });

  it("give the quote tiles, Numbers and Revenue the figures they had", async () => {
    const figures = async (how: "sorted" | "byId" | "backwards") => {
      const { client } = database(ROWS, how);
      const data = await loadRevenue(client, RANGE);
      const [invoices, credits] = [got(data.invoices), got(data.credits)];
      const numbers = { now: NOW, invoices: { rows: invoices }, credits: { rows: credits }, payments: { rows: [] }, machines: { rows: [] }, runs: { rows: [] } } as NumbersRows;
      return {
        tiles: await quoteTilesFromReads(client as never, { today: "2026-11-20", monthStart: "2026-11-01", ninetyDaysAgo: "2026-08-22" }, async () => true),
        numbers: numbersView(numbers, londonMonthsEnding(NOW, 6)),
        invoiced: invoicedRevenue(invoices, credits, RANGE), customers: invoicedByCustomer(invoices, credits, RANGE), parts: invoicedByPart(invoices, got(data.invoiceLines), got(data.orderLines), credits, RANGE),
        pipeline: pipelineQuotes(got(data.quotes), got(data.quoteLines), "2026-11-20", RANGE),
      };
    };
    const before = await figures("byId");
    expect(before.pipeline.quotedTotal).toBeGreaterThan(100);
    expect(await figures("sorted")).toEqual(before);
    expect(await figures("backwards")).toEqual(before);
  });

  it("keep the newest past the limit, and say the list is not complete", async () => {
    const jobs = range(REPORT_JOB_ROW_CAP + 40, (i) => ({ id: id(i), job_no: `J-${i}`, customer: "Acme", is_internal: false, started_at: null, finished_at: null, created_at: new Date(NOW.getTime() - i * 60_000).toISOString() }));
    const { wip } = await loadReports(database({ jobs }).client, { now: NOW });
    if (wip.state !== "ok") throw new Error("not read");
    expect(wip.truncated).toBe(true);
    expect(new Set(wip.data.rows.map((row) => row.jobNo))).toEqual(new Set(jobs.slice(0, REPORT_JOB_ROW_CAP).map((job) => job.job_no)));
    // The dashboard shows a dash, never a figure from part of a list.
    const many = range(20_001, (i) => ({ id: `q-${i}`, status: "sent", created_at: at(i) }));
    expect(await createDashboardReads(database({ jobs: many }).client, NOW).activeJobs()).toBeNull();
  });
});
