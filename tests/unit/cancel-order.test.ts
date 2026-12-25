/**
 * BOUNDARY (module 2, Jobs): cancelling an order and its job, and what every list then makes of a cancelled job. Made-up names only.
 * Inputs: a small in-memory stand-in for the database client and synthetic rows. Outputs: assertions; nothing is sent anywhere.
 * Must not change: the reason goes first, finished or running work is refused, hidden or failed reads never pass for "none", and a finish time
 * always beats the cancelled mark. The real database half (roles, triggers, the two filters together) is tests/db/cancel-order.test.ts.
 */
import { readFileSync } from "node:fs";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const bookings = vi.hoisted(() => ({ deleteBooking: vi.fn(), saveBooking: vi.fn() }));
vi.mock("@/lib/machine-schedule", async (original) => ({ ...(await original<typeof import("@/lib/machine-schedule")>()), ...bookings }));

import { CancelJobButton, CancelOrderBody, CancelSalesOrderButton, cancelWords } from "@/components/jobs/cancel-order-dialog";
import { MyJobs } from "@/components/workshop/my-jobs";
import { canArchiveJob } from "@/components/jobs/archive-selected-jobs";
import { awaitsCustomerPo } from "@/lib/accept-quote";
import { describeEntry } from "@/lib/activity";
import { activeJobFigures } from "@/lib/dashboard/active-jobs";
import { computeCustomerHistory } from "@/lib/customer-history";
import { chaseJobFacts } from "@/lib/email/chase/context";
import { benchStartCheck, finishCheck, playState, startCheck } from "@/lib/job-actions";
import { flowBadge } from "@/lib/job-flow";
import { CANCELLED_STILL_RUNNING, isCancelledJob } from "@/lib/job-status";
import { FINISHED_AFTER_CANCEL, boardTabOf, cancelNote, cancelledStillOn, countsAsOpen } from "@/lib/jobs/board-tab";
import { dueLightOf, inDueScope } from "@/lib/jobs/board-filters";
import {
  ALREADY_BACK, ALREADY_CANCELLED, CHECK_FAILED, type CancelClient, NEEDS_CONNECTION, ORDER_CHANGED, ORDER_DESPATCHED, ORDER_HIDDEN, ORDER_HIDDEN_PUT_BACK, PUT_BACK_FIRST, QUOTE_HIDDEN, REASON_NOT_SAVED,
  bookingLeftWarning, canCancelOrder, canPutBackOrder, cancelOrder, checkCancelReason, clearCancelMark, finishedRefusal, loadCancelCheck, orderJobState, outsourcedRefusal, putBackOrder,
  workingRefusal,
} from "@/lib/jobs/cancel-order";
import { jobMargin } from "@/lib/jobs/job-margin";
import { actionOffered, chipReplacesStatus, noMachineYet } from "@/lib/jobs/outsourced-state";
import { reopenedJob, rowToJob } from "@/lib/jobs/row-to-job";
import { jobMatchesFilter } from "@/lib/list-filter";
import { completeFinishedJobBookings } from "@/lib/machine-schedule";
import { MY_JOBS_LIMIT, myJobAction, myJobOffersPause, myJobs } from "@/lib/my-jobs";
import { deriveCustomerProgress } from "@/lib/progress/customer-progress";
import { profitFigure } from "@/lib/purchase-order-link";
import { canDespatch, canPutBackToOpen, isClosedOrder, ordersToConvert } from "@/lib/sales-order-convert";

type Row = Record<string, unknown>;
type Tables = Record<string, Row[]>;
const ORDER = "11111111-1111-4111-8111-111111111111";
const JOB = "22222222-2222-4222-8222-222222222222";
const REASON = "Customer rang, they no longer need the parts";

/** Only the calls cancel-order makes. `log` holds every write in order; `fail` answers a table (or rpc) with an error. */
function fakeClient(tables: Tables, options: { hidden?: string[]; fail?: Record<string, unknown>; before?: (table: string, op: string) => void } = {}) {
  const log: string[] = [];
  const matchOr = (row: Row, or: string) => or.split(",").some((part) => { const [column, , ...value] = part.split("."); return row[column] === value.join("."); });
  const from = (table: string) => {
    const tests: Array<(row: Row) => boolean> = [];
    let patch: Row | null = null;
    const query: Record<string, unknown> = {
      select: () => query, order: () => query, limit: () => query,
      update: (value: Row) => { patch = value; return query; },
      eq: (column: string, value: unknown) => { tests.push((row) => row[column] === value); return query; },
      neq: (column: string, value: unknown) => { tests.push((row) => row[column] !== value); return query; },
      in: (column: string, values: unknown[]) => { tests.push((row) => values.includes(row[column])); return query; },
      is: (column: string) => { tests.push((row) => row[column] == null); return query; },
      or: (filter: string) => { tests.push((row) => matchOr(row, filter)); return query; },
      then: (done: (answer: unknown) => unknown) => {
        options.before?.(table, patch ? "update" : "select");
        const failure = options.fail?.[patch ? `${table}:update` : table];
        if (failure) return Promise.resolve({ data: null, error: failure }).then(done);
        const rows = (tables[table] ?? []).filter((row) => tests.every((test) => test(row)));
        if (patch) { log.push(`${table} ${JSON.stringify(patch)} x${rows.length}`); rows.forEach((row) => Object.assign(row, patch)); }
        return Promise.resolve({ data: rows.map((row) => ({ ...row })), error: null }).then(done);
      },
    };
    return query;
  };
  const rpc = (name: string, args: Row) => {
    if (options.fail?.[name]) return Promise.resolve({ data: null, error: options.fail[name] });
    if (name === "section_allowed") return Promise.resolve({ data: !options.hidden?.includes(String(args.p_section)), error: null });
    log.push(`${name} ${args.p_state ?? ""}`.trim());
    return Promise.resolve({ data: null, error: null });
  };
  return { client: { from, rpc } as unknown as CancelClient, log };
}

