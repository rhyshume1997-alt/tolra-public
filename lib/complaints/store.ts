/**
 * Customer complaints (Track F, proposal p195): every database read and write the complaints screen makes. Reads go through the person's own
 * session (row security); every change goes through record_complaint, raise_complaint_ncr or close_complaint. Nothing here writes a table
 * directly, and the NCR is raised only by the database calling the existing report_job_problem.
 *
 * Inputs: a Supabase-shaped client (injected, so tests use a fake). Outputs: Loaded<T> / MutationResult values, never a throw.
 * Must not change: the function and argument names (the contract with p195).
 */
import { COMPLAINT_COLUMNS, COMPLAINT_HINTS, type Complaint, likeLiteral, rowToComplaint } from "@/lib/complaints/complaints";
import { fetchAll } from "@/lib/fetch-all";
import { callRpc, type Db, type Loaded, type MutationResult, readFailure } from "@/lib/supplier-side/db";

export const READ_ERROR = "Complaints can't be read right now.";
type Row = Record<string, unknown>;

/** Every complaint the person can see. */
export async function loadComplaints(db: Db): Promise<Loaded<Complaint[]>> {
  try {
    const { rows } = await fetchAll<Row>((from, to) => db.from("customer_complaints").select(COMPLAINT_COLUMNS).order("received_on", { ascending: false }).order("id").range(from, to) as never);
    const out: Complaint[] = [];
    for (const row of rows) {
      const c = rowToComplaint(row);
      if (!c) return { status: "error", message: READ_ERROR };
      out.push(c);
    }
    return { status: "ready", value: out };
  } catch (error) {
    return readFailure(error, READ_ERROR);
  }
}

export type Choice = { id: string; label: string };
export type CustomerRecords = { jobs: Choice[]; invoices: Choice[]; deliveryNotes: Choice[] };

/** The company's customers, by name, for the picker. */
export async function loadCustomers(db: Db): Promise<Loaded<Choice[]>> {
  try {
    const { rows } = await fetchAll<Row>((from, to) => db.from("customers").select("id, name").order("name").order("id").range(from, to) as never);
    return { status: "ready", value: rows.filter((r) => typeof r.id === "string" && typeof r.name === "string").map((r) => ({ id: String(r.id), label: String(r.name) })) };
  } catch (error) {
    return readFailure(error, "Customers can't be read right now.");
  }
}

/** The customer's latest jobs, invoices and delivery notes (200 of each at most), matched on the customer's name as the documents carry it. */
export async function loadCustomerRecords(db: Db, customerName: string): Promise<Loaded<CustomerRecords>> {
  const name = likeLiteral(customerName);
  if (!name) return { status: "ready", value: { jobs: [], invoices: [], deliveryNotes: [] } };
  try {
    const pick = async (table: string, ref: string) => {
      const { data, error } = await db.from(table).select(`id, ${ref}`).ilike("customer", name).order("created_at", { ascending: false }).limit(200);
      if (error) throw error;
      return ((data ?? []) as unknown as Row[]).filter((r) => typeof r.id === "string" && r[ref]).map((r) => ({ id: String(r.id), label: String(r[ref]) }));
    };
    const [jobs, invoices, deliveryNotes] = await Promise.all([pick("jobs", "job_no"), pick("invoices", "invoice_ref"), pick("delivery_notes", "dn_number")]);
    return { status: "ready", value: { jobs, invoices, deliveryNotes } };
  } catch (error) {
    return readFailure(error, "That customer's jobs and documents can't be read right now.");
  }
}

