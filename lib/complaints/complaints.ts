/**
 * Customer complaints and returns (Track F, proposal p195): the complaint as the screen uses it, where it stands, and the plain-words sentence for
 * each database hint. Pure (no React, no I/O).
 *
 * Inputs: customer_complaints rows as read. Outputs: Complaint values; the stage (open, NCR raised, closed) and what a person can do next.
 * Must not change: a row that does not look like a complaint is never guessed into one; nothing here sends anything or makes a credit or refund.
 */

export type ComplaintStatus = "open" | "closed";
export type Complaint = {
  id: string;
  customerId: string | null;
  customerName: string;
  receivedOn: string;
  jobId: string | null;
  invoiceId: string | null;
  deliveryNoteId: string | null;
  whatWrong: string;
  qtyAffected: string | null;
  returnWanted: boolean;
  filedDocumentId: string | null;
  inboundEmailId: string | null;
  status: ComplaintStatus;
  ncrProblemId: string | null;
  ncrRaisedAt: string | null;
  recordedAt: string;
  closedAt: string | null;
  closeNote: string | null;
};

export const COMPLAINT_COLUMNS =
  "id, customer_id, customer_name, received_on, job_id, invoice_id, delivery_note_id, what_wrong, qty_affected, return_wanted, filed_document_id, inbound_email_id, status, ncr_problem_id, ncr_raised_at, recorded_at, closed_at, close_note";

type Row = Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" && v ? v : null);

export function rowToComplaint(row: Row | null | undefined): Complaint | null {
  if (!row || typeof row.id !== "string" || typeof row.customer_name !== "string" || typeof row.what_wrong !== "string") return null;
  if (typeof row.received_on !== "string" || typeof row.recorded_at !== "string" || typeof row.return_wanted !== "boolean") return null;
  if (row.status !== "open" && row.status !== "closed") return null;
  return {
    id: row.id, customerId: str(row.customer_id), customerName: row.customer_name, receivedOn: row.received_on, jobId: str(row.job_id),
    invoiceId: str(row.invoice_id), deliveryNoteId: str(row.delivery_note_id), whatWrong: row.what_wrong,
    qtyAffected: row.qty_affected === null || row.qty_affected === undefined ? null : String(row.qty_affected), returnWanted: row.return_wanted,
    filedDocumentId: str(row.filed_document_id), inboundEmailId: str(row.inbound_email_id), status: row.status, ncrProblemId: str(row.ncr_problem_id),
    ncrRaisedAt: str(row.ncr_raised_at), recordedAt: row.recorded_at, closedAt: str(row.closed_at), closeNote: str(row.close_note),
  };
}

export type ComplaintStage = "open" | "ncr_raised" | "closed";
export const STAGE_LABELS: Readonly<Record<ComplaintStage, string>> = { open: "Open", ncr_raised: "NCR raised", closed: "Closed" };

export function complaintStage(c: Pick<Complaint, "status" | "ncrRaisedAt">): ComplaintStage {
  if (c.status === "closed") return "closed";
  return c.ncrRaisedAt ? "ncr_raised" : "open";
}

/** What a person can do next: raise the NCR once (needs a job, on the complaint or picked now), and close once. */
export function complaintActions(c: Pick<Complaint, "status" | "ncrRaisedAt" | "jobId">): { raiseNcr: boolean; needsJob: boolean; close: boolean } {
  const open = c.status === "open";
  return { raiseNcr: open && !c.ncrRaisedAt, needsJob: open && !c.ncrRaisedAt && !c.jobId, close: open };
}

/** The qty as typed: empty is none; otherwise more than 0 with up to 3 decimal places, else a problem sentence. */
export function qtyProblem(qty: string): string | null {
  const t = qty.trim();
  if (!t) return null;
  return /^[0-9]{1,7}(\.[0-9]{1,3})?$/.test(t) && Number(t) > 0 ? null : "The qty must be more than 0 (up to 3 decimal places).";
}

/** Open complaints first (newest in first), then closed ones. */
export function sortComplaints(list: readonly Complaint[]): Complaint[] {
  return [...list].sort((a, b) => Number(a.status === "closed") - Number(b.status === "closed") || b.receivedOn.localeCompare(a.receivedOn) || b.recordedAt.localeCompare(a.recordedAt));
}

/** A name used in an ilike filter, with its wildcards taken literally. */
export const likeLiteral = (text: string) => text.trim().replace(/[\\%_]/g, (c) => `\\${c}`);

export const COMPLAINT_HINTS: Readonly<Record<string, string>> = {
  request_reused: "Something went wrong with that request. Refresh and try again.",
  bad_customer: "Enter the customer (200 characters at most).",
  bad_date: "Check the date it came in (within the last year).",
  bad_job: "That job wasn't found for this customer.",
  bad_invoice: "That invoice wasn't found for this customer.",
  bad_delivery_note: "That delivery note wasn't found for this customer.",
  bad_what: "Say what is wrong (3 to 2000 characters).",
  bad_qty: "The qty must be more than 0 (up to 3 decimal places).",
  bad_return: "Say whether a return is wanted.",
  bad_file: "The file must be a filed complaint document.",
  bad_email: "That email isn't one of your company's.",
  needs_job: "Pick the job to raise the NCR on.",
  wrong_state: "This complaint is already closed. Refresh to see it.",
  bad_reason: "Say how it was settled (3 to 500 characters).",
};
