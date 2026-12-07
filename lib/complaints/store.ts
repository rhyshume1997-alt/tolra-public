import type { SupabaseClient } from "@supabase/supabase-js";

import { missingDbObject } from "@/lib/db-missing";
import { friendlyError } from "@/lib/friendly-error";
import { isInboxKind, type InboxKind } from "@/lib/integrations/microsoft/inbox-kinds";
import {
  COMPLAINT_COLUMNS, COMPLAINTS_NOT_READY, COMPLAINTS_OFF_NOTICE, complaintProblem, complaintRow,
  type Complaint, type ComplaintDraft, type ComplaintStatus, type InboxEmail,
} from "@/lib/complaints/complaints";

/**
 * Reads and writes for complaints and returns, through the signed-in person's own client (row level security decides: admin and office of
 * the company; p198's guard refuses every write while the company switch is off). Inputs: a Supabase client and the values to write.
 * Outputs: rows, or { available: false } when the database has no p198 yet. Must not change: Raise NCR goes only through p198's
 * raise_complaint_ncr (one Problem on the complaint's job, linked back in the same step); nothing here sends e-mail.
 */
type Db = Pick<SupabaseClient, "from" | "rpc">;

export type Loaded<T> = { available: true; rows: T } | { available: false };

export async function loadComplaints(db: Db): Promise<Loaded<Complaint[]>> {
  const { data, error } = await db.from("complaints").select(COMPLAINT_COLUMNS).order("created_at", { ascending: false }).limit(200);
  if (error && missingDbObject(error)) return { available: false };
  if (error) throw error;
  return { available: true, rows: (data ?? []) as Complaint[] };
}

export async function addComplaint(db: Db, draft: ComplaintDraft): Promise<Complaint> {
  const problem = complaintProblem(draft);
  if (problem) throw new Error(problem);
  const { data, error } = await db.from("complaints").insert(complaintRow(draft)).select(COMPLAINT_COLUMNS).single();
  if (error) throw error;
  return data as Complaint;
}

export async function setComplaintStatus(db: Db, id: string, status: ComplaintStatus): Promise<void> {
  const { error } = await db.from("complaints").update({ status }).eq("id", id);
  if (error) throw error;
}

export async function linkComplaint(db: Db, id: string, links: { customer_id: string | null; job_id: string | null; invoice_id: string | null }): Promise<void> {
  const { error } = await db.from("complaints").update(links).eq("id", id);
  if (error) throw error;
}

/** Raise NCR: returns the Problem's id (the same id when asked again). requestId makes a retry after a lost answer safe. */
export async function raiseComplaintNcr(db: Db, id: string, requestId: string): Promise<string> {
  const { data, error } = await db.rpc("raise_complaint_ncr", { p_complaint: id, p_request_id: requestId });
  if (error) throw error;
  return String(data);
}

export type LinkOptions = {
  customers: Array<{ id: string; name: string; email: string | null }>;
  jobs: Array<{ id: string; job_no: string | null; customer: string | null }>;
  invoices: Array<{ id: string; invoice_ref: string | null; customer: string | null }>;
};

/** The company's customers and its latest jobs and invoices, to link a complaint to. */
export async function loadLinkOptions(db: Db): Promise<LinkOptions> {
  const [customers, jobs, invoices] = await Promise.all([
    db.from("customers").select("id, name, email").order("name").limit(500),
    db.from("jobs").select("id, job_no, customer").order("created_at", { ascending: false }).limit(200),
    db.from("invoices").select("id, invoice_ref, customer").order("created_at", { ascending: false }).limit(200),
  ]);
  return {
    customers: (customers.data ?? []) as LinkOptions["customers"],
    jobs: (jobs.data ?? []) as LinkOptions["jobs"],
    invoices: (invoices.data ?? []) as LinkOptions["invoices"],
  };
}

export type InboxChoice = InboxEmail & { kind: InboxKind | null };
const INBOX_COLUMNS = "id, from_address, from_name, subject, body_text, received_at";

/**
 * Recent inbox e-mails for "New complaint from this email", those labelled complaint first. The label is Track A's (p184 inbound_emails.kind,
 * lib/integrations/microsoft/inbox-kinds.ts); without p184 there is no label yet and the e-mails are listed newest first.
 */
export async function loadInboxChoices(db: Db, limit = 50): Promise<InboxChoice[]> {
  const read = (columns: string) => db.from("inbound_emails").select(columns).order("received_at", { ascending: false }).limit(limit);
  let result = await read(`${INBOX_COLUMNS}, kind`);
  if (result.error && missingDbObject(result.error)) result = await read(INBOX_COLUMNS);
  if (result.error) throw result.error;
  const rows = ((result.data ?? []) as unknown as Array<InboxEmail & { kind?: unknown }>).map((row) => ({ ...row, kind: isInboxKind(row.kind) ? row.kind : null }));
  return [...rows.filter((r) => r.kind === "complaint"), ...rows.filter((r) => r.kind !== "complaint")];
}

export async function loadInboxEmail(db: Db, id: string): Promise<InboxEmail | null> {
  const { data, error } = await db.from("inbound_emails").select(INBOX_COLUMNS).eq("id", id).maybeSingle();
  if (error) throw error;
  return (data as InboxEmail | null) ?? null;
}

/** A refusal in words for the person (the database's own text is never shown for an unknown error). */
export function complaintErrorText(err: unknown): string {
  const e = (err ?? {}) as { code?: string; hint?: string; message?: string };
  if (e.hint === "switch_off") return COMPLAINTS_OFF_NOTICE;
  if (missingDbObject(e)) return COMPLAINTS_NOT_READY;
  if (e.code === "23505") return "A complaint has already been made from this e-mail.";
  if (e.code === "23514" && /cross-organisation/.test(e.message ?? "")) return "That record belongs to another company.";
  if (e.code === "22023" && /job first/.test(e.message ?? "")) return "Link the complaint to a job first: an NCR is raised on a job.";
  if (err instanceof Error && !e.code) return err.message;
  return friendlyError(err, "Couldn't save the complaint. Try again.");
}