const world = (job: Row = {}, order: Row = {}): Tables => ({
  sales_orders: [{ id: ORDER, so_number: "SO-0007", customer_po: "4500", status: "converted", quote_id: null, converted_to_job_id: JOB, ...order }],
  jobs: [{ id: JOB, job_no: "J-0001", status: "on_track", stage: "material", finished_at: null, inspected_at: null, quote_id: null, converted_from_sales_order_id: ORDER, ...job }],
});
const audit = () => vi.fn<(...args: unknown[]) => Promise<boolean>>(async () => true);
const cancel = (tables: Tables, options: Parameters<typeof fakeClient>[1] = {}, log = audit()) => {
  const fake = fakeClient(tables, options);
  return { fake, log, run: (target: Row = { jobId: JOB }, reason = REASON) => cancelOrder({ client: fake.client, orgId: "org", audit: log as never }, target, reason) };
};

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}"))); // The archive mark writes its own history line.
  bookings.deleteBooking.mockReset().mockResolvedValue(undefined);
  bookings.saveBooking.mockReset().mockResolvedValue(undefined);
});

afterAll(() => { vi.unstubAllGlobals(); });

describe("the one rule", () => {
  it("is the stored word with no finish time, in either shape of row", () => {
    expect(isCancelledJob({ status: "Cancelled" })).toBe(true);
    expect(isCancelledJob({ status: "cancelled", finished_at: null })).toBe(true);
    expect(isCancelledJob({ status: "overdue", cancelled: true, finished_at: "" })).toBe(true);
    expect(isCancelledJob({ status: "cancelled", finished_at: "2026-12-01T10:00:00Z" })).toBe(false);
    expect(isCancelledJob({ status: null })).toBe(false);
  });
});

