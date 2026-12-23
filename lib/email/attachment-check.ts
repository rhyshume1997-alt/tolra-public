/** Checks on a document PDF uploaded for a one-click e-mail (app/api/email/send: the PDF is built in the browser). */

export const MAX_PDF_BYTES = 5 * 1024 * 1024;

/** Several documents of one customer or supplier in one e-mail (POST /api/email/send, the more_* fields): how many PDFs. Named for invoices, the first kind that could. */
export const MAX_INVOICES_PER_EMAIL = 20;
/** What a Microsoft 365 mailbox takes in one e-mail (lib/email/providers/microsoft.ts), and about what fits in one request. */
export const MAX_INVOICE_PDFS_BYTES = 3 * 1024 * 1024;

/** Why these PDFs can't go in one e-mail, or null when they fit. `many`: what the documents are called. */
export function invoicePdfsTooBig(bytes: number, many = "invoices"): string | null {
  if (bytes <= MAX_INVOICE_PDFS_BYTES) return null;
  return `These PDFs come to ${(Math.ceil(bytes / 1024 / 102.4) / 10).toFixed(1)} MB together and one email can hold 3 MB, so nothing was sent. Untick some of the ${many} and send them in two goes.`;
}

/** Letters and digits only, lower case: "Q-1042" and "quote-Q-1042.pdf" compare as "q1042" within "quoteq1042pdf". */
const squash = (value: unknown) => String(value ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");

/**
 * The file name carries one of the document's own numbers, whole: some run of the name's letter/digit groups, joined, is exactly the
 * number (so "sales-order-SO-0042.pdf" and "SO0042.pdf" carry SO-0042, but "SO-00421" and "XSO-0042" don't).
 */
export function fileNameMatches(filename: string, numbers: unknown[]): boolean {
  const tokens = String(filename ?? "").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const runs = new Set<string>();
  for (let start = 0; start < tokens.length; start++) {
    let joined = "";
    for (let end = start; end < tokens.length; end++) runs.add(joined += tokens[end]);
  }
  return numbers.map(squash).some((number) => number.length >= 2 && runs.has(number));
}

/** A job certificate's content type from its file name (PDF and the usual scan formats; anything else is sent as a plain file). */
export function certContentType(fileName: string): string {
  const ext = fileName.toLowerCase().split(".").pop() ?? "";
  return ({ pdf: "application/pdf", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", tif: "image/tiff", tiff: "image/tiff" } as Record<string, string>)[ext] ?? "application/octet-stream";
}
