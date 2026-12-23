/**
 * BOUNDARY (module 4, Purchase orders): the rules and the first wording of an e-mail with several purchase orders. Pure.
 * Inputs: the orders as the database holds them now. Outputs: why an order can't be e-mailed, whether it is marked as sent once it went, and the
 * subject and message, which the person can read before Send.
 * Must not change: a draft or cancelled order is never sent (the same rule as "Email to supplier" and the server); an order already marked as sent
 * keeps its date and a received one is never marked; no customer, quote, job or price is in the message (prices are on each PDF); nothing here
 * sends or records anything.
 */
import { fmtDate } from "@/lib/dates";
import { listWords } from "@/lib/invoices/invoice-bundle";
import { canEmailPurchaseOrder, canRecordPurchaseOrderSent, isCancelledPurchaseOrder } from "@/lib/purchase-order-update";
import type { PurchaseOrderRow } from "@/lib/purchase-orders/purchase-order-row";

/** Why this order can't be e-mailed, or null. */
export function purchaseOrderLeftOut(status: string): string | null {
  if (canEmailPurchaseOrder(status)) return null;
  return isCancelledPurchaseOrder(status) ? "It was cancelled, and a cancelled order is never sent." : "It is still a draft. Issue it first.";
}

/** Once it was e-mailed: is its sent date still to be recorded? */
export const recordsAsSent = (po: Pick<PurchaseOrderRow, "status" | "sentAt">): boolean => !po.sentAt && canRecordPurchaseOrderSent(po.status);

function orderLine(po: PurchaseOrderRow): string {
  const dates = [po.date ? `dated ${fmtDate(po.date)}` : "", po.delivery ? `expected by ${fmtDate(po.delivery)}` : ""].filter(Boolean);
  return [po.ref, ...dates].join(", ");
}

/** The first wording for several orders, in the style of the "Purchase order" template. */
export function purchaseOrdersEmailText(orders: readonly PurchaseOrderRow[], companyName: string): { subject: string; body: string } {
  const named = `Purchase orders ${listWords(orders.map((po) => po.ref))} from ${companyName}`;
  return {
    subject: named.length <= 120 ? named : `${orders.length} purchase orders from ${companyName}`.slice(0, 200),
    body: [
      `Hi ${orders[0]?.supplier.trim() ?? ""}`,
      `Please find attached ${orders.length} purchase orders`,
      orders.map(orderLine).join("\n"),
      "Please confirm you've received them and advise your expected delivery dates",
      "Let us know before proceeding if any prices or requirements differ from the orders",
      `Thanks,\n${companyName}`,
    ].join("\n\n"),
  };
}