describe("what cancelling would touch", () => {
  it("finds the order and the job from either one", async () => {
    for (const target of [{ orderId: ORDER }, { jobId: JOB }]) {
      const check = await loadCancelCheck(fakeClient(world()).client, target);
      expect(check).toMatchObject({ status: "ready", order: { ref: "4500" }, job: { jobNo: "J-0001" }, leftAlone: [] });
    }
  });

  it("refuses finished, running, clocked, sent-out and despatched work, each in its own words", async () => {
    const run = { id: "r", job_id: JOB, ended_at: null };
    const cases: Array<[Tables, string]> = [
      [world({ finished_at: "2026-12-01T10:00:00Z" }), finishedRefusal("J-0001")],
      [world({ stage: "rework" }), finishedRefusal("J-0001")],
      [{ ...world(), machine_runs: [run] }, workingRefusal("J-0001")],
      [{ ...world(), operator_sessions: [{ ...run, voided_at: null }] }, workingRefusal("J-0001")],
      [{ ...world(), job_outsourcing: [{ job_id: JOB, state: "in_progress", supplier_name: "Example Plating" }] }, outsourcedRefusal("J-0001", "Example Plating")],
      [world({}, { status: "despatched" }), ORDER_DESPATCHED],
      [world({ status: "cancelled" }, { status: "closed" }), ALREADY_CANCELLED],
    ];
    for (const [tables, message] of cases) {
      const { fake, log, run: go } = cancel(tables);
      expect(await loadCancelCheck(fake.client, { jobId: JOB })).toEqual({ status: "refused", message });
      expect(await go()).toEqual({ ok: false, message });
      expect(fake.log).toEqual([]);
      expect(log).not.toHaveBeenCalled();
    }
  });

  it("an ended run, a voided session and a supplier job that came back do not stop it", async () => {
    const tables = {
      ...world(), machine_runs: [{ id: "r", job_id: JOB, ended_at: "2026-12-01T10:00:00Z" }], operator_sessions: [{ id: "s", job_id: JOB, ended_at: null, voided_at: "2026-12-01T10:00:00Z" }],
      job_outsourcing: [{ job_id: JOB, state: "complete", supplier_name: "Example Plating" }],
    };
    expect((await loadCancelCheck(fakeClient(tables).client, { jobId: JOB })).status).toBe("ready");
  });

  it("a failed read refuses; only a table that is not there yet is ignored", async () => {
    for (const table of ["jobs", "machine_runs", "operator_sessions", "job_outsourcing", "purchase_orders:x", "section_allowed", "delivery_notes"]) {
      const answer = await loadCancelCheck(fakeClient(world(), { fail: { [table]: { code: "XX000", message: "broken" } } }).client, { jobId: JOB });
      expect(answer, table).toEqual(table === "purchase_orders:x" ? expect.objectContaining({ status: "ready" }) : { status: "failed", message: CHECK_FAILED });
    }
    expect((await loadCancelCheck(fakeClient(world(), { fail: { job_outsourcing: { code: "42P01", message: "relation does not exist" } } }).client, { jobId: JOB })).status).toBe("ready");
    expect(await loadCancelCheck(fakeClient(world(), { fail: { jobs: new TypeError("Failed to fetch") } }).client, { jobId: JOB })).toEqual({ status: "failed", message: NEEDS_CONNECTION });
  });

  it("names what stays as it is, and says when a section can't be seen", async () => {
    const tables = {
      ...world(),
      purchase_orders: [
        { id: "a", job_id: JOB, po_ref: "PO-0001", supplier: "Example Steel", status: "sent" }, { id: "b", job_id: JOB, po_ref: "PO-0002", supplier: "Example Steel", status: "received" },
        { id: "c", job_id: JOB, po_ref: "PO-0003", supplier: "Example Steel", status: "draft" },
      ],
      invoices: [{ id: "i", job_id: JOB, invoice_ref: null, status: "draft" }, { id: "j", job_id: JOB, invoice_ref: "INV-0001", status: "issued" }, { id: "k", job_id: JOB, invoice_ref: "INV-0002", status: "void" }],
      delivery_notes: [{ id: "d", job_id: JOB, dn_number: "DN-0001", status: "despatched" }, { id: "e", sales_order_id: ORDER, dn_number: "DN-0002", status: "pending" }],
    };
    const seen = await loadCancelCheck(fakeClient(tables).client, { orderId: ORDER });
    expect(seen).toMatchObject({ leftAlone: [
      "PO-0001 to Example Steel: tell the supplier. It still counts as cost.",
      "Draft invoice: still there. Void, credit or delete it if it is not owed.",
      "INV-0001: still there. Void, credit or delete it if it is not owed.",
      "DN-0001: already sent, still needs invoicing if it has not been.",
      "DN-0002: not sent out yet, still open.",
    ] });
    const hidden = await loadCancelCheck(fakeClient(tables, { hidden: ["purchase-orders", "invoices"] }).client, { orderId: ORDER });
    expect(hidden).toMatchObject({ leftAlone: [
      "You can't see Purchase Orders, so check with someone who can.", "You can't see Invoices, so check with someone who can.",
      "DN-0001: already sent, still needs invoicing if it has not been.", "DN-0002: not sent out yet, still open.",
    ] });
  });

  it("also names an invoice made with only the quote's number, once each, with a job or without", async () => {
    const QUOTE = "33333333-3333-4333-8333-333333333333";
    const invoices = [
      { id: "i", job_id: null, quote_ref: "QUO-0123", invoice_ref: "INV-0009", status: "issued", created_at: "2026-11-01" },
      { id: "j", job_id: JOB, quote_ref: "QUO-0123", invoice_ref: "INV-0010", status: "issued", created_at: "2026-11-02" },
      { id: "k", job_id: null, quote_ref: "QUO-0999", invoice_ref: "INV-0011", status: "issued", created_at: "2026-11-03" },
      { id: "l", job_id: null, quote_ref: null, invoice_ref: "INV-0012", status: "issued", created_at: "2026-11-04" },
    ];
    const quotes = [{ id: QUOTE, quote_ref: "QUO-0123" }];
    const line = (ref: string) => `${ref}: still there. Void, credit or delete it if it is not owed.`;
    const withJob = { ...world({ quote_id: QUOTE }, { quote_id: QUOTE }), invoices, quotes };
    expect(await loadCancelCheck(fakeClient(withJob).client, { jobId: JOB })).toMatchObject({ leftAlone: [line("INV-0009"), line("INV-0010")] });
    const noJob: Tables = { ...world({}, { status: "open", converted_to_job_id: null, quote_id: QUOTE }), jobs: [], invoices, quotes };
    expect(await loadCancelCheck(fakeClient(noJob).client, { orderId: ORDER })).toMatchObject({ job: null, leftAlone: [line("INV-0009"), line("INV-0010")] });
    // Quotes hidden: the number kept on the order is used; with none kept, it says so instead of "none".
    const kept = { ...noJob, quotes: [], sales_orders: [{ ...noJob.sales_orders[0], quote_ref: "QUO-0123" }] };
    expect(await loadCancelCheck(fakeClient(kept).client, { orderId: ORDER })).toMatchObject({ leftAlone: [line("INV-0009"), line("INV-0010")] });
    expect(await loadCancelCheck(fakeClient({ ...noJob, quotes: [] }).client, { orderId: ORDER })).toMatchObject({ leftAlone: [QUOTE_HIDDEN] });
  });

  it("a job from an order is refused when Sales Orders is hidden; a job with no order is not", async () => {
    expect(await loadCancelCheck(fakeClient(world(), { hidden: ["sales-orders"] }).client, { jobId: JOB })).toEqual({ status: "refused", message: ORDER_HIDDEN });
    expect(await loadCancelCheck(fakeClient(world({ converted_from_sales_order_id: null }), { hidden: ["sales-orders"] }).client, { jobId: JOB })).toMatchObject({ status: "ready", order: null });
  });
});

