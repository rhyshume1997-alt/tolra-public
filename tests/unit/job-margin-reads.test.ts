/**
 * BOUNDARY (module 2, Jobs): the reads behind the admin-only job margin card (lib/jobs/load-job-margin), over a stand-in database that holds
 * every request until the test lets it go.
 * Inputs: a job made from a sales order, with a quote, invoices, credit notes, supplier orders and rework. Output: pass / fail only.
 * Proves: which requests are made and what the figures are worked out from, exactly; parts that don't need each other are asked for together;
 * and a hidden section, a failed read and a cut list mean the same whichever part they are in.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ given: [] as unknown[] }));
vi.mock("@/lib/supabase", () => ({ supabase: null, isSupabaseConfigured: false }));
vi.mock("@/lib/jobs/job-margin", async (actual) => {
  const real = await actual<typeof import("@/lib/jobs/job-margin")>();
  return { ...real, jobMargin: (inputs: Parameters<typeof real.jobMargin>[0]) => { h.given.push(inputs); return real.jobMargin(inputs); } };
});

import { MAX_LIST_ROWS } from "@/lib/fetch-all";
import { jobOpening } from "@/lib/jobs/job-opening";
import { loadJobMargin } from "@/lib/jobs/load-job-margin";
import { setPageCompany } from "@/lib/page-company";

type Row = Record<string, unknown>;
const NOW = new Date("2026-12-04T12:00:00Z");
const ORDER = { status: "sent", po_number: null, supplier: "Steel Ltd", expected_delivery: null };
const tables: Record<string, Row[]> = {
  jobs: [{ id: "j1", quote_id: "q1", converted_from_sales_order_id: "so1", status: "open", finished_at: null }, { id: "j2", converted_from_sales_order_id: "so1" }],
  invoices: [{ id: "i1", job_id: "j1", status: "sent", subtotal: "600.10" }, { id: "i2", job_id: "j1", status: "paid", subtotal: 200 }, { id: "i9", job_id: "j2", status: "sent", subtotal: 999 }],
  credit_notes: [{ id: "c1", invoice_id: "i1", status: "issued", subtotal: "50.10" }, { id: "c2", invoice_id: "i2", status: "draft", subtotal: 20 }, { id: "c9", invoice_id: "i9", status: "issued", subtotal: 9 }],
  sales_orders: [{ id: "so1", so_number: "SO-1", total_value: 900 }],
  quote_line_items: [{ id: "l1", quote_id: "q1", quantity: 2, unit_price: 400, declined: false }, { id: "l2", quote_id: "q1", quantity: 1, unit_price: 50, declined: true }],
  purchase_orders: [
    { ...ORDER, id: "p1", job_id: null, quote_id: "q1", po_ref: "PO-1", total_value: 30, linked_net: 30 },
    { ...ORDER, id: "p2", job_id: "j1", quote_id: "q1", po_ref: "PO-2", total_value: 100, linked_net: 80, status: "received" },
  ],
  job_rework_entries: [{ id: "e1", job_id: "j1" }, { id: "e2", job_id: "j1" }],
  job_rework_entry_values: [{ entry_id: "e1", material_cost: "12.50" }, { entry_id: "e2", material_cost: 7.5 }],
  machine_runs: [{ id: "r1", job_id: "j1", machine_id: "m1", started_at: "2026-12-04T08:00:00Z", ended_at: "2026-12-04T10:00:00Z" }],
};

let waiting: { asked: string; answer: () => void }[];
let failing: string | null;
let endless: string | null;

const client = {
  from(table: string) {
    const filters: ((row: Row) => boolean)[] = [];
    const said: string[] = [];
    let one = false;
    let [from, to] = [0, MAX_LIST_ROWS];
    const answer = () => {
      if (table === failing) return { data: null, error: { message: "boom" } };
      const rows = (tables[table] ?? []).filter((row) => filters.every((keep) => keep(row)));
      if (one) return { data: rows[0] ?? null, error: null };
      // A list that never ends: the last row again and again, each with its own id.
      if (table === endless) return { data: Array.from({ length: Math.min(to - from + 1, 1000) }, (_, i) => ({ ...rows[0], id: `x${from + i}` })), error: null };
      return { data: rows.slice(from, to + 1), error: null };
    };
    const query: Row = {
      select: (columns: string) => { said.push(columns); return query; },
      eq: (column: string, value: unknown) => { said.push(`${column}=${value}`); filters.push((row) => row[column] === value); return query; },
      in: (column: string, values: unknown[]) => { said.push(`${column} in ${values}`); filters.push((row) => values.includes(row[column])); return query; },
      or: (text: string) => { said.push(text); return query; },
      order: () => query,
      range: (start: number, end: number) => { [from, to] = [start, end]; return query; },
      single: () => { one = true; return query; },
      maybeSingle: () => { one = true; return query; },
      then: (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => new Promise((done) => {
        waiting.push({ asked: [table, ...said, from ? `from ${from}` : ""].filter(Boolean).join(" | "), answer: () => done(answer()) });
      }).then(ok, bad),
    };
    return query;
  },
};
const db = client as unknown as SupabaseClient;

/** Lets the requests go one round at a time: what stands in one round was asked for together. */
async function inRounds<T>(work: Promise<T>) {
  const rounds: string[][] = [];
  const result = work.then((value) => ({ value, error: null as unknown }), (error: unknown) => ({ value: null, error }));
  for (;;) {
    await new Promise((done) => setTimeout(done, 0));
    if (!waiting.length) return { ...(await result), rounds };
    const now = waiting.splice(0);
    rounds.push(now.map((request) => request.asked));
    for (const request of now) request.answer();
  }
}
const tablesOf = (asked: string[]) => asked.map((request) => request.split(" | ")[0]).sort();
const args = { jobId: "j1", role: "admin", hiddenSections: [] as string[] };
const load = (over: Partial<Parameters<typeof loadJobMargin>[1]> = {}, shared = false) =>
  inRounds(loadJobMargin(client, { ...args, ...over }, NOW, shared ? jobOpening(db, "j1", () => 1_000) : null));

