"use client";

/**
 * BOUNDARY (module 3, Sales Orders): what the review box for several customers' acknowledgements (components/email/bulk-send-queue-dialog) needs, and
 * the check that an order hasn't changed since. Inputs: the ticked orders, the customer records and the page's own PDF builder. Outputs: the request that opens the box, one
 * e-mail for each customer, and `ordersUnchanged` for the send box with several orders.
 * Must not change: NOTHING IS SENT here, only a box's own Send button sends; an order that is cancelled or closed now, or isn't as the list shows it, stops before any PDF is made; one
 * linked to another customer than it is made out to is left out by name; just
 * before an e-mail goes, each of its orders is read again; the PDF is named after our number, never the customer's PO; an address is saved on a
 * customer only from the person's press. A sales order has no "sent" date in the database, so there is nothing to record on it: the server keeps the
 * send in the e-mail history and the audit log.
 */
import type { ReactElement } from "react";

import type { BulkSendRequest } from "@/components/email/bulk-send-queue-dialog";
import { type CustomerRecord, saveCustomer } from "@/lib/customers";
import { pdfBlob } from "@/lib/download-pdf";
import { queueSizeProblem } from "@/lib/email/bulk-send-queue";
import { unchangedSince } from "@/lib/email/document-send";
import { type AckOrder, ORDER_CLOSED_NO_ACK, acknowledgementText, orderLeftOut, sameAsListed } from "@/lib/sales-orders/ack-bundle";
import { isClosedOrder } from "@/lib/sales-order-convert";
import { supabase } from "@/lib/supabase";
import { ValidationError } from "@/lib/validation/schemas";

export const ackPdfName = (order: Pick<AckOrder, "soNumber">) => `sales-order-${order.soNumber}.pdf`;

/**
 * Reads the orders once, as a box opens. Throws, naming it, when one isn't what the list shows; answers with a check for each that is asked again just
 * before its e-mail goes.
 */
export async function ordersUnchanged(orders: readonly AckOrder[]): Promise<Map<string, () => Promise<boolean>>> {
  if (!supabase) throw new Error("Supabase is not configured.");
  const saved = orders.filter((order): order is AckOrder & { id: string } => Boolean(order.id));
  if (!saved.length) return new Map();
  const { data, error } = await supabase.from("sales_orders").select("*").in("id", saved.map((order) => order.id));
  if (error) throw new ValidationError("The sales orders couldn't be checked. Try again.");
  const rows = new Map(((data ?? []) as Array<Record<string, unknown>>).map((row) => [String(row.id), row]));
  return new Map(saved.map((order) => {
    const row = rows.get(order.id);
    if (row && isClosedOrder(row)) throw new ValidationError(`${order.soNumber ?? order.ref}: ${ORDER_CLOSED_NO_ACK} Nothing was sent.`);
    if (!row || !sameAsListed(order, row)) throw new ValidationError(`${order.soNumber ?? order.ref} has changed since this list was loaded. Nothing was sent. Refresh the page and start again.`);
    return [order.id, unchangedSince("sales_orders", order.id, row.updated_at ? String(row.updated_at) : undefined) ?? (async () => false)];
  }));
}

/** The request for the box. The PDFs are made once the box is open. */
export async function salesOrderQueueRequest<T extends AckOrder>({ ticked, customers, companyName, buildPdf }: {
  ticked: readonly T[];
  /** Every customer record of the company, as fetchCustomers reads them. */
  customers: CustomerRecord[];
  companyName: string;
  buildPdf: (order: T) => Promise<ReactElement>;
}): Promise<BulkSendRequest<T>> {
  const going = ticked.filter((order) => !orderLeftOut(order, customers));
  const tooMany = queueSizeProblem(going.length, "sales orders");
  if (tooMany) throw new ValidationError(tooMany);
  const unchanged = await ordersUnchanged(going);
  return {
    kind: "sales_order",
    party: "customer",
    documents: ticked.map((order) => ({
      id: order.id, reference: order.soNumber || order.ref, partyName: order.customer, partyId: order.customerId ?? null, date: order.date, amount: order.value, record: order,
      leftOut: orderLeftOut(order, customers),
      unchanged: async () => (await unchanged.get(order.id ?? "")?.()) ?? false,
      pdf: { filename: ackPdfName(order), build: async () => pdfBlob(await buildPdf(order)) },
    })),
    loadParties: async () => customers,
    compose: (orders) => acknowledgementText(orders, companyName),
    saveEmail: (party, email) => saveCustomer({ ...(party as CustomerRecord), email }),
    recordSent: async (ids) => ({ confirmed: ids }),
  };
}