describe("cancelling", () => {
  it("needs a reason of 10 to 500 characters after trimming", () => {
    expect(checkCancelReason("   too short ").ok).toBe(false);
    expect(checkCancelReason("x".repeat(501)).ok).toBe(false);
    expect(checkCancelReason(`  ${REASON} `)).toEqual({ ok: true, reason: REASON });
  });

  it("saves the reason on both records first, then the job, its archive mark, the order and the bookings", async () => {
    const tables = { ...world(), machine_bookings: [{ id: "b1", job_id: JOB, status: "booked" }, { id: "b2", job_id: JOB, status: "complete" }] };
    const { fake, log, run } = cancel(tables);
    expect(await run()).toEqual({ ok: true, message: "Order 4500 closed and J-0001 taken off the board.", warning: undefined });
    expect(log.mock.calls.map(([entry]) => entry)).toEqual([
      { action: "REJECT", entityTable: "sales_orders", entityId: ORDER, metadata: { cancelled: true, reason: REASON, so_number: "SO-0007" } },
      { action: "REJECT", entityTable: "jobs", entityId: JOB, metadata: { cancelled: true, reason: REASON, job_no: "J-0001" } },
    ]);
    expect(fake.log).toEqual(['jobs {"status":"cancelled"} x1', "set_archive_state archived", 'sales_orders {"status":"closed"} x1']);
    expect(bookings.deleteBooking.mock.calls).toEqual([["b1"]]);
    expect(bookings.saveBooking).not.toHaveBeenCalled();
  });

  it("changes nothing when the reason can't be saved", async () => {
    const { fake, run } = cancel(world(), {}, vi.fn(async () => false) as never);
    expect(await run()).toEqual({ ok: false, message: REASON_NOT_SAVED });
    expect(fake.log).toEqual([]);
  });

  it("someone finishing the job in between is refused, and the order stays as it was", async () => {
    const tables = world();
    const { run } = cancel(tables, { before: (table, op) => { if (table === "jobs" && op === "update") tables.jobs[0].finished_at = "2026-12-24T10:00:00Z"; } });
    expect(await run()).toEqual({ ok: false, message: finishedRefusal("J-0001") });
    expect(tables.sales_orders[0].status).toBe("converted");
    expect(tables.jobs[0].status).toBe("on_track");
  });

  it("an order changed in between says so, and pressing again finishes the rest", async () => {
    const tables = world();
    let moved = false;
    const { run } = cancel(tables, { before: (table, op) => { if (table === "sales_orders" && op === "update" && !moved) { moved = true; tables.sales_orders[0].status = "in_production"; } } });
    expect(await run()).toEqual({ ok: false, message: ORDER_CHANGED });
    expect(await run()).toMatchObject({ ok: true });
    expect(tables.sales_orders[0].status).toBe("closed");
    expect(tables.jobs[0].status).toBe("cancelled");
  });

  it("a booking with recorded time is kept and marked complete; one that can't be moved is said", async () => {
    const tables = () => ({ ...world(), machine_bookings: [{ id: "b1", job_id: JOB, status: "running", estimated_hours: 6, hours_done: 2 }] });
    bookings.deleteBooking.mockRejectedValue({ hint: "booking_has_runs" });
    expect(await cancel(tables()).run()).toMatchObject({ ok: true, warning: undefined });
    expect(bookings.saveBooking).toHaveBeenCalledWith(expect.objectContaining({ id: "b1", status: "complete" }));
    bookings.deleteBooking.mockRejectedValue(new Error("no"));
    expect(await cancel(tables()).run()).toMatchObject({ ok: true, warning: bookingLeftWarning("J-0001") });
  });

  it("an order with no job is only closed", async () => {
    const tables = { ...world({}, { status: "open", converted_to_job_id: null }), jobs: [] };
    const { fake, run } = cancel(tables);
    expect(await run({ orderId: ORDER })).toMatchObject({ ok: true, message: "Order 4500 closed." });
    expect(fake.log).toEqual(['sales_orders {"status":"closed"} x1']);
  });
});