beforeEach(() => { waiting = []; failing = null; endless = null; h.given = []; setPageCompany("org-a"); });

const REWORK = ["job_rework_entries | id | job_id=j1", "job_rework_entry_values | entry_id, material_cost | entry_id in e1,e2"];
const SALES_ORDER = ["jobs | id | converted_from_sales_order_id=so1", "sales_orders | id, so_number, total_value | id=so1"];
const PO_COLUMNS = "po_ref, po_number, supplier, status, total_value, linked_net, expected_delivery";
const OWN_REQUESTS = [
  "jobs | id, quote_id, converted_from_sales_order_id, status, finished_at | id=j1",
  "invoices | id, status, subtotal | job_id=j1",
  "credit_notes | id, invoice_id, status, subtotal | invoice_id in i1,i2",
  "quote_line_items | id, quantity, unit_price, declined | quote_id=q1",
  `purchase_orders | id, ${PO_COLUMNS} | job_id=j1`,
  `purchase_orders | id, ${PO_COLUMNS} | quote_id=q1`,
  ...SALES_ORDER, ...REWORK,
];
const SHARED_REQUESTS = [
  "jobs | * | id=j1",
  "invoices | id, invoice_ref, status, subtotal, total, amount_paid | job_id=j1",
  "credit_notes | id, invoice_id, status, subtotal | invoice_id in i1,i2",
  "quote_line_items | id, quantity, unit_price, declined | quote_id=q1",
  `purchase_orders | id, job_id, ${PO_COLUMNS} | quote_id.eq.q1,job_id.in.(j1)`,
  ...SALES_ORDER, ...REWORK,
];

