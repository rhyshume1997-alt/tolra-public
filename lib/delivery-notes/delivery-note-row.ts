/**
 * BOUNDARY (module 4, Delivery notes): one delivery note as the list, its PDF and its e-mail use it. Pure.
 * Inputs: a row of public.delivery_notes. Outputs: the page's own row, and the values of the "Delivery note" e-mail template.
 * Must not change: the list and the e-mail read a row through this one function, so they can't disagree; nothing is read or saved here.
 */
import { fmtDate } from "@/lib/dates";
import type { TemplateVars } from "@/lib/email/templates/defaults";

export type DeliveryNoteRow = {
  /** Database UUID. Demo rows use their reference. */
  id: string;
  ref: string;
  customer: string;
  /** The linked customer record, when the note has one: the server looks the address up by it. */
  customerId?: string;
  email: string;
  job: string;
  /** ISO delivery date (YYYY-MM-DD) or timestamp. */
  date: string;
  status: string;
  signed_by_name: string;
  /** ISO timestamp. */
  signed_at: string;
  signature_notes: string;
  /** ISO timestamp. */
  emailed_at: string;
  invoiceRef?: string;
  /** The invoice the note is on (migration 034; a draft made automatically when it went out, 059). */
  invoiceId?: string;
  createdAt?: string;
  updatedAt?: string;
  taxDate?: string;
  shipDate?: string;
  shipVia?: string;
  items?: Array<{ description: string; quantity: number }>;
  /** The sales order the note was made from (034), whose customer PO the PDF prints (123). */
  salesOrderId?: string;
  /** True for sample rows that exist only in demo mode. */
  demo?: boolean;
};

/** The first of these that isn't empty, as text. */
const text = (...values: unknown[]) => String(values.find(Boolean) ?? "");

export function toDeliveryNoteRow(row: Record<string, unknown>): DeliveryNoteRow {
  return {
    id: String(row.id),
    ref: text(row.dn_number, row.dn_ref) || `DN-${String(row.id).slice(0, 8)}`,
    customer: text(row.customer, row.customer_name),
    customerId: text(row.customer_id) || undefined,
    email: text(row.customer_email),
    job: text(row.job_ref),
    date: text(row.delivery_date, row.ship_date, row.created_at),
    status: text(row.status) || "pending",
    signed_by_name: text(row.signed_by_name),
    signed_at: text(row.signed_at),
    signature_notes: text(row.signature_notes),
    emailed_at: text(row.emailed_at),
    invoiceRef: text(row.invoice_ref),
    invoiceId: text(row.invoice_id) || undefined,
    createdAt: text(row.created_at) || undefined,
    updatedAt: text(row.updated_at) || undefined,
    taxDate: text(row.tax_date),
    shipDate: text(row.ship_date, row.delivery_date),
    shipVia: text(row.ship_via),
    salesOrderId: text(row.sales_order_id) || undefined,
  };
}

/** The delivery note e-mail's values (Settings > Email templates; lib/email/templates). */
export function deliveryNoteEmailVars(note: Pick<DeliveryNoteRow, "ref" | "customer" | "job" | "date" | "status">, companyName: string): TemplateVars {
  return { document_number: note.ref, company_name: companyName, customer_name: note.customer, job: note.job || "No linked job", delivery_date: fmtDate(note.date), status: note.status };
}