describe("putting back", () => {
  const back = (tables: Tables, options = {}, log = audit()) => { const fake = fakeClient(tables, options); return { fake, log, run: (target: Row) => putBackOrder({ client: fake.client, orgId: "org", audit: log as never }, target) }; };

  it("undoes the archive mark, the order and the job, the job's own mark last", async () => {
    const { fake, log, run } = back(world({ status: "cancelled" }, { status: "closed" }));
    expect(await run({ jobId: JOB })).toEqual({ ok: true, message: "Order 4500 and J-0001 put back." });
    expect(fake.log).toEqual(["set_archive_state auto", 'sales_orders {"status":"converted"} x1', 'jobs {"status":"on_track"} x1']);
    expect(log.mock.calls.map(([entry]) => (entry as Row).action)).toEqual(["ACCEPT", "ACCEPT"]);
  });

  it("opens an order that has no job, never as confirmed", async () => {
    const { fake, run } = back({ ...world({}, { status: "closed", converted_to_job_id: null }), jobs: [] });
    expect(await run({ orderId: ORDER })).toMatchObject({ ok: true });
    expect(fake.log).toEqual(['sales_orders {"status":"open"} x1']);
  });

  it("does nothing to a job that is not cancelled, or when Sales Orders is hidden", async () => {
    expect(await back(world()).run({ jobId: JOB })).toEqual({ ok: false, message: ALREADY_BACK });
    expect(await back(world({ status: "cancelled" }), { hidden: ["sales-orders"] }).run({ jobId: JOB })).toEqual({ ok: false, message: ORDER_HIDDEN_PUT_BACK });
  });

  it("a reopen clears the mark only when there is one, and stops when it can't", async () => {
    const plain = fakeClient(world({ finished_at: "2026-12-01T10:00:00Z" }));
    await clearCancelMark(plain.client, "org", JOB);
    expect(plain.log).toEqual([]);
    const marked = world({ status: "cancelled", finished_at: "2026-12-01T10:00:00Z" }, { status: "closed" });
    const undo = fakeClient(marked);
    await clearCancelMark(undo.client, "org", JOB);
    expect(undo.log).toEqual(["set_archive_state auto", 'sales_orders {"status":"converted"} x1', 'jobs {"status":"on_track"} x1']);
    expect([marked.jobs[0].status, marked.sales_orders[0].status]).toEqual(["on_track", "converted"]);
    await expect(clearCancelMark(fakeClient(world({ status: "cancelled" }), { fail: { "jobs:update": new Error("no") } }).client, "org", JOB)).rejects.toThrow();
  });
});

describe("reopening a job finished after it was cancelled, for someone who may not undo all of it", () => {
  const both = () => world({ status: "cancelled", finished_at: "2026-12-01T10:00:00Z" }, { status: "closed" });
  const refused = { code: "42501", message: "Only admin and office can archive records." };

  it("stops and keeps the job's mark, so Put back is still offered", async () => {
    const cases: Array<[string, Tables, Parameters<typeof fakeClient>[1]]> = [
      ["the archive mark is refused, no order", { ...world({ status: "cancelled", finished_at: "2026-12-01T10:00:00Z", converted_from_sales_order_id: null }), sales_orders: [] }, { fail: { set_archive_state: refused } }],
      ["the order can't be seen (the workshop)", { ...both(), sales_orders: [] }, { fail: { set_archive_state: refused } }],
      ["Sales Orders is hidden", both(), { hidden: ["sales-orders"] }],
    ];
    for (const [name, tables, options] of cases) {
      const fake = fakeClient(tables, options);
      await expect(clearCancelMark(fake.client, "org", JOB), name).rejects.toThrow(PUT_BACK_FIRST);
      expect(tables.jobs[0].status, name).toBe("cancelled");
      expect(fake.log, name).toEqual([]);
    }
  });

  it("an order whose update changes no row stops it too", async () => {
    const tables = both();
    const fake = fakeClient(tables, { before: (table, op) => { if (table === "sales_orders" && op === "update") tables.sales_orders = []; } });
    await expect(clearCancelMark(fake.client, "org", JOB)).rejects.toThrow(PUT_BACK_FIRST);
    expect(tables.jobs[0].status).toBe("cancelled");
  });

  it("a failure that is not about who they are is not put down to that", async () => {
    await expect(clearCancelMark(fakeClient(both(), { fail: { set_archive_state: new TypeError("Failed to fetch") } }).client, "org", JOB)).rejects.toThrow("Failed to fetch");
  });
});

