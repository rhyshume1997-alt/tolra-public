import type { SendEmailRequest } from "@/components/email/send-email-button";
import type { UserRole } from "@/types";

/**
 * Customer complaints and returns (Track F addendum m; database proposal p198, not applied yet). Pure rules shared by the page and the tests.
 *
 * Inputs: the company's hidden_nav list, the signed-in role, a complaint row or a form draft, and an inbox e-mail.
 * Outputs: whether the feature is on, who may use it and who may switch it (with the new hidden_nav list), the checked arguments for p198's create_complaint and update_complaint RPCs, why a
 * closing note or Raise NCR can't go ahead, the reply e-mail for the send box, and a draft complaint from an inbox e-mail.
 * Must not change: the marker text 'complaints:on' (p198 reads the same text in SQL), off by default, admin and office only (p198's caller
 * check), reopen for admins only, every write with its request id through p198's RPCs, and "a reply is only ever opened in the send box":
 * nothing here sends, and the reply text names no price or amount.
 * Pure (no React, no I/O).
 */

/** Stored in hidden_nav when the company has switched complaints on. Absent (the default) means off. */
export const COMPLAINTS_ON_MARKER = "complaints:on";
export const COMPLAINTS_OFF_NOTICE = "Complaints and returns are switched off for your company.";
export const COMPLAINTS_NOT_READY = "Complaints need a database update that hasn't been applied yet.";

export function complaintsEnabled(hiddenNav?: readonly string[] | null): boolean {
  return Boolean(hiddenNav?.includes(COMPLAINTS_ON_MARKER));
}

/** Admin only: the Settings card that switches complaints on or off (Settings itself is admin-only). */
export function canSwitchComplaints(role: UserRole | string | null | undefined): boolean {
  return role === "admin";
}

/** The full hidden_nav list after switching on or off: every other entry is kept in order, only the marker is added or removed. */
export function nextComplaintsHiddenNav(current: readonly string[], on: boolean): string[] {
  const kept = current.filter((entry) => entry !== COMPLAINTS_ON_MARKER);
  return on ? [...kept, COMPLAINTS_ON_MARKER] : kept;
}

/** Admin and office only (p198's policies allow exactly these two roles). */
export function canUseComplaints(role: UserRole | string | null | undefined): boolean {
  return role === "admin" || role === "office";
}

export const COMPLAINT_KINDS = [
  { value: "complaint", label: "Complaint" },
  { value: "return", label: "Return" },
] as const;
export type ComplaintKind = (typeof COMPLAINT_KINDS)[number]["value"];

export const COMPLAINT_STATUSES = [
  { value: "open", label: "Open" },
  { value: "investigating", label: "Investigating" },
  { value: "resolved", label: "Resolved" },
  { value: "closed", label: "Closed" },
] as const;
export type ComplaintStatus = (typeof COMPLAINT_STATUSES)[number]["value"];

/** The statuses a person picks from; closing has its own step (with a note), and only an admin reopens. */
export const SETTABLE_STATUSES = COMPLAINT_STATUSES.filter((s) => s.value !== "closed");
export type SettableStatus = Exclude<ComplaintStatus, "closed">;

export const statusLabel = (status: string) => COMPLAINT_STATUSES.find((s) => s.value === status)?.label ?? status;
export const kindLabel = (kind: string) => COMPLAINT_KINDS.find((k) => k.value === kind)?.label ?? kind;

export const DESCRIPTION_MAX = 4000;
export const QTY_MAX = 1_000_000;
export const CLOSE_NOTE_MIN = 3;
export const CLOSE_NOTE_MAX = 1000;

/** Only an admin reopens a closed complaint (p198's reopen_complaint refuses anyone else). */
export function canReopenComplaints(role: UserRole | string | null | undefined): boolean {
  return role === "admin";
}

