/**
 * BOUNDARY (module 4, Purchase orders): one purchase order as the list, its PDF and its e-mail use it. Pure.
 * Inputs: a row of public.purchase_orders. Outputs: the page's own row (without its quote or job link, which the page adds), and the values of the
 * "Purchase order" e-mail template.
 * Must not change: the list and the e-mail read a row through this one function, so they can't disagree; what an order was bought for is internal
 * and is never in the e-mail's values; nothing is read or saved here.
 */
import { fmtDate } from "@/lib/dates";
import type { TemplateVars } from "@/lib/email/templates/defaults";
import { gbp } from "@/lib/money";
import type { StoredPoItem } from "@/lib/purchase-order-lines";
import type { LinkTarget } from "@/lib/purchase-order-link";

export type PurchaseOrderRow = {
  /** Database UUID (a string). Demo rows use a "demo-" id. */
  id: string;
  ref: string;
  supplier: string;
  /** ISO order date (YYYY-MM-DD). */
  date: string;
  /** ISO expected delivery date (YYYY-MM-DD) or "". */
  delivery: string;
  /** Order value, ex VAT. */
  value: number;
  /** "Add VAT" on this PO (POs created before the VAT options: off). */
  vatEnabled?: boolean;
  status: string;
  /** ISO timestamp someone confirmed the order was sent to the supplier (separate from issuing). */
  sentAt?: string;
  /** ISO timestamp the goods were received. */
  receivedAt?: string;
  /** Saved line items: { description, qty, unit_price } as written by the New PO form. */
  items?: StoredPoItem[];
  notes?: string;
  /** Migration 124: the customer quote or job this order was bought for (internal: never on the supplier's PDF), and the part of the
   *  ex-VAT value that is for it (null: all of it). */
  link?: LinkTarget | null;
  linkedNet?: number | null;
  demo?: boolean;
};

export const PO_COLUMNS = "id, po_ref, po_number, supplier, order_date, expected_delivery, total_value, vat_enabled, status, items, notes, received_at, sent_at";

const text = (...values: unknown[]) => String(values.find(Boolean) ?? "");

export function toPurchaseOrderRow(row: Record<string, unknown>): PurchaseOrderRow {
  return {
    id: String(row.id),
    ref: text(row.po_ref, row.po_number) || `PO-${String(row.id).slice(0, 8)}`,
    supplier: text(row.supplier),
    date: text(row.order_date).slice(0, 10),
    delivery: text(row.expected_delivery).slice(0, 10),
    value: Number(row.total_value || 0),
    vatEnabled: row.vat_enabled === true,
    status: text(row.status) || "sent",
    receivedAt: text(row.received_at) || undefined,
    sentAt: text(row.sent_at) || undefined,
    items: Array.isArray(row.items) ? (row.items as StoredPoItem[]) : undefined,
    notes: text(row.notes),
  };
}

/** The purchase order e-mail's values (Settings > Email templates). customer_name is the supplier: there is no separate supplier placeholder. */
export function purchaseOrderEmailVars(po: Pick<PurchaseOrderRow, "ref" | "supplier" | "value" | "delivery">, companyName: string): TemplateVars {
  return { document_number: po.ref, company_name: companyName, customer_name: po.supplier, total: gbp(po.value, 2), due_date: po.delivery ? fmtDate(po.delivery) : "" };
}