describe("the Job Board", () => {
  const cancelled = rowToJob({ id: JOB, job_no: "J-0001", customer: "Example Ltd", status: "cancelled", stage: "machining", started_at: "2026-11-01T08:00:00Z", date_required: "2026-11-20", assigned_to: "me" });
  const finishedSince = rowToJob({ id: JOB, job_no: "J-0001", customer: "Example Ltd", status: "cancelled", stage: "inspection", started_at: "2026-11-01T08:00:00Z", finished_at: "2026-11-02T08:00:00Z" });

  it("shows Cancelled, under Archived, with nothing due and nothing to press", () => {
    expect(flowBadge(cancelled)).toEqual({ status: "cancelled", label: "Cancelled" });
    expect(boardTabOf(cancelled, undefined, 3, false)).toBe("archived");
    expect(inDueScope(cancelled)).toBe(false);
    expect(dueLightOf(cancelled)).toBeNull();
    expect(jobMatchesFilter("overdue", cancelled, "2026-12-24", new Set(), new Set())).toBe(false);
    const context = { viewer: false } as never;
    for (const check of [startCheck(cancelled, context), benchStartCheck(cancelled, context, false), finishCheck(cancelled, context)]) expect(check).toMatchObject({ enabled: false, reason: "Cancelled: put it back first" });
    expect(playState(cancelled, { viewer: false }, { machines: [], bench: false, running: false } as never, { hasRuns: true, lastEnd: null, lastMachines: [], lastBench: false } as never, String).button).toBeNull();
    expect(canArchiveJob(cancelled)).toBe(false);
    expect(myJobs([cancelled] as never, "me", 20, "2026-12-24")).toHaveLength(0);
  });

  it("stays under Open while someone is on it, so it can be paused", () => {
    expect(boardTabOf(cancelled, "archived", 3, true)).toBe("active");
    expect(cancelNote(cancelled, true)).toBe(CANCELLED_STILL_RUNNING);
    expect(cancelNote(cancelled, false)).toBeNull();
  });

  it("a refresh that changes nothing about cancelled jobs gives the same answer, whoever starts or stops on other jobs", () => {
    const open = { id: "j-open", status: "active" }, gone = { id: "j-gone", status: "cancelled" };
    const on = (...ids: string[]) => cancelledStillOn([open, gone], (job) => ids.includes(job.id));
    expect(on()).toBe("");
    expect(on("j-open")).toBe("");
    expect(on("j-open", "j-gone")).toBe("j-gone");
    expect(on("j-gone")).toBe("j-gone");
  });

  it("while it is only there to be paused no tile counts it, as on the dashboard", () => {
    expect(countsAsOpen(cancelled, "active")).toBe(false);
    expect(countsAsOpen({ ...cancelled, cancelled: false }, "active")).toBe(true);
    expect(countsAsOpen(finishedSince, "active")).toBe(true);
    expect(countsAsOpen(finishedSince, "done")).toBe(false);
    const page = readFileSync("app/(dashboard)/jobs/page.tsx", "utf8");
    expect(page).toContain("const openCount = jobs.filter((job) => countsAsOpen(job, showOf(job))).length;");
    expect(page).toContain('jobStatusOf(job) === status && showOf(job) !== "archived" && !isCancelledJob(job)).length;');
    // Every view of a job (table, list, card) says it beside its status, from the one answer the page works out for the row.
    expect(page).toContain("cancelNote: cancelNote(job, onItNow(job))");
    expect(readFileSync("components/jobs/job-board-row.tsx", "utf8").match(/<JobStatusBadges job=\{job\} note=\{cancelNote\}/g)).toHaveLength(3);
  });

  it("My jobs shows it to the person still running it, only to be paused", () => {
    const mine = (running: string[]) => myJobs([cancelled] as never, "me", MY_JOBS_LIMIT, "2026-12-24", new Set(running));
    expect(mine(["another"])).toEqual([]);
    expect(mine([JOB])).toMatchObject([{ id: JOB, cancelled: true }]);
    expect(myJobAction(mine([JOB])[0], "workshop")).toEqual({ kind: "view", label: "Pause it on the Job Board" });
    expect(myJobAction(mine([JOB])[0], "viewer").label).toBe("View on the Job Board");
    expect(myJobOffersPause(mine([JOB])[0], "workshop")).toBe(false);
    const card = renderToStaticMarkup(createElement(MyJobs, { jobs: mine([JOB]), role: "workshop", canOpenJobs: true }));
    expect(card).toContain(CANCELLED_STILL_RUNNING);
    expect(card).toContain("Pause it on the Job Board");
    for (const gone of ["Finish on the Job Board", 'data-testid="my-job-due"', ">Late<"]) expect(card).not.toContain(gone);
    const workshop = readFileSync("lib/dashboard/load-workshop.ts", "utf8");
    expect(workshop).toContain('.eq("operator_id", userId!).is("ended_at", null).eq("jobs.status", "cancelled").is("jobs.finished_at", null)');
  });

  it("says on the row that a job finished after a cancel still needs Put back, until it has been", () => {
    expect(cancelNote(finishedSince, false)).toBe(FINISHED_AFTER_CANCEL);
    expect(cancelNote({ ...finishedSince, inspected_at: "2026-11-03T08:00:00Z" }, false)).toBe(FINISHED_AFTER_CANCEL);
    expect(cancelNote({ ...finishedSince, cancelled: false }, false)).toBeNull();
    expect(cancelNote({ ...cancelled, cancelled: false }, true)).toBeNull();
  });

  it("a Finish sent after the cancel brings it back as Waiting for inspection, whatever the archive mark says", () => {
    expect(boardTabOf(finishedSince, "archived", 3, false)).toBe("active");
    expect(flowBadge(finishedSince).label).toBe("Waiting for inspection");
    const passed = { ...finishedSince, inspected_at: new Date().toISOString() };
    expect(boardTabOf(passed, "archived", 3, false)).toBe("done");
    expect(boardTabOf({ ...passed, cancelled: false }, "archived", 3, false)).toBe("archived");
    expect(reopenedJob(finishedSince)).toMatchObject({ cancelled: false, finished_at: "", stage: "machining" });
  });

  it("an unfinished job is never archived by an old by-hand choice", () => {
    expect(boardTabOf({ ...cancelled, cancelled: false }, "archived", 3, false)).toBe("active");
  });

  it("is not flagged for a machine or offered to a supplier", () => {
    expect(noMachineYet({ id: JOB, cancelled: true }, { plannedJobIds: new Set(), outsourcedJobIds: new Set() })).toBe(false);
    expect(actionOffered("mark", null, { cancelled: true })).toBe(false);
    expect(actionOffered("mark", null, {})).toBe(true);
    expect(chipReplacesStatus({ jobId: JOB, state: "to_be_sent" } as never, { cancelled: true })).toBe(false);
  });
});

