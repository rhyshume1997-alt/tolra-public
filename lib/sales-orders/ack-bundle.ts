/**
 * BOUNDARY (module 3, Sales Orders): what can be done with the ticked orders' acknowledgements together. Pure rules.
 * Inputs: the ticked orders as the list holds them, and an order's row as the database has it now. Outputs: the orders one e-mail can hold (or why
 * not), how many customers they are for, the first wording of an e-mail with several, and whether an order is still as the list shows it.
 * Must not change: an order is acknowledged only under our own number, never under the customer's PO; two orders share an e-mail only when they are for
 * the same customer by the server's own rule (partyKeyOf); no price is stated (the PDFs carry the stored figures); nothing here sends or saves.
 */
import { fmtDate } from "@/lib/dates";
import { MAX_INVOICES_PER_EMAIL } from "@/lib/email/attachment-check";
import { partyKeyOf } from "@/lib/email/more-documents";
import { SALES_ORDER_NEEDS_NUMBER, salesOrderAckEmail } from "@/lib/email/sales-order-ack-email";
import { listWords } from "@/lib/invoices/invoice-bundle";

/** The parts of the page's order row used here. */
export type AckOrder = { id?: string; ref: string; customer: string; customerId?: string; customerPo?: string; soNumber?: string; date: string; delivery: string; value: number };
export type AckPick<T> = { ok: true; orders: T[]; leftOut: string | null } | { ok: false; reason: string };

const NONE_TICKED = "Tick at least one sales order first";

/** Why this order can't be acknowledged, or null: the rule of the page's own "Send acknowledgement". */
export const orderLeftOut = (order: Pick<AckOrder, "soNumber">): string | null => (order.soNumber?.trim() ? null : SALES_ORDER_NEEDS_NUMBER);

/** How many customers the ticked orders would go to. One without a number goes to nobody, so it doesn't count. */
export function customersToEmail(ticked: readonly AckOrder[]): number {
  return new Set(ticked.filter((order) => !orderLeftOut(order)).map((order) => partyKeyOf(order.customer, order.customerId))).size;
}

/** The ticked orders one e-mail can hold, oldest first. Two customers are refused: they go through the review of every e-mail. */
export function pickForEmail<T extends AckOrder>(ticked: readonly T[]): AckPick<T> {
  if (!ticked.length) return { ok: false, reason: NONE_TICKED };
  const going = ticked.filter((order) => !orderLeftOut(order));
  const without = ticked.filter((order) => orderLeftOut(order)).map((order) => order.ref);
  if (!going.length) return { ok: false, reason: `None of the ticked sales orders can be emailed: they have no number of ours yet. ${SALES_ORDER_NEEDS_NUMBER}` };
  const customers = customersToEmail(going);
  if (customers > 1) return { ok: false, reason: `Those sales orders are for ${customers} different customers, and one email goes to one customer.` };
  const over = going.length - MAX_INVOICES_PER_EMAIL;
  if (over > 0) return { ok: false, reason: `One email can hold ${MAX_INVOICES_PER_EMAIL} sales orders and you ticked ${going.length}. Untick ${over}, then send ${over === 1 ? "it" : "them"} in a second email.` };
  return {
    ok: true,
    orders: [...going].sort((a, b) => a.date.localeCompare(b.date) || a.soNumber!.localeCompare(b.soNumber!, "en-GB", { numeric: true })),
    leftOut: without.length ? `Left out, with no number of ours yet: ${listWords(without)}.` : null,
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

/** Is the saved row still what the list shows, in everything the e-mail or the PDF prints from it? A column the database doesn't have isn't held against it. */
export function sameAsListed(order: AckOrder, row: Record<string, unknown>): boolean {
  const word = (value: unknown) => String(value ?? "").trim();
  const day = (value: unknown) => word(value).slice(0, 10);
  const pence = (value: unknown) => Math.round(Number(value ?? 0) * 100);
  return word(row.so_number) === word(order.soNumber) && word(row.customer_po) === word(order.customerPo) && word(row.customer) === word(order.customer)
    && word(row.customer_id) === word(order.customerId) && pence(row.total_value) === pence(order.value)
    && (!row.order_date || day(row.order_date) === order.date) && (!row.delivery_date || day(row.delivery_date) === order.delivery);
}
