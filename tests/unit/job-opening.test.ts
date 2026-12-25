/**
 * BOUNDARY (module 2, Jobs): what the panels of one opened job share (lib/jobs/job-opening), over a stand-in database.
 * Inputs: reads asked for together, one after another, after a save, after a company change and after a failure. Output: pass / fail only.
 * Proves: one request for everyone who asks at the same time, and never an answer from before a save, from another company or from a failed read.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({ signOffs: 0, revisions: 0 }));
vi.mock("@/lib/supabase", () => ({ supabase: null, isSupabaseConfigured: false }));
vi.mock("@/lib/job-signoff", () => ({
  listSignOffs: async () => { calls.signOffs += 1; return []; },
  getSignOffRevision: async () => { calls.revisions += 1; return { job_id: "j1", worksheet_version: calls.revisions, snapshot_sha256: "a" }; },
  customerSignOffEnabled: async () => false,
}));

import { readProgress } from "@/components/progress/customer-progress";
import { FRESH_MS, jobOpening } from "@/lib/jobs/job-opening";
import { loadJobMargin } from "@/lib/jobs/load-job-margin";
import { setPageCompany } from "@/lib/page-company";

type Row = Record<string, unknown>;
let tables: Record<string, Row[] | "fails">;
let asked: string[];
let clock: number;

const client = {
  from(table: string) {
    let one = false;
    const query: Row = {
      then: (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => {
        asked.push(table);
        const rows = tables[table] ?? [];
        const answer = rows === "fails" ? { data: null, error: { message: "boom" } } : { data: one ? rows[0] ?? null : rows, error: null };
        return Promise.resolve(answer).then(ok, bad);
      },
    };
    for (const step of ["select", "eq", "in", "or", "order", "range", "limit"]) query[step] = () => query;
    for (const step of ["single", "maybeSingle"]) query[step] = () => { one = true; return query; };
    return query;
  },
  rpc: async (name: string) => { asked.push(name); return { data: [], error: null }; },
} as unknown as SupabaseClient;
const open = () => jobOpening(client, "j1", () => clock);
const times = (table: string) => asked.filter((name) => name === table).length;

beforeEach(() => {
  asked = [];
  clock = 1_000;
  Object.assign(calls, { signOffs: 0, revisions: 0 });
  setPageCompany("org-a");
  tables = {
    jobs: [{ id: "j1", quote_id: "q1", job_no: "J-1", status: "open", finished_at: null, converted_from_sales_order_id: null }],
    invoices: [{ id: "i1", invoice_ref: "INV-1", status: "sent", subtotal: 100, total: 120, amount_paid: 0 }],
    credit_notes: [{ id: "c1", invoice_id: "i1", status: "issued", subtotal: 10 }],
    purchase_orders: [{ id: "p1", job_id: null, po_ref: "PO-2", supplier: "Steel Ltd", status: "sent", total_value: 20, linked_net: 20 }, { id: "p2", job_id: "j1", po_ref: "PO-1", supplier: "Steel Ltd", status: "sent", total_value: 10, linked_net: 10 }],
    quote_line_items: [{ id: "l1", quantity: 2, unit_price: 50, declined: false }],
  };
});

describe("one opened job", () => {
  it("is asked for once by everyone who needs it now, and again once the answer has aged", async () => {
    const job = open();
    await Promise.all([job.row(), job.row(), job.row()]);
    await job.row();
    expect(times("jobs")).toBe(1);
    clock += FRESH_MS;
    await job.row();
    expect(times("jobs")).toBe(2);
  });

  it("after a save the next part reads again, even when the read from before it is still on its way", async () => {
    const job = open();
    const before = job.row();
    job.forget();
    tables.jobs = [{ id: "j1", job_no: "J-1 changed" }];
    expect((await job.row()).data?.job_no).toBe("J-1 changed");
    await before;
    expect(times("jobs")).toBe(2);
    expect((await job.row()).data?.job_no).toBe("J-1 changed");
    expect(times("jobs")).toBe(2);
  });

  it("another company is given nothing of it", async () => {
    const job = open();
    await job.row();
    setPageCompany("org-b");
    tables.jobs = [];
    expect((await job.row()).data).toBeNull();
    expect(times("jobs")).toBe(2);
  });

  it("a read that failed is a failure for those who waited, and is asked for again by the next one", async () => {
    const job = open();
    tables.jobs = "fails";
    tables.invoices = "fails";
    const both = await Promise.all([job.row(), job.row()]);
    expect(both.every((answer) => answer.error && answer.data === null)).toBe(true);
    expect(times("jobs")).toBe(1);
    await expect(job.invoices()).rejects.toBeTruthy();
    tables.jobs = [{ id: "j1" }];
    tables.invoices = [];
    expect((await job.row()).data).toEqual({ id: "j1" });
    expect((await job.invoices()).rows).toEqual([]);
  });
});

describe("figures worked out from the shared reads", () => {
  const args = { jobId: "j1", role: "admin", hiddenSections: [] as string[] };

  it("the margin is the same as from its own reads, and what others read already isn't asked for again", async () => {
    // Its own reads ask for the job's orders and the quote's apart; this stand-in answers both with every order, so each still counts once.
    const own = await loadJobMargin(client, args);
    const job = open();
    asked = [];
    const shared = await loadJobMargin(client, args, undefined, job);
    expect({ ...shared, spend: { ...shared!.spend, open: [] } }).toEqual({ ...own, spend: { ...own!.spend, open: [] } });
    expect(shared!.spend!.open.map((po) => po.ref)).toEqual(["PO-1", "PO-2"]); // the job's own first, then its quote's
    await Promise.all([job.row(), job.invoices(), job.credits(["i1"]), job.orders("q1"), job.quoteLines("q1")]);
    for (const table of ["jobs", "invoices", "credit_notes", "purchase_orders", "quote_line_items"]) expect(times(table), table).toBe(1);
  });

  it("a hidden section is still never asked for, and a failed read is still an error, not a figure", async () => {
    asked = [];
    await loadJobMargin(client, { ...args, hiddenSections: ["invoices", "purchase-orders", "quotes"] }, undefined, open());
    for (const table of ["invoices", "credit_notes", "purchase_orders", "quote_line_items"]) expect(asked).not.toContain(table);
    await loadJobMargin(client, { ...args, role: "office" }, undefined, open()).then((figures) => expect(figures).toBeNull());
    tables.purchase_orders = "fails";
    await expect(loadJobMargin(client, args, undefined, open())).rejects.toBeTruthy();
  });

  it("the customer's progress is the same with the shared reads, and doesn't ask for the job or its invoices again", async () => {
    tables.quotes = [{ id: "q1", quote_ref: "QUO-1", status: "accepted" }];
    const own = await readProgress(client as never, { jobId: "j1" });
    const job = open();
    await Promise.all([job.row(), job.invoices()]);
    asked = [];
    expect(await readProgress(client as never, { jobId: "j1" }, job)).toEqual(own);
    expect(times("jobs")).toBe(1); // the quote's other jobs
    expect(times("invoices")).toBe(1); // those that name the quote
  });
});
