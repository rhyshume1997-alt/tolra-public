/**
 * BOUNDARY (Module 2 — Jobs): the admin-only "Live job margin" figures for ONE job. Pure: no React, no I/O, no writes.
 * Inputs: rows already read by lib/jobs/load-job-margin.ts (issued invoices and their credit notes, the job's converted-from sales
 * order, the job's quote lines, the linked supplier purchase orders, rework material costs, actual hours) — each `null` when it was
 * not read (hidden section / failed read), which is never treated as an empty list.
 * Output: JobMargin — revenue (with its basis), direct PO spend (open vs received), rework material, gross margin, actual hours.
 * Money is integer pence throughout (lib/money). The buy and invoiced-sell rules are lib/purchase-order-link.ts's, called, never copied.
 * Must not change: a missing commercial value is `null` ("Not linked"), never £0; no hourly labour or machine rate is ever invented
 * (hours are shown as hours only); any unreadable input makes margin `null`, never a guessed figure.
 */
import { type LinkedPo, type SellCredit, type SellInvoice, type SellLine, boughtIn, invoicedSellPence, linkedPoPence, quoteSellPence } from "@/lib/purchase-order-link";
import { toPence } from "@/lib/money";

export type RevenueBasis = "invoiced" | "sales_order" | "quoted" | "not_linked" | "unavailable";

export type MarginPo = LinkedPo & {
  po_ref?: string | null; po_number?: string | null; supplier?: string | null; expected_delivery?: string | null;
};

export type MarginSalesOrder = { id: string; so_number?: string | null; total_value?: number | string | null };

export type JobMarginInputs = {
  /** The job was cancelled: without an issued invoice nothing was sold, so the order or quote value is not counted. */
  cancelled?: boolean;
  /** Issued + draft invoices of the job (job_id); null = not read. */
  invoices: SellInvoice[] | null;
  /** Credit notes against those invoices; null = not read. */
  credits: SellCredit[] | null;
  /** The sales order the job was converted from: undefined = the job has none; null = it has one but it could not be read. */
  salesOrder?: MarginSalesOrder | null;
  /** How many jobs were converted from that same sales order (its value can't be put on one job when it is shared). */
  salesOrderJobCount?: number;
  /** The job's quote lines: undefined = the job has no quote; null = it has one but the lines could not be read. */
  quoteLines?: SellLine[] | null;
  /** Linked supplier purchase orders (job_id, or the job's quote_id), each once; null = not read. */
  pos: MarginPo[] | null;
  /** Rework material costs booked against the job (job_rework_entry_values.material_cost); null = not read. */
  reworkCosts: (number | string | null)[] | null;
  /** Actual hours from machine runs and non-voided operator sessions; null = not read. */
  hours: { machine: number; bench: number; labour: number } | null;
  /** Any list read hit fetchAll's safety cap. */
  truncated: boolean;
};

export type OpenPo = { id: string; ref: string; supplier: string; status: string; expectedDelivery: string | null; pence: number | null };

export type JobMargin = {
  revenue: { basis: RevenueBasis; pence: number | null; label: string; reason: string | null };
  spend: { pence: number | null; count: number; openCount: number; receivedCount: number; open: OpenPo[] } | null;
  reworkPence: number | null;
  costPence: number | null;
  marginPence: number | null;
  /** Margin as a % of revenue, one decimal place; null when there is no margin or revenue is 0. */
  marginPct: number | null;
  hours: { machine: number; bench: number; labour: number } | null;
  truncated: boolean;
};

export const NOT_LINKED_TEXT = "Not linked";
export const REVENUE_LABELS: Record<RevenueBasis, string> = {
  invoiced: "Invoiced (issued, less credit notes)",
  sales_order: "Sales order value",
  quoted: "Quoted (ordered lines)",
  not_linked: NOT_LINKED_TEXT,
  unavailable: "Unavailable",
};

/** Purchase order statuses still waiting on delivery (lib/purchase-orders check constraint: draft, sent, confirmed, partial_received). */
const OPEN_PO = new Set(["draft", "sent", "confirmed", "partial_received"]);
const status = (value: unknown) => String(value ?? "").trim().toLowerCase();

