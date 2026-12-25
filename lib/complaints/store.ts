import type { SupabaseClient } from "@supabase/supabase-js";

import { missingDbObject } from "@/lib/db-missing";
import { friendlyError } from "@/lib/friendly-error";
import { isInboxKind, type InboxKind } from "@/lib/integrations/microsoft/inbox-kinds";
import {
  COMPLAINT_COLUMNS, COMPLAINTS_NOT_READY, COMPLAINTS_OFF_NOTICE, closeNoteProblem, complaintProblem, createComplaintArgs, qtyProblem,
  updateComplaintArgs, type Complaint, type ComplaintDetails, type ComplaintDraft, type InboxEmail, type SettableStatus,
} from "@/lib/complaints/complaints";
import { readByIds } from "@/lib/read-by-ids";

/**
 * Reads and writes for complaints and returns, through the signed-in person's own client. The browser only reads the table (admin and office
 * of the company); every write is one of p198's RPCs, which check the caller and refuse while the company switch is off. Inputs: a Supabase
 * client and the values to write. Outputs: rows, or { available: false } when the database has no p198 yet. Must not change: every write
 * goes through p198's RPCs (never a table insert or update); create and Raise NCR carry a request id so a double click makes one; nothing
 * here sends e-mail.
 */
type Db = Pick<SupabaseClient, "from" | "rpc">;

export type Loaded<T> = { available: true; rows: T } | { available: false };

/** How many closed complaints the register shows (the newest). Every complaint that is not closed is always shown. */
export const CLOSED_COMPLAINTS_SHOWN = 200;
export const CLOSED_CAP_NOTICE = `Showing every open complaint and the newest ${CLOSED_COMPLAINTS_SHOWN} closed ones.`;
/** True when the closed ones may have been cut off (a full page of them). */
export function closedHistoryCapped(rows: readonly Pick<Complaint, "status">[]): boolean {
  return rows.filter((row) => row.status === "closed").length >= CLOSED_COMPLAINTS_SHOWN;
}

/**
 * The register: every complaint that isn't closed (so a busy year of closed ones never pushes an open one out of the list), plus the
 * newest closed ones; newest first.
 */
export async function loadComplaints(db: Db): Promise<Loaded<Complaint[]>> {
  const [open, closed] = await Promise.all([
    db.from("complaints").select(COMPLAINT_COLUMNS).neq("status", "closed").order("created_at", { ascending: false }),
    db.from("complaints").select(COMPLAINT_COLUMNS).eq("status", "closed").order("created_at", { ascending: false }).limit(CLOSED_COMPLAINTS_SHOWN),
  ]);
  for (const { error } of [open, closed]) {
    if (error && missingDbObject(error)) return { available: false };
    if (error) throw error;
  }
  const rows = [...((open.data ?? []) as unknown as Complaint[]), ...((closed.data ?? []) as unknown as Complaint[])];
  rows.sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0));
  return { available: true, rows };
}

/** Runs one write. `saved` is true only when it didn't throw: a dialog that asked for it closes on that, so a failed save keeps what was typed. */
export async function attemptSave(action: () => Promise<void>): Promise<{ saved: true } | { saved: false; error: unknown }> {
  try {
    await action();
    return { saved: true };
  } catch (error) {
    return { saved: false, error };
  }
}

export type Created = { id: string; repeat: boolean };

/**
 * New complaint (p198's create_complaint). requestId is made once per opened form: the same request again returns the same complaint, and
 * so does an inbox e-mail that already has one (repeat true).
 */
export async function addComplaint(db: Db, draft: ComplaintDraft, requestId: string): Promise<Created> {
  const problem = complaintProblem(draft);
  if (problem) throw new Error(problem);
  const { data, error } = await db.rpc("create_complaint", createComplaintArgs(draft, requestId));
  if (error) throw error;
  const result = (data ?? {}) as { complaint_id?: unknown; repeat?: unknown };
  return { id: String(result.complaint_id), repeat: result.repeat === true };
}

export async function setComplaintStatus(db: Db, id: string, status: SettableStatus): Promise<void> {
  const { error } = await db.rpc("set_complaint_status", { p_complaint: id, p_status: status });
  if (error) throw error;
}

/** The links (customer, job, invoice, delivery note), quantity affected and return wanted (p198's update_complaint). */
export async function updateComplaint(db: Db, id: string, details: ComplaintDetails): Promise<void> {
  const problem = qtyProblem(details.qty);
  if (problem) throw new Error(problem);
  const { error } = await db.rpc("update_complaint", updateComplaintArgs(id, details));
  if (error) throw error;
}

/** Close with a note (p198's close_complaint); closing a closed one again changes nothing. */
export async function closeComplaint(db: Db, id: string, note: string): Promise<void> {
  const problem = closeNoteProblem(note);
  if (problem) throw new Error(problem);
  const { error } = await db.rpc("close_complaint", { p_complaint: id, p_note: note.trim() });
  if (error) throw error;
}

/** Reopen a closed complaint: an admin only (p198's reopen_complaint refuses anyone else). */
export async function reopenComplaint(db: Db, id: string): Promise<void> {
  const { error } = await db.rpc("reopen_complaint", { p_complaint: id });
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
  deliveryNotes: Array<{ id: string; dn_number: string | null; customer: string | null }>;
};

