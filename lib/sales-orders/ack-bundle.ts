/**
 * BOUNDARY (module 3, Sales Orders): what can be done with the ticked orders' acknowledgements together. Pure rules.
 * Inputs: the ticked orders as the list holds them, the company's customer records, and an order's row as the database has it now. Outputs: the orders one e-mail can hold (or why
 * not), how many customers they are for, the first wording of an e-mail with several, and whether an order is still as the list shows it.
 * Must not change: a cancelled or closed order is never acknowledged; an order is acknowledged only under our own number, never under the customer's PO; two orders share an e-mail only when they are for
 * the same customer by the server's own rule (partyKeyOf); one made out to another customer than the record it is linked to never goes with others
 * (madeOutToAnother); an order whose printed values differ from the list's in any way is not "the same"; no price is stated (the PDFs carry the stored figures); nothing here sends or saves.
 */
import { fmtDate } from "@/lib/dates";
import { MAX_INVOICES_PER_EMAIL } from "@/lib/email/attachment-check";
import { madeOutToAnother, partyKeyOf } from "@/lib/email/more-documents";
import { SALES_ORDER_NEEDS_NUMBER, salesOrderAckEmail } from "@/lib/email/sales-order-ack-email";
import { listWords } from "@/lib/invoices/invoice-bundle";
import { isClosedOrder } from "@/lib/sales-order-convert";
import { type SalesOrder, toSalesOrder } from "@/lib/sales-orders/sales-order-row";

/** The parts of the page's order row used here. Never the notes: those are for staff. */
export type AckOrder = Omit<SalesOrder, "status" | "convertedJob" | "notes"> & { status?: string };
type Customers = ReadonlyArray<{ id?: string; name: string }>;
export type AckPick<T> = { ok: true; orders: T[]; leftOut: string | null } | { ok: false; reason: string };

export const ORDER_CLOSED_NO_ACK = "It is cancelled or closed, so there is nothing to acknowledge.";
const NONE_TICKED = "Tick at least one sales order first";

/** Why this order can't be acknowledged with others, or null: it needs our own number, must not be cancelled or closed, and its linked customer must be the one it is made out to. */
export function orderLeftOut(order: Pick<AckOrder, "soNumber" | "customer" | "customerId" | "status">, customers: Customers): string | null {
  if (!order.soNumber?.trim()) return SALES_ORDER_NEEDS_NUMBER;
  return isClosedOrder(order) ? ORDER_CLOSED_NO_ACK : madeOutToAnother(order.customer, order.customerId, customers);
}

/** How many customers the ticked orders would go to. One that is left out goes to nobody, so it doesn't count. */
export function customersToEmail(ticked: readonly AckOrder[], customers: Customers): number {
  return new Set(ticked.filter((order) => !orderLeftOut(order, customers)).map((order) => partyKeyOf(order.customer, order.customerId))).size;
}

/** The ticked orders one e-mail can hold, oldest first. Two customers are refused: they go through the review of every e-mail. */
export function pickForEmail<T extends AckOrder>(ticked: readonly T[], customers: Customers): AckPick<T> {
  if (!ticked.length) return { ok: false, reason: NONE_TICKED };
  const going = ticked.filter((order) => !orderLeftOut(order, customers));
  const without = ticked.filter((order) => !order.soNumber?.trim()).map((order) => order.ref);
  const others = ticked.flatMap((order) => (order.soNumber?.trim() && orderLeftOut(order, customers) ? [`${order.soNumber}: ${orderLeftOut(order, customers)}`] : []));
  const leftOut = [without.length ? `Left out, with no number of ours yet: ${listWords(without)}.` : "", others.length ? `Left out. ${others.join(" ")}` : ""].filter(Boolean).join(" ") || null;
  if (!going.length) return { ok: false, reason: others.length ? `None of the ticked sales orders can be emailed together. ${leftOut}` : `None of the ticked sales orders can be emailed: they have no number of ours yet. ${SALES_ORDER_NEEDS_NUMBER}` };
  const count = customersToEmail(going, customers);
  if (count > 1) return { ok: false, reason: `Those sales orders are for ${count} different customers, and one email goes to one customer.` };
  const over = going.length - MAX_INVOICES_PER_EMAIL;
  if (over > 0) return { ok: false, reason: `One email can hold ${MAX_INVOICES_PER_EMAIL} sales orders and you ticked ${going.length}. Untick ${over}, then send ${over === 1 ? "it" : "them"} in a second email.` };
  return {
    ok: true,
    orders: [...going].sort((a, b) => a.date.localeCompare(b.date) || a.soNumber!.localeCompare(b.soNumber!, "en-GB", { numeric: true })),
    leftOut,
  };
}

/** The first wording: one order as "Send acknowledgement" words it, several as a list. */
export function acknowledgementText(orders: ReadonlyArray<Pick<AckOrder, "customer" | "customerPo" | "soNumber" | "delivery">>, companyName: string): { subject: string; body: string } {
  const [first] = orders;
  if (orders.length === 1) return salesOrderAckEmail({ ref: first.soNumber ?? "", customer: first.customer, customerPo: first.customerPo, delivery: fmtDate(first.delivery), companyName });
  const named = `Order acknowledgements ${listWords(orders.map((order) => order.soNumber ?? ""))} from ${companyName}`;
  return {
    subject: named.length <= 120 ? named : `${orders.length} order acknowledgements from ${companyName}`.slice(0, 200),
    body: [
      `Hello ${first?.customer ?? ""},`,
      "",
      "Thank you for your orders. We confirm them as our sales orders:",
      ...orders.map((order) => `${order.soNumber}${order.customerPo?.trim() ? ` (your order ${order.customerPo.trim()})` : ""}${order.delivery ? `, for delivery by ${fmtDate(order.delivery)}` : ""}`),
      "",
      "The order acknowledgements are attached: please check them and let us know straight away if anything is wrong.",
      "",
      "Kind regards,",
      companyName,
    ].join("\n"),
  };
}

/** Everything the e-mail or the PDF takes from the order. Its status and job aren't printed (ordersUnchanged refuses a closed one). */
const PRINTED = ["ref", "soNumber", "customerPo", "customer", "customerId", "date", "delivery", "value", "vatEnabled", "vat", "quoteId", "quoteRef"] as const satisfies ReadonlyArray<keyof AckOrder>;

/** Is the saved row still what the list shows, in everything the e-mail or the PDF prints? Read exactly as the list reads it, so a cleared date is a change. */
export function sameAsListed(order: AckOrder, row: Record<string, unknown>): boolean {
  const now = toSalesOrder(row);
  const said = (value: unknown) => String(value ?? "").trim();
  return PRINTED.every((field) => said(now[field]) === said(order[field]));
}