function moneyPence(value: unknown): number | null {
  if (value === null || value === undefined || (typeof value === "string" && value.trim() === "")) return null;
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || n < 0) return null;
  const pence = toPence(n);
  return Number.isSafeInteger(pence) ? pence : null;
}

function revenueOf(input: JobMarginInputs): JobMargin["revenue"] {
  const make = (basis: RevenueBasis, pence: number | null, reason: string | null = null) => ({ basis, pence, label: REVENUE_LABELS[basis], reason });
  // 1. Issued invoices win. Unread invoices are never skipped over to a quoted figure (lib/purchase-order-link's rule).
  if (input.invoices === null || input.credits === null) return make("unavailable", null, "Invoices are not available to you or could not be read");
  const invoiced = invoicedSellPence(input.invoices, input.credits);
  if (invoiced.issued) return invoiced.pence === null ? make("unavailable", null, "An issued invoice or credit note has no net value") : make("invoiced", invoiced.pence);
  if (input.cancelled) return make("unavailable", null, "Cancelled, so the order value is not counted.");
  // 2. The sales order the job was converted from (its total_value is ex VAT).
  if (input.salesOrder === null) return make("unavailable", null, "The linked sales order is not available to you or could not be read");
  if (input.salesOrder) {
    if ((input.salesOrderJobCount ?? 1) > 1) return make("unavailable", null, `The sales order is shared by ${input.salesOrderJobCount} jobs, so its value can't be put on this one`);
    const pence = moneyPence(input.salesOrder.total_value);
    return pence === null ? make("unavailable", null, "The linked sales order has no value") : make("sales_order", pence);
  }
  // 3. The job's quote, its ordered lines only.
  if (input.quoteLines === null) return make("unavailable", null, "The linked quote is not available to you or could not be read");
  if (input.quoteLines) {
    const pence = quoteSellPence(input.quoteLines);
    return pence === null ? make("unavailable", null, "The linked quote has no priced ordered lines") : make("quoted", pence);
  }
  return make("not_linked", null, "No issued invoice, sales order or quote is linked to this job");
}

function spendOf(pos: MarginPo[] | null): JobMargin["spend"] {
  if (pos === null) return null;
  const unique = [...new Map(pos.map((po) => [po.id, po])).values()];
  const total = boughtIn(unique);
  const live = unique.filter((po) => status(po.status) !== "cancelled");
  const open = live
    .filter((po) => OPEN_PO.has(status(po.status)))
    .map((po): OpenPo => ({
      id: po.id, ref: String(po.po_ref || po.po_number || "").trim() || "PO", supplier: String(po.supplier ?? "").trim(),
      status: status(po.status), expectedDelivery: po.expected_delivery ? String(po.expected_delivery).slice(0, 10) : null, pence: linkedPoPence(po),
    }))
    .sort((a, b) => (a.expectedDelivery ?? "9999").localeCompare(b.expectedDelivery ?? "9999") || a.ref.localeCompare(b.ref));
  return {
    pence: total ? total.pence : null,
    count: live.length,
    openCount: open.length,
    receivedCount: live.filter((po) => status(po.status) === "received").length,
    open,
  };
}

function reworkOf(costs: (number | string | null)[] | null): number | null {
  if (costs === null) return null;
  let pence = 0;
  for (const cost of costs) {
    const p = moneyPence(cost);
    if (p === null || !Number.isSafeInteger(pence + p)) return null;
    pence += p;
  }
  return pence;
}

/** The whole card's figures. Pure. */
export function jobMargin(input: JobMarginInputs): JobMargin {
  const revenue = revenueOf(input);
  const spend = spendOf(input.pos);
  const reworkPence = reworkOf(input.reworkCosts);
  const costPence = spend?.pence != null && reworkPence !== null && Number.isSafeInteger(spend.pence + reworkPence) ? spend.pence + reworkPence : null;
  const marginPence = revenue.pence !== null && costPence !== null ? revenue.pence - costPence : null;
  const marginPct = marginPence !== null && revenue.pence ? Math.round((marginPence / revenue.pence) * 1000) / 10 : null;
  return { revenue, spend, reworkPence, costPence, marginPence, marginPct, hours: input.hours, truncated: input.truncated };
}