describe("the other lists", () => {
  it("sales orders: closed is never made into a job, and Put back is not offered on work that is complete", () => {
    expect(ordersToConvert([{ status: "closed" }, { status: "open" }])).toEqual([{ status: "open" }]);
    expect(isClosedOrder({ status: "closed" })).toBe(true);
    const order = { id: ORDER, status: "converted", convertedJob: "J-0001" };
    expect(canCancelOrder({ ...order, jobState: "open" })).toBe(true);
    expect(canCancelOrder({ ...order, jobState: "complete" })).toBe(false);
    expect(canCancelOrder({ ...order, id: undefined })).toBe(false);
    for (const status of ["despatched", "closed"]) expect(canCancelOrder({ id: ORDER, status })).toBe(false);
    expect(canPutBackOrder({ id: ORDER, status: "closed" })).toBe(true);
    expect(canPutBackOrder({ ...order, status: "closed", jobState: "cancelled" })).toBe(true);
    expect(canPutBackOrder({ ...order, status: "closed", jobState: "complete" })).toBe(false);
    expect(orderJobState({ status: "cancelled", finished_at: "2026-12-01T10:00:00Z", inspected_at: "2026-12-02T10:00:00Z" })).toBe("open");
  });

  it("sales orders: never two ways back at once, never a way back beside Cancel, and both ways end at open when there is no job", async () => {
    for (const status of ["open", "confirmed", "in_production", "despatched", "converted", "closed"]) {
      for (const job of [{}, { convertedJob: "J-0001", jobState: "open" }, { convertedJob: "J-0001", jobState: "cancelled" }, { convertedJob: "J-0001", jobState: "complete" }] as const) {
        const order = { id: ORDER, status, ...job };
        expect([canPutBackToOpen(order), canPutBackOrder(order), canCancelOrder(order)].filter(Boolean).length, JSON.stringify(order)).toBeLessThanOrEqual(1);
        if (canDespatch(order)) expect(canPutBackToOpen({ ...order, status: "despatched" }), JSON.stringify(order)).toBe(true);
      }
    }
    // Despatched by mistake, put back, then cancelled and put back again.
    expect(canCancelOrder({ id: ORDER, status: "open" })).toBe(true);
    const tables: Tables = { sales_orders: [{ id: ORDER, so_number: "SO-1", status: "closed", converted_to_job_id: null, quote_id: null }], jobs: [] };
    const { client } = fakeClient(tables);
    expect(await putBackOrder({ client, orgId: "org", audit: async () => true }, { orderId: ORDER })).toMatchObject({ ok: true });
    expect(tables.sales_orders[0].status).toBe("open");
  });

  it("every dashboard read of unfinished jobs leaves cancelled ones out", () => {
    // The workshop's own lists ask the database to leave them out.
    const workshop = readFileSync("lib/dashboard/load-workshop.ts", "utf8");
    const reads = workshop.split("\n").filter((line) => /(is\("finished_at", null\)|finished_at\.is\.null)/.test(line) && line.includes('("jobs")'));
    expect(reads).toHaveLength(2);
    for (const line of reads) expect(line).toContain(".or(NOT_CANCELLED_JOBS_FILTER)");
    // Every other count comes from one read of the jobs in play, which leaves them out itself: open, due, late, on time, running, due soon.
    const job = { id: "a", job_no: "J-1", customer: "Sample Works", status: "cancelled", stage: null, started_at: "2026-11-01T08:00:00Z", finished_at: null, inspected_at: null, date_required: "2026-11-05", due_date: null };
    const count = (status: string | null, today: string) => { const f = activeJobFigures([{ ...job, status }], today, "2026-11-10"); return [f.open.length, f.openJobs, f.openDue, f.late, f.onTime, f.running, f.unfinishedDue]; };
    expect(count("cancelled", "2026-11-03")).toEqual([0, 0, 0, 0, 0, 0, 0]);
    expect(count("cancelled", "2026-11-07")).toEqual([0, 0, 0, 0, 0, 0, 0]);
    expect(count(null, "2026-11-03")).toEqual([1, 1, 1, 0, 1, 1, 1]);
    expect(count(null, "2026-11-07")).toEqual([1, 1, 0, 1, 0, 1, 0]);
    // Nothing on the dashboard reads the jobs for a count any other way.
    for (const file of ["app/(dashboard)/dashboard/page.tsx", "lib/dashboard/load-overview.ts", "lib/dashboard/dashboard-reads.ts"]) {
      expect(readFileSync(file, "utf8"), file).not.toMatch(/head\([^)]*"jobs"|OPEN_JOBS_FILTER|RUNNING_JOBS_FILTER|is\("finished_at", null\)/);
    }
  });

  it("a closed sales order waits for nothing, so it is never left on Open", () => {
    expect(awaitsCustomerPo({ ref: "SO-0001", customerPo: "", status: "closed" })).toBe(false);
    expect(awaitsCustomerPo({ ref: "SO-0001", customerPo: "", status: "converted" })).toBe(true);
  });

  it("the schedule treats its leftover bookings as done", () => {
    const left = [{ id: "b", jobId: JOB, status: "booked" }] as never;
    expect(completeFinishedJobBookings(left, [{ id: JOB, finishedAt: "", cancelled: true }])).toMatchObject([{ status: "complete" }]);
    expect(completeFinishedJobBookings(left, [{ id: JOB, finishedAt: "" }])).toMatchObject([{ status: "booked" }]);
  });

  it("a customer's progress, chase wording and history do not call it active", () => {
    const words = (jobs: Row[]) => deriveCustomerProgress({ jobs: jobs as never }).find((stage) => stage.key === "job");
    const one = { id: "a", jobNo: "J-0001", status: "cancelled", finishedAt: null };
    expect(words([one])).toMatchObject({ colour: "grey", words: "Job cancelled" });
    expect(words([one, { id: "b", jobNo: "J-0002", status: "complete" }])).toMatchObject({ colour: "green", words: "Job complete" });
    expect(words([one, { id: "b", jobNo: "J-0002", status: "on_track" }])).toMatchObject({ words: "Job in progress" });
    const order = { status: "sent", received_at: null, expected_delivery: "2026-12-30" } as never;
    expect(chaseJobFacts({ job_no: "J-0001", stage: "material", status: "cancelled", finished_at: null }, [order])).toEqual({ jobNumber: "J-0001", jobState: "", partsAwaited: null, partsExpected: null });
    expect(computeCustomerHistory({ quotes: [], jobs: [{ status: "cancelled" }, { status: null }], salesOrders: [], invoices: null })).toMatchObject({ jobsTotal: 2, jobsActive: 1 });
  });

  it("counts no order or quote value as sold, but still counts an issued invoice", () => {
    const base = { invoices: [], credits: [], salesOrder: { id: "s", total_value: 500 }, pos: [], reworkCosts: [], hours: null, truncated: false };
    expect(jobMargin({ ...base, cancelled: true }).revenue).toMatchObject({ pence: null, reason: "Cancelled, so the order value is not counted." });
    expect(jobMargin(base).revenue.pence).toBe(50000);
    expect(jobMargin({ ...base, cancelled: true, invoices: [{ id: "i", status: "issued", subtotal: 40 }] }).revenue.pence).toBe(4000);
    const profit = { kind: "job" as const, canRead: { invoices: true, quotes: true, purchaseOrders: true }, pos: [], invoices: [], credits: [], quoteLines: [{ quantity: 1, unit_price: 10, declined: false }] };
    expect(profitFigure({ ...profit, cancelled: true }).state).toBe("unavailable");
    expect(profitFigure(profit).state).toBe("estimate");
  });

  it("history says who pressed Cancel and why, and Put back", () => {
    const entry = { id: "e", created_at: "2026-12-24T10:00:00Z", actor_name: "Alice", actor_email: "a@example.test", entity_table: "jobs", entity_id: JOB, changes: null, snapshot: null };
    expect(describeEntry({ ...entry, action: "REJECT", metadata: { cancelled: true, reason: REASON } } as never)).toEqual({ title: "Cancel pressed", details: [`Reason: ${REASON}`] });
    expect(describeEntry({ ...entry, action: "ACCEPT", metadata: { put_back: true } } as never).title).toBe("Put back");
    expect(describeEntry({ ...entry, action: "REJECT", metadata: {} } as never).title).not.toBe("Cancel pressed");
  });
});

