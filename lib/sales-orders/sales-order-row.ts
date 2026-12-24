/**
 * BOUNDARY (module 3, Sales Orders): one sales order as the list, its PDF and its acknowledgement use it. Pure.
 * Inputs: a row of public.sales_orders, and the number (and state) of the job it was converted to (read by the page). Output: the page's own row.
 * Must not change: the list and the "has it changed since?" check (lib/sales-orders/ack-bundle sameAsListed) read a row through this one function, so
 * a value the database no longer holds can't pass for an unchanged one; nothing is read or saved here.
 */
import { toDateInput } from "@/lib/dates";
import type { OrderJobState } from "@/lib/jobs/cancel-order";
import { type VatChoice, toVatChoice } from "@/lib/vat";

export type SalesOrder = {
  /** Database UUID. Missing on demo rows. */
  id?: string;
  /** The customer's own purchase order number. */
  ref: string;
  customer: string;
  /** ISO order date (YYYY-MM-DD). */
  date: string;
  /** ISO delivery date (YYYY-MM-DD) or "". */
  delivery: string;
  /** Order value, ex VAT. */
  value: number;
  /** "Add VAT" on this order and the order's VAT rate (orders created before the VAT options: off). */
  vatEnabled: boolean;
  vat: VatChoice;
  status: string;
  /** Job number (J-####) of the job this order was converted to. */
  convertedJob: string;
  /** That job, when the page read it: cancelled, still open, or complete. */
  jobState?: OrderJobState;
  /** Linked quote (UUID in Supabase) and its QUO-#### number, used to give the job the quote's number. */
  quoteId?: string;
  quoteRef?: string;
  /** The customer's PO. Empty on an order made from an accepted quote before the PO arrived (its ref is a provisional SO-####). */
  customerPo?: string;
  /** Our own sales order number (so_number), whatever `ref` shows; and the linked customer record, when there is one. */
  soNumber?: string;
  customerId?: string;
  /** Staff notes, "" when there are none; missing on demo rows. Never printed, e-mailed or exported. */
  notes?: string;
};

/** The first of these that isn't empty, as text. */
const text = (...values: unknown[]) => String(values.find(Boolean) ?? "");

export function toSalesOrder(row: Record<string, unknown>, jobNumber?: string, jobState?: OrderJobState): SalesOrder {
  return {
    id: String(row.id),
    ref: text(row.customer_po, row.so_number, row.order_ref) || `SO-${String(row.id).slice(0, 8)}`,
    customer: text(row.customer, row.customer_name),
    date: row.order_date ? String(row.order_date).slice(0, 10) : row.created_at ? toDateInput(String(row.created_at)) : "",
    delivery: text(row.delivery_date, row.expected_delivery).slice(0, 10),
    value: Number(row.total_value || 0),
    vatEnabled: row.vat_enabled === true,
    vat: toVatChoice(row.vat_pct as number | null | undefined, row.vat_exempt as boolean | null | undefined),
    status: text(row.status) || "open",
    convertedJob: row.converted_to_job_id ? jobNumber || "Linked" : "",
    quoteId: text(row.quote_id) || undefined,
    quoteRef: text(row.quote_ref) || undefined,
    customerPo: text(row.customer_po),
    soNumber: text(row.so_number) || undefined,
    customerId: text(row.customer_id) || undefined,
    notes: text(row.notes),
    ...(jobState ? { jobState } : {}),
  };
}