export type Complaint = {
  id: string;
  kind: ComplaintKind;
  status: ComplaintStatus;
  description: string;
  customer_email: string | null;
  customer_id: string | null;
  job_id: string | null;
  invoice_id: string | null;
  delivery_note_id: string | null;
  qty_affected: number | string | null;
  return_wanted: boolean;
  ncr_problem_id: string | null;
  ncr_raised_at: string | null;
  inbound_email_id: string | null;
  created_at: string;
  closed_at: string | null;
  close_note: string | null;
};
export const COMPLAINT_COLUMNS =
  "id, kind, status, description, customer_email, customer_id, job_id, invoice_id, delivery_note_id, qty_affected, return_wanted, ncr_problem_id, ncr_raised_at, inbound_email_id, created_at, closed_at, close_note";

export type ComplaintDraft = {
  kind: ComplaintKind;
  description: string;
  customerEmail: string;
  customerId: string | null;
  jobId: string | null;
  invoiceId: string | null;
  deliveryNoteId: string | null;
  /** As typed: empty means "not given". */
  qty: string;
  returnWanted: boolean;
  /** The inbox e-mail's uuid (inbound_emails.id), never a Graph id. */
  inboundEmailId: string | null;
};
export const EMPTY_DRAFT: ComplaintDraft = {
  kind: "complaint", description: "", customerEmail: "", customerId: null, jobId: null, invoiceId: null, deliveryNoteId: null, qty: "", returnWanted: false, inboundEmailId: null,
};

/** The links, quantity and return-wanted flag a complaint keeps (the detail panel edits these). */
export type ComplaintDetails = { customerId: string | null; jobId: string | null; invoiceId: string | null; deliveryNoteId: string | null; qty: string; returnWanted: boolean };

export function detailsOf(complaint: Complaint): ComplaintDetails {
  return {
    customerId: complaint.customer_id, jobId: complaint.job_id, invoiceId: complaint.invoice_id, deliveryNoteId: complaint.delivery_note_id,
    qty: complaint.qty_affected === null || complaint.qty_affected === undefined ? "" : String(Number(complaint.qty_affected)), returnWanted: Boolean(complaint.return_wanted),
  };
}

/** The quantity as a number, null when blank, NaN when it isn't one p198 accepts (0 or more, up to 3 decimal places). */
export function parseQty(text: string): number | null {
  const t = text.trim();
  if (!t) return null;
  if (!/^\d+(\.\d{1,3})?$/.test(t)) return Number.NaN;
  const n = Number(t);
  return n <= QTY_MAX ? n : Number.NaN;
}

const QTY_PROBLEM = "The quantity affected must be 0 or more, up to 3 decimal places.";
export function qtyProblem(text: string): string | null {
  return Number.isNaN(parseQty(text)) ? QTY_PROBLEM : null;
}

const EMAIL = /^[^@\s]+@[^@\s]+$/;

/** Why this draft can't be saved (the database refuses the same), or null. */
export function complaintProblem(draft: ComplaintDraft): string | null {
  const description = draft.description.trim();
  if (!description) return "Describe the complaint or return.";
  if (description.length > DESCRIPTION_MAX) return `Keep the description to ${DESCRIPTION_MAX} characters.`;
  const email = draft.customerEmail.trim();
  if (email && (email.length > 254 || !EMAIL.test(email))) return "The customer's e-mail address isn't valid.";
  return qtyProblem(draft.qty);
}

/**
 * The arguments for p198's create_complaint (the company and creator come from the session in the database). requestId is made once per
 * opened form, so a double click or a retry after a lost answer returns the same complaint instead of making a second one.
 */
export function createComplaintArgs(draft: ComplaintDraft, requestId: string) {
  return {
    p_kind: draft.kind,
    p_description: draft.description.trim(),
    p_customer_email: draft.customerEmail.trim().toLowerCase() || null,
    p_customer: draft.customerId || null,
    p_job: draft.jobId || null,
    p_invoice: draft.invoiceId || null,
    p_delivery_note: draft.deliveryNoteId || null,
    p_qty: parseQty(draft.qty),
    p_return_wanted: draft.returnWanted,
    p_inbound_email: draft.inboundEmailId || null,
    p_request_id: requestId,
  };
}

/** The arguments for p198's update_complaint. */
export function updateComplaintArgs(id: string, details: ComplaintDetails) {
  return {
    p_complaint: id,
    p_customer: details.customerId || null,
    p_job: details.jobId || null,
    p_invoice: details.invoiceId || null,
    p_delivery_note: details.deliveryNoteId || null,
    p_qty: parseQty(details.qty),
    p_return_wanted: details.returnWanted,
  };
}