/** The id of the job, invoice or delivery note with this number exactly as typed, or null when there is none the person can see. */
export async function findRecord(db: Db, kind: "job" | "invoice" | "delivery_note", ref: string): Promise<Loaded<string | null>> {
  const wanted = ref.trim();
  if (!wanted) return { status: "ready", value: null };
  const [table, column] = kind === "job" ? ["jobs", "job_no"] : kind === "invoice" ? ["invoices", "invoice_ref"] : ["delivery_notes", "dn_number"];
  try {
    const { data, error } = await db.from(table).select("id").eq(column, wanted).limit(1);
    if (error) return readFailure(error, READ_ERROR);
    const row = (data ?? [])[0] as { id?: unknown } | undefined;
    return { status: "ready", value: row && typeof row.id === "string" ? row.id : null };
  } catch (error) {
    return readFailure(error, READ_ERROR);
  }
}

/** The job no, invoice ref and DN number for ids already on complaints, so the list can show them. */
export async function loadRefs(db: Db, complaints: readonly Complaint[]): Promise<Map<string, string>> {
  const refs = new Map<string, string>();
  const sets: [string, string, string[]][] = [
    ["jobs", "job_no", [...new Set(complaints.map((c) => c.jobId).filter((v): v is string => Boolean(v)))]],
    ["invoices", "invoice_ref", [...new Set(complaints.map((c) => c.invoiceId).filter((v): v is string => Boolean(v)))]],
    ["delivery_notes", "dn_number", [...new Set(complaints.map((c) => c.deliveryNoteId).filter((v): v is string => Boolean(v)))]],
  ];
  for (const [table, column, ids] of sets) {
    for (let i = 0; i < ids.length; i += 100) {
      try {
        const { data } = await db.from(table).select(`id, ${column}`).in("id", ids.slice(i, i + 100));
        for (const r of (data ?? []) as unknown as Row[]) if (typeof r.id === "string" && r[column]) refs.set(r.id, String(r[column]));
      } catch {
        // a ref that can't be read is simply not shown
      }
    }
  }
  return refs;
}

export type RecordComplaintInput = {
  customerId: string | null;
  customerName: string;
  receivedOn: string;
  jobId: string | null;
  invoiceId: string | null;
  deliveryNoteId: string | null;
  whatWrong: string;
  qty: string;
  returnWanted: boolean;
  filedDocumentId: string | null;
  inboundEmailId?: string | null;
  inboundAttachmentId?: string | null;
  requestId: string;
};
export type ComplaintAnswer = { complaint_id: string; status?: string; ncr_problem_id?: string | null; job_id?: string | null; repeat?: boolean };

export function recordComplaint(db: Db, input: RecordComplaintInput): Promise<MutationResult<ComplaintAnswer>> {
  return callRpc<ComplaintAnswer>(db, "record_complaint", {
    p_customer: input.customerId || null,
    p_customer_name: input.customerName.trim() || null,
    p_received_on: input.receivedOn,
    p_job: input.jobId || null,
    p_invoice: input.invoiceId || null,
    p_delivery_note: input.deliveryNoteId || null,
    p_what_wrong: input.whatWrong.trim(),
    p_qty: input.qty.trim() || null,
    p_return_wanted: input.returnWanted,
    p_filed_document: input.filedDocumentId || null,
    p_inbound_email: input.inboundEmailId || null,
    p_inbound_attachment: input.inboundAttachmentId || null,
    p_request_id: input.requestId,
  }, COMPLAINT_HINTS, "Couldn't save the complaint. Nothing was changed; try again.");
}

export function raiseComplaintNcr(db: Db, complaintId: string, jobId: string | null, requestId: string): Promise<MutationResult<ComplaintAnswer>> {
  return callRpc<ComplaintAnswer>(db, "raise_complaint_ncr", { p_complaint: complaintId, p_job: jobId || null, p_request_id: requestId }, COMPLAINT_HINTS,
    "Couldn't raise the NCR. Nothing was changed; try again.");
}

export function closeComplaint(db: Db, complaintId: string, note: string): Promise<MutationResult<ComplaintAnswer>> {
  return callRpc<ComplaintAnswer>(db, "close_complaint", { p_complaint: complaintId, p_note: note.trim() }, COMPLAINT_HINTS, "Couldn't close the complaint. Try again.");
}
