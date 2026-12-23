/**
 * BOUNDARY (Needs Approval): a customer statement that was sent WITH its PDF and is back among the drafts, settled as not sent.
 * Inputs: the record id in the e-mail history. Outputs: whether it is one of these, and what the person is told.
 * Used by the server's refusal (lib/email/approve-draft.ts) and the page (app/(dashboard)/approval/page.tsx), so the two never disagree; it holds
 * no server code. Must not change: the prefix (it is in stored rows), and that it never starts with "customer_statement:", a draft that may be sent.
 */

/** The e-mail history's name for a statement sent WITH its PDF. */
export const STATEMENT_PDF_PREFIX = "customer_statement_pdf:";

/** The draft holds only the statement's text, so it must not go out from the queue, by the app or by hand. */
export function isStatementWithPdf(recordId: string | null | undefined): boolean {
  return Boolean(recordId?.startsWith(STATEMENT_PDF_PREFIX));
}

export const STATEMENT_WITH_PDF_TEXT = "This statement goes with its PDF, and a draft can't hold the PDF, so nothing was sent. Send it again from the customer: Customers, then Email statement.";
