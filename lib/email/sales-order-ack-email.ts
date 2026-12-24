import type { SendEmailRequest } from "@/components/email/send-email-button";

/**
 * PR 12 (Track B): the sales order acknowledgement, sent after a quote is accepted (or an order is taken by hand), from the order's
 * detail view, through the in-app send box with the sales order PDF attached. There is no acknowledgement template (email_templates'
 * keys are fixed by migration 106, and no migration is allowed here), so the text is written here; the person can change it in the box.
 *
 * Inputs: our SO number (`ref`, never the customer's PO: it names the PDF file too), the customer's PO (if any), the delivery date (already formatted, or ""), the
 * customer, the company name, the customer's address on file (or none), how to build the PDF, and the check that the order hasn't changed since.
 * Output: the send box request (kind "sales_order"). It sends nothing: the box's own Send click does (sendFromBox -> POST
 * /api/email/send, which accepts only this company's order, to the customer on file, the team or the allowlist, with its own PDF).
 * Must not change: no price is stated or worked out here; the PDF carries the stored figures.
 */
/**
 * Without our own SO number the order can't be acknowledged: the customer's PO must never be printed as "our sales order", and the send
 * route only accepts a PDF named after the order's own numbers. The page refuses with this text instead of opening the box.
 */
export const SALES_ORDER_NEEDS_NUMBER = "Give this order a number first.";

/**
 * The sales order PDF's two numbers, for Download PDF and the acknowledgement alike: `number` is ours (the SO number; for an order
 * without one, its own reference when that isn't the customer's PO, else SO-<first 8 of its id>), and `customerPo` is theirs, only when
 * there is one. The page's `ref` shows the customer's PO once it arrives, so it is never used as our number when it is theirs.
 */
export function salesOrderPdfNumbers(order: { id?: string; ref: string; soNumber?: string; customerPo?: string }): { number: string; customerPo?: string } {
  const customerPo = order.customerPo?.trim() || undefined;
  const ref = order.ref.trim();
  const number = order.soNumber?.trim() || (ref && ref !== customerPo ? ref : order.id ? `SO-${order.id.slice(0, 8)}` : "");
  return customerPo ? { number, customerPo } : { number };
}

export type SalesOrderAckInput = { ref: string; customer: string; customerPo?: string; delivery: string; companyName: string };

export function salesOrderAckEmail(input: SalesOrderAckInput): { subject: string; body: string } {
  const theirs = input.customerPo?.trim() ? ` (your order ${input.customerPo.trim()})` : "";
  const lines = [
    `Hello ${input.customer},`,
    "",
    `Thank you for your order${theirs}. We confirm it as our sales order ${input.ref}${input.delivery ? `, for delivery by ${input.delivery}` : ""}.`,
    "The order acknowledgement is attached: please check it and let us know straight away if anything is wrong.",
    "",
    "Kind regards,",
    input.companyName,
  ];
  return { subject: `Order acknowledgement ${input.ref} from ${input.companyName}`, body: lines.join("\n") };
}

export function salesOrderAckRequest(input: SalesOrderAckInput & { orderId: string; to: string | null; buildPdf: () => Promise<Blob>; unchanged?: () => Promise<boolean> }): SendEmailRequest {
  return {
    kind: "sales_order",
    recordId: input.orderId,
    // Required by the box's type, but not used: `initial` is the text (no acknowledgement template exists).
    templateKey: "quote",
    to: input.to,
    vars: {},
    initial: salesOrderAckEmail(input),
    pdf: { filename: `sales-order-${input.ref}.pdf`, build: input.buildPdf },
    unchanged: input.unchanged,
    mailAppOnlyAfterError: true,
  };
}