/** A request id for p198's RPCs (a uuid): made once per opened form or per complaint's NCR, so a repeat is recognised. */
export function newRequestId(): string {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (c && typeof c.randomUUID === "function") return c.randomUUID();
  const hex = Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16));
  hex[12] = "4";
  hex[16] = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  const h = hex.join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** Why this closing note can't be saved (p198 refuses the same), or null. */
export function closeNoteProblem(note: string): string | null {
  const n = note.trim().length;
  return n < CLOSE_NOTE_MIN || n > CLOSE_NOTE_MAX ? `Say how it was settled (${CLOSE_NOTE_MIN} to ${CLOSE_NOTE_MAX} characters).` : null;
}

/** Why Raise NCR can't run for this complaint, or null when it can. */
export function raiseNcrBlocker(complaint: Pick<Complaint, "job_id" | "ncr_problem_id" | "status">): string | null {
  if (complaint.ncr_problem_id) return "An NCR has already been raised for this complaint.";
  if (complaint.status === "closed") return "This complaint is closed.";
  if (!complaint.job_id) return "Link the complaint to a job first: an NCR is raised on a job.";
  return null;
}

export type ReplyContext = { customerName?: string | null; jobNo?: string | null; invoiceRef?: string | null; companyName: string };

/**
 * The first reply to the customer, for the person to change in the send box: it acknowledges the complaint and says what happens next.
 * It promises no outcome and names no price, credit or refund amount.
 */
export function complaintReplyEmail(complaint: Pick<Complaint, "kind">, ctx: ReplyContext): { subject: string; body: string } {
  const what = complaint.kind === "return" ? "return" : "complaint";
  const about = ctx.jobNo ? ` about job ${ctx.jobNo}` : ctx.invoiceRef ? ` about invoice ${ctx.invoiceRef}` : "";
  const lines = [
    `Hello${ctx.customerName?.trim() ? ` ${ctx.customerName.trim()}` : ""},`,
    "",
    `Thank you for letting us know. We have logged your ${what}${about} and are looking into it.`,
    "We will come back to you with what we have found and what we propose to do.",
    "",
    "Kind regards,",
    ctx.companyName,
  ];
  return { subject: `Your ${what}${about}`, body: lines.join("\n") };
}

/**
 * The send box request for Draft reply (kind "complaint"). It sends nothing: the box's own Send click does, through POST /api/email/send,
 * which accepts only the complaint's own e-mail, the customer's address on file, the team or the allowlist.
 */
export function complaintReplyRequest(complaint: Pick<Complaint, "id" | "kind" | "customer_email">, ctx: ReplyContext & { customerEmail?: string | null; onSent?: () => void }): SendEmailRequest {
  return {
    kind: "complaint",
    recordId: complaint.id,
    // Required by the box's type, but not used: `initial` is the text (email_templates' keys are fixed by migration 106).
    templateKey: "invoice",
    to: complaint.customer_email || ctx.customerEmail || null,
    vars: {},
    initial: complaintReplyEmail(complaint, ctx),
    onSent: ctx.onSent,
  };
}

export type InboxEmail = { id: string; from_address: string | null; from_name?: string | null; subject: string | null; body_text: string | null; received_at?: string | null };

/** "New complaint from this email": a draft filled from the inbox e-mail, linked to it, for the person to check and save. */
export function draftFromInboxEmail(email: InboxEmail, customerId: string | null = null): ComplaintDraft {
  const subject = (email.subject ?? "").trim();
  const text = (email.body_text ?? "").trim();
  const description = [subject, text].filter(Boolean).join("\n\n").slice(0, DESCRIPTION_MAX);
  const from = (email.from_address ?? "").trim().toLowerCase();
  return {
    ...EMPTY_DRAFT,
    kind: /\breturn(s|ed|ing)?\b|\brma\b/i.test(subject) ? "return" : "complaint",
    description,
    customerEmail: EMAIL.test(from) ? from : "",
    customerId,
    returnWanted: /\breturn(s|ed|ing)?\b|\brma\b/i.test(subject),
    inboundEmailId: email.id,
  };
}
