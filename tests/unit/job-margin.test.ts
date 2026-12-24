/**
 * BOUNDARY: unit tests for the admin-only job margin card (lib/jobs/job-margin.ts, lib/jobs/load-job-margin.ts,
 * components/jobs/job-margin-card.tsx). Pence arithmetic, cancelled PO exclusion, an unlinked commercial value is null (never £0),
 * non-admin roles make zero queries, hidden sections are never queried, a failed read throws (the card shows Retry) and a capped list
 * is flagged as incomplete. The client is a fake; nothing here writes.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase", () => ({ supabase: null, isSupabaseConfigured: false }));
vi.mock("@/lib/org-settings", () => ({ useOrgSettings: () => ({ hiddenNav: [] }) }));
vi.mock("@/lib/use-user", () => ({ useUser: () => ({ activeRole: "admin", hiddenSections: [] }) }));

import { JobMarginCard, JobMarginSummary, MARGIN_INCOMPLETE_TEXT } from "@/components/jobs/job-margin-card";
import { MAX_LIST_ROWS } from "@/lib/fetch-all";
import { type JobMarginInputs, NOT_LINKED_TEXT, jobMargin } from "@/lib/jobs/job-margin";
import { canSeeJobMargin, loadJobMargin } from "@/lib/jobs/load-job-margin";

const NOW = new Date("2026-12-04T12:00:00Z");
const base = (over: Partial<JobMarginInputs> = {}): JobMarginInputs => ({
  invoices: [], credits: [], pos: [], reworkCosts: [], hours: { machine: 0, bench: 0, labour: 0 }, truncated: false, ...over,
});

describe("jobMargin (pure)", () => {
  it("works in pence: 0.1 + 0.2 style sums are exact", () => {
    const m = jobMargin(base({
      invoices: [{ id: "i1", status: "sent", subtotal: "100.10" }, { id: "i2", status: "paid", subtotal: 0.2 }],
      credits: [{ invoice_id: "i1", status: "issued", subtotal: "0.10" }],
      pos: [{ id: "p1", status: "received", total_value: "40.05" }, { id: "p2", status: "sent", total_value: 9.95 }],
      reworkCosts: ["0.1", 0.2],
    }));
    expect(m.revenue).toMatchObject({ basis: "invoiced", pence: 10020 });
    expect(m.spend).toMatchObject({ pence: 5000, count: 2, openCount: 1, receivedCount: 1 });
    expect(m.reworkPence).toBe(30);
    expect(m.costPence).toBe(5030);
    expect(m.marginPence).toBe(4990);
    expect(m.marginPct).toBe(49.8);
  });

  it("excludes cancelled purchase orders from spend and from the open list", () => {
    const m = jobMargin(base({
      invoices: [{ id: "i1", status: "sent", subtotal: 100 }],
      pos: [{ id: "p1", status: "cancelled", total_value: 999 }, { id: "p2", status: "partial_received", total_value: 10, po_ref: "PO-2", supplier: "Steel Co", expected_delivery: "2026-12-10" }],
    }));
    expect(m.spend?.pence).toBe(1000);
    expect(m.spend?.count).toBe(1);
    expect(m.spend?.open.map((po) => po.ref)).toEqual(["PO-2"]);
    expect(m.spend?.open[0]).toMatchObject({ supplier: "Steel Co", expectedDelivery: "2026-12-10", pence: 1000 });
  });

  it("a cancelled job with a cancelled order: only the order still live is a cost, and the customer's order value is not counted", () => {
    const pos = [{ id: "p1", status: "cancelled", total_value: 999 }, { id: "p2", status: "sent", total_value: 10 }];
    const m = jobMargin(base({ cancelled: true, salesOrder: { id: "so1", total_value: 500 }, pos }));
    expect(m.spend).toMatchObject({ pence: 1000, count: 1, openCount: 1 });
    expect(m.revenue.pence).toBeNull();
    expect(m.marginPence).toBeNull();
  });

  it("counts a PO linked to both job and quote once, and uses the allocated part (linked_net)", () => {
    const m = jobMargin(base({ pos: [{ id: "p1", status: "sent", total_value: 100, linked_net: 25 }, { id: "p1", status: "sent", total_value: 100, linked_net: 25 }] }));
    expect(m.spend).toMatchObject({ pence: 2500, count: 1 });
  });

  it("an unlinked job has revenue null ('Not linked'), never £0, and no margin", () => {
    const m = jobMargin(base());
    expect(m.revenue).toMatchObject({ basis: "not_linked", pence: null });
    expect(m.marginPence).toBeNull();
    expect(m.marginPct).toBeNull();
    const html = renderToStaticMarkup(createElement(JobMarginSummary, { data: m }));
    expect(html).toContain(NOT_LINKED_TEXT);
    expect(html).toMatch(/data-basis="not_linked">Not linked <span/);
    expect(html).toContain("None linked (£0.00)");
    expect(html).toContain("Margin unavailable");
  });

  it("falls back to the sales order (ex VAT), then the quote's ordered lines", () => {
    expect(jobMargin(base({ salesOrder: { id: "so", total_value: "250.50" } })).revenue).toMatchObject({ basis: "sales_order", pence: 25050 });
    expect(jobMargin(base({ salesOrder: { id: "so", total_value: 100 }, salesOrderJobCount: 2 })).revenue).toMatchObject({ basis: "unavailable", pence: null });
    expect(jobMargin(base({ quoteLines: [{ quantity: 3, unit_price: "7.25" }, { quantity: 1, unit_price: 100, declined: true }] })).revenue).toMatchObject({ basis: "quoted", pence: 2175 });
  });

  it("a draft or void invoice is not revenue; draft-only falls through to the next basis", () => {
    expect(jobMargin(base({ invoices: [{ id: "i", status: "draft", subtotal: 50 }, { id: "v", status: "void", subtotal: 50 }] })).revenue.basis).toBe("not_linked");
  });

  it("unread inputs are unavailable, never 0", () => {
    const m = jobMargin(base({ invoices: null, credits: null, pos: null, reworkCosts: null, hours: null }));
    expect(m.revenue).toMatchObject({ basis: "unavailable", pence: null });
    expect(m.spend).toBeNull();
    expect(m.reworkPence).toBeNull();
    expect(m.costPence).toBeNull();
    expect(m.marginPence).toBeNull();
    expect(jobMargin(base({ salesOrder: null })).revenue.pence).toBeNull();
    expect(jobMargin(base({ quoteLines: null })).revenue.pence).toBeNull();
    // A PO with no value can't be trusted: spend (and so margin) is unavailable.
    expect(jobMargin(base({ invoices: [{ id: "i", status: "sent", subtotal: 10 }], pos: [{ id: "p", status: "sent", total_value: null }] })).marginPence).toBeNull();
  });

  it("shows a loss in red and the truncation notice", () => {
    const m = jobMargin(base({ invoices: [{ id: "i", status: "sent", subtotal: 10 }], pos: [{ id: "p", status: "received", total_value: 20 }], truncated: true }));
    expect(m.marginPence).toBe(-1000);
    const html = renderToStaticMarkup(createElement(JobMarginSummary, { data: m }));
    expect(html).toContain("text-red-700");
    expect(html).toContain(MARGIN_INCOMPLETE_TEXT);
  });
});

type Row = Record<string, unknown>;
/** A fake read client: records every table touched; list reads are served through `.range()` (1,000 rows a page). */
function fakeClient(tables: Record<string, Row[]>, failOn: string | null = null) {
  const touched: string[] = [];
  const client = {
    from(table: string) {
      touched.push(table);
      const rows = tables[table] ?? [];
      const error = table === failOn ? { message: "boom" } : null;
      const builder = {
        select: () => builder, eq: () => builder, in: () => builder, order: () => builder,
        maybeSingle: async () => ({ data: error ? null : rows[0] ?? null, error }),
        range: async (from: number, to: number) => ({ data: error ? null : rows.slice(from, Math.min(to + 1, from + 1000)), error }),
      };
      return builder;
    },
  };
  return { client, touched };
}