describe("the reads behind a job's margin", () => {
  it.each([["its own reads", false, OWN_REQUESTS], ["the opening's shared reads", true, SHARED_REQUESTS]] as const)(
    "from %s: these requests, each once, and exactly these figures", async (_, shared, requests) => {
      const { value, rounds } = await load({}, shared);
      expect(rounds.flat().sort()).toEqual([...requests].sort());
      expect(h.given).toEqual([{
        cancelled: false,
        invoices: [{ id: "i1", status: "sent", subtotal: "600.10" }, { id: "i2", status: "paid", subtotal: 200 }],
        credits: [{ invoice_id: "i1", status: "issued", subtotal: "50.10" }, { invoice_id: "i2", status: "draft", subtotal: 20 }],
        salesOrder: { id: "so1", so_number: "SO-1", total_value: 900 },
        salesOrderJobCount: 2,
        quoteLines: [{ quantity: 2, unit_price: 400, declined: false }, { quantity: 1, unit_price: 50, declined: true }],
        pos: [tables.purchase_orders[1], tables.purchase_orders[0]], // the job's own first, then its quote's
        reworkCosts: ["12.50", 7.5],
        hours: null,
        truncated: false,
      }]);
      expect(value).toMatchObject({ revenue: { basis: "invoiced", pence: 75000 }, spend: { pence: 11000, count: 2 }, reworkPence: 2000, costPence: 13000, marginPence: 62000, marginPct: 82.7 });
    });

  it.each([["its own reads", false], ["the opening's shared reads", true]])("from %s: the job first, then the parts together, then only what needed them", async (_, shared) => {
    const { rounds } = await load({}, shared);
    const orders = shared ? ["purchase_orders"] : ["purchase_orders", "purchase_orders"];
    expect(rounds.map(tablesOf)).toEqual([
      ["jobs"],
      ["invoices", "job_rework_entries", "jobs", ...orders, "quote_line_items", "sales_orders"],
      ["credit_notes", "job_rework_entry_values"],
    ]);
  });

  it("actual hours are read beside the rest, only when the company has them switched on", async () => {
    expect((await load()).rounds.flat().join()).not.toContain("machine_runs");
    const { value, rounds } = await load({ plannedVsActual: true });
    expect(value?.hours).toEqual({ machine: 2, bench: 0, labour: 0 });
    expect(rounds).toHaveLength(3);
    expect(tablesOf(rounds[1])).toEqual(expect.arrayContaining(["invoices", "machine_runs", "operator_sessions"]));
  });

  it.each([
    ["invoices", ["invoices", "credit_notes"], { invoices: null, credits: null }],
    ["sales-orders", ["sales_orders"], { salesOrder: null, salesOrderJobCount: 1 }],
    ["quotes", ["quote_line_items"], { quoteLines: null }],
    ["purchase-orders", ["purchase_orders"], { pos: null }],
  ])("%s hidden: only that part is not asked for, and it is not known", async (section, left, unknown) => {
    for (const shared of [false, true]) {
      h.given = [];
      const { rounds } = await load({ hiddenSections: [section] }, shared);
      const asked = new Set(tablesOf(rounds.flat()));
      for (const table of Object.keys(tables).filter((name) => name !== "machine_runs")) expect(asked.has(table), table).toBe(!left.includes(table));
      expect(h.given).toEqual([expect.objectContaining(unknown)]);
    }
  });

  it("a read that fails in any part is a failure, never a figure", async () => {
    for (const table of Object.keys(tables)) for (const shared of [false, true]) {
      failing = table;
      const { value, error } = await load({ plannedVsActual: true }, shared);
      expect([value, Boolean(error)], table).toEqual([null, true]);
    }
    expect(h.given).toEqual([]);
  });

  it("a list cut short in any part says so", async () => {
    for (const table of ["invoices", "credit_notes", "quote_line_items", "purchase_orders", "job_rework_entry_values", "machine_runs"]) for (const shared of [false, true]) {
      endless = table;
      expect((await load({ plannedVsActual: true }, shared)).value?.truncated, table).toBe(true);
    }
  });
});
