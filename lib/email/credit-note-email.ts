import type { SendEmailRequest } from "@/components/email/send-email-button";

/**
 * PR 11 (Track B): the "Send to customer" e-mail for an issued credit note, opened in the in-app send box with the credit note's PDF
 * attached. There is no credit note template (email_templates' keys are fixed by migration 106, and no migration is allowed here), so
 * the text is written here and the person can change it in the box before sending.
 *
 * Inputs: the credit note's number, its invoice's number, the total (already formatted), the customer, the company name, the customer's
 * address on file (or none), how to build the PDF, and what to do once it was actually sent.
 * Output: the send box request (kind "credit_note"). It sends nothing: the box's own Send click does (components/email/send-email-button.tsx
 * sendFromBox -> POST /api/email/send, which accepts only an issued credit note, to the customer on file, the team or the allowlist).
 * Must not change: no price or amount is worked out here; the total is the stored one.
 */
export type CreditNoteEmailInput = { creditRef: string; invoiceRef: string; total: string; customer: string; companyName: string; reason?: string | null };

export function creditNoteEmail(input: CreditNoteEmailInput): { subject: string; body: string } {
  const lines = [
    `Hello ${input.customer},`,
    "",
    `Please find attached credit note ${input.creditRef} for ${input.total}, against invoice ${input.invoiceRef}.`,
    ...(input.reason?.trim() ? ["", `Reason: ${input.reason.trim()}`] : []),
    "",
    "Kind regards,",
    input.companyName,
  ];
  return { subject: `Credit note ${input.creditRef} from ${input.companyName}`, body: lines.join("\n") };
}

export function creditNoteSendRequest(input: CreditNoteEmailInput & { noteId: string; to: string | null; buildPdf: () => Promise<Blob>; onSent?: () => void }): SendEmailRequest {
  return {
    kind: "credit_note",
    recordId: input.noteId,
    // Required by the box's type, but not used: `initial` is the text (no credit note template exists).
    templateKey: "invoice",
    to: input.to,
    vars: {},
    initial: creditNoteEmail(input),
    pdf: { filename: `credit-note-${input.creditRef}.pdf`, build: input.buildPdf },
    mailAppOnlyAfterError: true,
    onSent: input.onSent,
  };
}
