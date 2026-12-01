/**
 * Outsourced jobs: every database read and write the feature makes (Jobs, module 2; proposal p177). Reads go through the person's own session
 * (row security: the same people who read jobs read the records); every change goes through the four guarded functions mark_job_outsourced,
 * send_out_job, receive_back_job and undo_outsource_job. Nothing here writes a table directly.
 *
 * Inputs: a Supabase-shaped client (injected, so tests use a fake). Outputs: Loaded<T> / MutationResult values, never a throw.
 * Fail closed: ONLY a verified missing table or function (42P01, PGRST205, 42883, PGRST202, "schema cache") is "unavailable" (the database update
 * is not applied yet: the Jobs page then behaves exactly as before). Any other failure (row security, permission, timeout, network, a malformed
 * answer) is "error", which the screen shows with Retry; it is never read as an empty list or as a yes.
 * Must not change: the function names and argument names (they are the contract with p177), or the unavailable-versus-error split.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { fetchAll } from "@/lib/fetch-all";
import { isNotAvailableYet, outsourcedErrorMessage, type OutsourcedRecord, type OutsourcedState, type ReceivedPo } from "@/lib/jobs/outsourced-state";

export type Db = Pick<SupabaseClient, "from" | "rpc">;

export type Loaded<T> = { status: "ready"; value: T } | { status: "unavailable" } | { status: "error"; message: string };

export const READ_ERROR = "Outsourced jobs can't be read right now.";

const STATES = new Set<string>(["to_be_sent", "in_progress", "complete"]);
const RECORD_COLUMNS = "id, job_id, state, supplier_id, supplier_name, due_back, marked_at, sent_out_at, back_in_at";

type RecordRow = { id: string; job_id: string; state: string; supplier_id: string | null; supplier_name: string | null; due_back: string | null; marked_at: string; sent_out_at: string | null; back_in_at: string | null };

/** A row as the screen uses it, or null for a row that does not look like a record (never guessed into one). */
export function rowToRecord(row: Partial<RecordRow> | null | undefined): OutsourcedRecord | null {
  if (!row || typeof row.job_id !== "string" || typeof row.state !== "string" || !STATES.has(row.state) || typeof row.marked_at !== "string") return null;
  return {
    jobId: row.job_id,
    state: row.state as OutsourcedState,
    supplierId: row.supplier_id ?? null,
    supplierName: row.supplier_name ?? null,
    dueBack: row.due_back ?? null,
    markedAt: row.marked_at,
    sentOutAt: row.sent_out_at ?? null,
    backInAt: row.back_in_at ?? null,
  };
}

function failure<T>(error: unknown): Loaded<T> {
  return isNotAvailableYet(error as { code?: string; message?: string } | null) ? { status: "unavailable" } : { status: "error", message: READ_ERROR };
}

/** Every outsourcing record of the company, keyed by job. A row that does not parse makes the whole read an error (a half list could hide an overdue job). */
export async function loadOutsourcing(db: Db): Promise<Loaded<Map<string, OutsourcedRecord>>> {
  try {
    const { rows } = await fetchAll<RecordRow>((from, to) => db.from("job_outsourcing").select(RECORD_COLUMNS).order("id").range(from, to) as never);
    const map = new Map<string, OutsourcedRecord>();
    for (const row of rows) {
      const record = rowToRecord(row);
      if (!record) return { status: "error", message: READ_ERROR };
      map.set(record.jobId, record);
    }
    return { status: "ready", value: map };
  } catch (error) {
    return failure(error);
  }
}

/** The ids of the open jobs that have at least one machine on their plan (job_machines). Used only for the "No machine yet" flag. */
export async function loadPlannedJobIds(db: Db): Promise<Loaded<Set<string>>> {
  try {
    const { rows } = await fetchAll<{ id: string; job_id: string }>((from, to) =>
      db.from("job_machines").select("id, job_id, jobs!inner(finished_at)").is("jobs.finished_at", null).order("id").range(from, to) as never);
    return { status: "ready", value: new Set(rows.map((r) => r.job_id)) };
  } catch (error) {
    return failure(error);
  }
}

const PO_COLUMNS = "id, po_ref, po_number, supplier, status, job_id, received_at";

/** The received purchase orders linked to these jobs (read as the person is allowed: workshop and viewer see none, so they get no prompt). */
export async function loadReceivedPos(db: Db, jobIds: readonly string[]): Promise<Loaded<ReceivedPo[]>> {
  if (!jobIds.length) return { status: "ready", value: [] };
  try {
    const out: ReceivedPo[] = [];
    for (let i = 0; i < jobIds.length; i += 100) {
      const chunk = jobIds.slice(i, i + 100);
      const { rows } = await fetchAll<ReceivedPo>((from, to) => db.from("purchase_orders").select(PO_COLUMNS).eq("status", "received").in("job_id", chunk).order("id").range(from, to) as never);
      out.push(...rows);
    }
    return { status: "ready", value: out };
  } catch (error) {
    return failure(error);
  }
}

export type JobBooking = { id: string; machineId: string; hours: number };

/** The job's bookings still only booked (not running, not complete): the ones that may be offered for removal. */
export async function loadRemovableBookings(db: Db, jobId: string): Promise<Loaded<JobBooking[]>> {
  try {
    const { rows } = await fetchAll<{ id: string; machine_id: string; estimated_hours: number | null }>((from, to) =>
      db.from("machine_bookings").select("id, machine_id, estimated_hours").eq("job_id", jobId).eq("status", "booked").order("id").range(from, to) as never);
    return { status: "ready", value: rows.map((r) => ({ id: r.id, machineId: r.machine_id, hours: Number(r.estimated_hours) || 0 })) };
  } catch (error) {
    return failure(error);
  }
}

export type MutationResult = { ok: true } | { ok: false; message: string; unavailable: boolean };

async function call(db: Db, fn: string, args: Record<string, unknown>): Promise<MutationResult> {
  try {
    const { error } = await db.rpc(fn, args);
    if (error) return { ok: false, message: outsourcedErrorMessage(error), unavailable: isNotAvailableYet(error) };
    return { ok: true };
  } catch (error) {
    return { ok: false, message: outsourcedErrorMessage(error), unavailable: isNotAvailableYet(error as { code?: string; message?: string }) };
  }
}

/** Mark as outsourced (admin or office; the database decides). */
export const markOutsourced = (db: Db, jobId: string) => call(db, "mark_job_outsourced", { p_job: jobId });

/** Undo a mistaken Mark as outsourced (admin or office, only while To be sent; the database refuses once it is sent out). */
export const undoOutsourced = (db: Db, jobId: string) => call(db, "undo_outsource_job", { p_job: jobId });

/** Send out to a supplier of this company, with an optional due-back date (YYYY-MM-DD). */
export const sendOut = (db: Db, input: { jobId: string; supplierId: string; dueBack: string | null }) =>
  call(db, "send_out_job", { p_job: input.jobId, p_supplier: input.supplierId, p_due_back: input.dueBack || null });

/** Back in. */
export const backIn = (db: Db, jobId: string) => call(db, "receive_back_job", { p_job: jobId });
