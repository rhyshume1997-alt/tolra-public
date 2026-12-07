import type { SendEmailRequest } from "@/components/email/send-email-button";
import type { UserRole } from "@/types";

/**
 * Customer complaints and returns (Track F addendum m; database proposal p198, not applied yet). Pure rules shared by the page and the tests.
 *
 * Inputs: the company's hidden_nav list, the signed-in role, a complaint row or a form draft, and an inbox e-mail.
 * Outputs: whether the feature is on and who may use it, the checked row to insert, why Raise NCR can't run yet, the reply e-mail for the
 * send box, and a draft complaint from an inbox e-mail.
 * Must not change: the marker text 'complaints:on' (p198 reads the same text in SQL), off by default, admin and office only (p198's policies),
 * and "a reply is only ever opened in the send box": nothing here sends, and the reply text names no price or amount.
 * Pure (no React, no I/O).
 */

/** Stored in hidden_nav when the company has switched complaints on. Absent (the default) means off. */
export const COMPLAINTS_ON_MARKER = "complaints:on";
export const COMPLAINTS_OFF_NOTICE = "Complaints and returns are switched off for your company.";
export const COMPLAINTS_NOT_READY = "Complaints need a database update that hasn't been applied yet.";

export function complaintsEnabled(hiddenNav?: readonly string[] | null): boolean {
  return Boolean(hiddenNav?.includes(COMPLAINTS_ON_MARKER));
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

export const statusLabel = (status: string) => COMPLAINT_STATUSES.find((s) => s.value === status)?.label ?? status;
export const kindLabel = (kind: string) => COMPLAINT_KINDS.find((k) => k.value === kind)?.label ?? kind;

export const DESCRIPTION_MAX = 4000;

export type Complaint = {
  id: string;
  kind: ComplaintKind;
  status: ComplaintStatus;
  description: string;
  customer_email: string | null;
  customer_id: string | null;
  job_id: string | null;
  invoice_id: string | null;
  ncr_problem_id: string | null;
  source_email_id: string | null;
  created_at: string;
  closed_at: string | null;
};
export const COMPLAINT_COLUMNS = "id, kind, status, description, customer_email, customer_id, job_id, invoice_id, ncr_problem_id, source_email_id, created_at, closed_at";

export type ComplaintDraft = {
  kind: ComplaintKind;
  description: string;
  customerEmail: string;
  customerId: string | null;
  jobId: string | null;
  invoiceId: string | null;
  sourceEmailId: string | null;
};
export const EMPTY_DRAFT: ComplaintDraft = { kind: "complaint", description: "", customerEmail: "", customerId: null, jobId: null, invoiceId: null, sourceEmailId: null };

const EMAIL = /^[^@\s]+@[^@\s]+$/;

/** Why this draft can't be saved (the database refuses the same), or null. */
export function complaintProblem(draft: ComplaintDraft): string | null {
  const description = draft.description.trim();
  if (!description) return "Describe the complaint or return.";
  if (description.length > DESCRIPTION_MAX) return `Keep the description to ${DESCRIPTION_MAX} characters.`;
  const email = draft.customerEmail.trim();
  if (email && (email.length > 254 || !EMAIL.test(email))) return "The customer's e-mail address isn't valid.";
  return null;
}

/** The row to insert (the company and creator come from the session in the database). */
export function complaintRow(draft: ComplaintDraft) {
  return {
    kind: draft.kind,
    description: draft.description.trim(),
    customer_email: draft.customerEmail.trim().toLowerCase() || null,
    customer_id: draft.customerId || null,
    job_id: draft.jobId || null,
    invoice_id: draft.invoiceId || null,
    source_email_id: draft.sourceEmailId || null,
  };
}

/** Why Raise NCR can't run for this complaint, or null when it can. */
export function raiseNcrBlocker(complaint: Pick<Complaint, "job_id" | "ncr_problem_id">): string | null {
  if (complaint.ncr_problem_id) return "An NCR has already been raised for this complaint.";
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
    sourceEmailId: email.id,
  };
}