describe("the buttons and the box", () => {
  const html = (node: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(node);
  const job = { id: JOB, job_no: "J-0001", stage: "material" };
  const press = () => undefined;

  it("names what it does and what it does it to", () => {
    expect(html(createElement(CancelJobButton, { job, onPress: press }))).toContain('aria-label="Cancel job: J-0001"');
    expect(html(createElement(CancelJobButton, { job: { ...job, from_sales_order: true }, onPress: press }))).toContain('aria-label="Cancel order: J-0001"');
    expect(html(createElement(CancelJobButton, { job: { ...job, cancelled: true }, onPress: press }))).toContain('aria-label="Put back: J-0001"');
    expect(html(createElement(CancelJobButton, { job: { ...job, finished_at: "2026-12-01T10:00:00Z" }, onPress: press }))).toBe("");
    expect(html(createElement(CancelSalesOrderButton, { order: { id: ORDER, ref: "4500", status: "open", convertedJob: "" }, onPress: press }))).toContain('aria-label="Cancel order: Order 4500"');
    expect(html(createElement(CancelSalesOrderButton, { order: { ref: "4500", status: "open", convertedJob: "" }, onPress: press }))).toBe("");
  });

  it("says only what is really there, and that nothing is deleted or e-mailed", () => {
    const both = { status: "ready" as const, order: { id: ORDER, ref: "4500", soNumber: "", status: "converted", quoteId: null }, job: { id: JOB, jobNo: "J-0001", quoteId: null }, leftAlone: ["DN-0001: x"] };
    expect(cancelWords(both)).toBe("Use this when the customer has cancelled. Order 4500 will be closed and J-0001 will come off the Job Board, the late lists and the machine schedule. Nothing is deleted and nothing is e-mailed. You can put it back.");
    expect(cancelWords({ ...both, order: null })).toContain("cancelled. J-0001 will come off");
    const body = html(createElement(CancelOrderBody, { check: both, reason: "", error: null, busy: false, online: true, onReason: press }));
    expect(body).toContain("These stay as they are, sort them separately:");
    expect(html(createElement(CancelOrderBody, { check: null, reason: "", error: null, busy: false, online: false, onReason: press }))).toContain(NEEDS_CONNECTION);
  });
});