/** The company's customers and its latest jobs, invoices and delivery notes, to link a complaint to. */
export async function loadLinkOptions(db: Db): Promise<LinkOptions> {
  const [customers, jobs, invoices, deliveryNotes] = await Promise.all([
    db.from("customers").select("id, name, email").order("name").limit(500),
    db.from("jobs").select("id, job_no, customer").order("created_at", { ascending: false }).limit(200),
    db.from("invoices").select("id, invoice_ref, customer").order("created_at", { ascending: false }).limit(200),
    db.from("delivery_notes").select("id, dn_number, customer").order("created_at", { ascending: false }).limit(200),
  ]);
  return {
    customers: (customers.data ?? []) as LinkOptions["customers"],
    jobs: (jobs.data ?? []) as LinkOptions["jobs"],
    invoices: (invoices.data ?? []) as LinkOptions["invoices"],
    deliveryNotes: (deliveryNotes.data ?? []) as LinkOptions["deliveryNotes"],
  };
}

const LINK_SOURCES = [
  { key: "customers", table: "customers", columns: "id, name, email", column: "customer_id" },
  { key: "jobs", table: "jobs", columns: "id, job_no, customer", column: "job_id" },
  { key: "invoices", table: "invoices", columns: "id, invoice_ref, customer", column: "invoice_id" },
  { key: "deliveryNotes", table: "delivery_notes", columns: "id, dn_number, customer", column: "delivery_note_id" },
] as const;

/**
 * The lists hold the latest 200 (customers 500), so an older linked record isn't in them and would show as "None". This reads those by id
 * (row level security still decides) and returns only those, or null when nothing was found. `tried` stops a record that can't be read
 * (removed, or another company's) from being asked for again. mergeLinkOptions adds them to whatever lists are current by then.
 */
export async function addMissingLinks(db: Db, options: LinkOptions, complaints: readonly Complaint[], tried: Set<string> = new Set()): Promise<Partial<LinkOptions> | null> {
  let next: Partial<LinkOptions> | null = null;
  for (const source of LINK_SOURCES) {
    const have = new Set(options[source.key].map((row) => row.id));
    const missing = [...new Set(complaints.map((c) => c[source.column]).filter((id): id is string => Boolean(id) && !have.has(id as string) && !tried.has(id as string)))];
    if (!missing.length) continue;
    missing.forEach((id) => tried.add(id));
    const { data, error } = await readByIds(missing, (ids) => db.from(source.table).select(source.columns).in("id", ids));
    if (error || !data?.length) continue;
    next = { ...(next ?? {}), [source.key]: data as unknown as LinkOptions[typeof source.key] };
  }
  return next;
}

/** The lists with the extra records added once each (by id), keeping the order of what is there. */
export function mergeLinkOptions(current: LinkOptions, extra: Partial<LinkOptions>): LinkOptions {
  const merge = <T extends { id: string }>(have: T[], add: T[] = []) => [...have, ...add.filter((row) => !have.some((h) => h.id === row.id))];
  return {
    customers: merge(current.customers, extra.customers),
    jobs: merge(current.jobs, extra.jobs),
    invoices: merge(current.invoices, extra.invoices),
    deliveryNotes: merge(current.deliveryNotes, extra.deliveryNotes),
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

/** p198's refusals (by HINT) in words for the person. */
const HINT_TEXT: Record<string, string> = {
  switch_off: COMPLAINTS_OFF_NOTICE,
  bad_customer: "That customer wasn't found for your company.",
  bad_job: "That job wasn't found for your company.",
  bad_invoice: "That invoice wasn't found for your company.",
  bad_delivery_note: "That delivery note wasn't found for your company.",
  bad_email: "That inbox e-mail wasn't found for your company.",
  bad_qty: "The quantity affected must be 0 or more, up to 3 decimal places.",
  bad_description: "Describe the complaint or return.",
  bad_note: "Say how it was settled (3 to 1000 characters).",
  bad_status: "Pick open, investigating or resolved. Close it with a note.",
  request_reused: "This form was already saved with different text. Close it and start a new complaint.",
  wrong_state: "This complaint is closed. An admin can reopen it.",
  admin_only: "Only an admin can reopen a closed complaint.",
  needs_job: "Link the complaint to a job first: an NCR is raised on a job.",
};

/** A refusal in words for the person (the database's own text is never shown for an unknown error). */
export function complaintErrorText(err: unknown): string {
  const e = (err ?? {}) as { code?: string; hint?: string; message?: string };
  if (e.hint && HINT_TEXT[e.hint]) return HINT_TEXT[e.hint];
  if (missingDbObject(e)) return COMPLAINTS_NOT_READY;
  if (e.code === "23505") return "A complaint has already been made from this e-mail.";
  if (e.code === "23514" && /cross-organisation/.test(e.message ?? "")) return "That record belongs to another company.";
  if (err instanceof Error && !e.code) return err.message;
  return friendlyError(err, "Couldn't save the complaint. Try again.");
}