const JOB = { id: "job-1", quote_id: "q-1", converted_from_sales_order_id: null, finished_at: null };

describe("loadJobMargin", () => {
  it("only admin may see it", () => {
    expect(canSeeJobMargin("admin")).toBe(true);
    for (const role of ["office", "workshop", "viewer", "", null, undefined]) expect(canSeeJobMargin(role)).toBe(false);
  });

  it.each(["office", "workshop", "viewer", null])("makes zero queries for %s", async (role) => {
    const { client, touched } = fakeClient({ jobs: [JOB] });
    await expect(loadJobMargin(client, { jobId: "job-1", role }, NOW)).resolves.toBeNull();
    expect(touched).toEqual([]);
  });

  it("reads the job's figures for admin", async () => {
    const { client } = fakeClient({
      jobs: [JOB],
      invoices: [{ id: "i1", status: "sent", subtotal: "500.00" }],
      credit_notes: [],
      purchase_orders: [{ id: "p1", status: "received", total_value: "120.00" }, { id: "p2", status: "cancelled", total_value: "80.00" }],
      quote_line_items: [{ id: "l1", quantity: 1, unit_price: 400 }],
      job_rework_entries: [{ id: "e1" }],
      job_rework_entry_values: [{ entry_id: "e1", material_cost: "30.00" }],
      machine_runs: [{ id: "r1", machine_id: "m1", started_at: "2026-12-04T08:00:00Z", ended_at: "2026-12-04T10:00:00Z" }],
      operator_sessions: [{ id: "s1", started_at: "2026-12-04T08:00:00Z", ended_at: "2026-12-04T09:30:00Z", voided_at: null }, { id: "s2", started_at: "2026-12-04T08:00:00Z", ended_at: "2026-12-04T12:00:00Z", voided_at: "2026-12-04T12:00:00Z" }],
    });
    const m = await loadJobMargin(client, { jobId: "job-1", role: "admin", hiddenSections: [], plannedVsActual: true }, NOW);
    expect(m?.revenue).toMatchObject({ basis: "invoiced", pence: 50000 });
    expect(m?.spend).toMatchObject({ pence: 12000, count: 1 });
    expect(m?.reworkPence).toBe(3000);
    expect(m?.marginPence).toBe(35000);
    expect(m?.hours).toEqual({ machine: 2, bench: 0, labour: 1.5 });
    expect(m?.truncated).toBe(false);
  });

  it("never queries a hidden section's tables, and those inputs read as unavailable", async () => {
    const { client, touched } = fakeClient({ jobs: [{ ...JOB, converted_from_sales_order_id: "so-1" }] });
    const m = await loadJobMargin(client, { jobId: "job-1", role: "admin", hiddenSections: ["invoices", "purchase-orders", "sales-orders", "quotes"] }, NOW);
    for (const table of ["invoices", "credit_notes", "purchase_orders", "sales_orders", "quote_line_items"]) expect(touched).not.toContain(table);
    expect(m?.revenue.pence).toBeNull();
    expect(m?.spend).toBeNull();
    expect(m?.marginPence).toBeNull();
  });

  it("planned vs actual OFF (the default): no planned-vs-actual read at all, hours are unavailable, the rest still loads", async () => {
    const { client, touched } = fakeClient({
      jobs: [JOB],
      machine_runs: [{ id: "r1", machine_id: "m1", started_at: "2026-12-04T08:00:00Z", ended_at: "2026-12-04T10:00:00Z" }],
      operator_sessions: [{ id: "s1", started_at: "2026-12-04T08:00:00Z", ended_at: "2026-12-04T09:30:00Z", voided_at: null }],
    });
    for (const args of [{ jobId: "job-1", role: "admin" }, { jobId: "job-1", role: "admin", plannedVsActual: false }]) {
      const m = await loadJobMargin(client, args, NOW);
      expect(m?.hours).toBeNull();
    }
    for (const table of ["machine_runs", "operator_sessions", "job_machines", "machine_bookings", "machines"]) expect(touched).not.toContain(table);
  });

  it("throws on a failed read (fail closed: the card shows Retry, never £0)", async () => {
    for (const table of ["jobs", "invoices", "purchase_orders", "job_rework_entries", "machine_runs"]) {
      const { client } = fakeClient({ jobs: [JOB] }, table);
      await expect(loadJobMargin(client, { jobId: "job-1", role: "admin", plannedVsActual: true }, NOW)).rejects.toBeTruthy();
    }
  });

  it("flags a list that reaches the safety cap", async () => {
    const many = Array.from({ length: MAX_LIST_ROWS + 5 }, (_, i) => ({ id: `e${i}` }));
    const { client } = fakeClient({ jobs: [JOB], job_rework_entries: many });
    const m = await loadJobMargin(client, { jobId: "job-1", role: "admin" }, NOW);
    expect(m?.truncated).toBe(true);
  });
});

describe("JobMarginCard", () => {
  it("renders nothing without Supabase (and so reads nothing)", () => {
    expect(renderToStaticMarkup(createElement(JobMarginCard, { jobId: "job-1" }))).toBe("");
  });
});
