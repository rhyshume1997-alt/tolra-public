/**
 * BOUNDARY (module 2, Jobs): reading the Job Board's rows, and keeping the rows that did not change.
 * Inputs: the database client; the jobs on the board and the jobs just read. Outputs: every row with only the columns the board uses, and the
 * fresh list in which a job that is the same as before is the same object.
 * Must not change:
 * - JOB_BOARD_COLUMNS covers lib/jobs/row-to-job.ts and everything that reads the device's "jobs" copy (row-to-job again, and the two places
 *   that put a queued change on it by id): a column rowToJob starts to use is added here first;
 * - no money column is read: the board shows none;
 * - every column is read ("*") only when the database lacks a listed one; any other failure is thrown;
 * - `keepSameJobs` never keeps an old value: a job with any difference is the fresh one, and the order is always the fresh order.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { missingDbObject } from "@/lib/db-missing";
import { fetchAll } from "@/lib/fetch-all";
import type { WorkshopJob } from "@/lib/jobs/row-to-job";

type Row = Record<string, unknown>;

export const JOB_BOARD_COLUMNS = [
  "id", "job_no", "customer", "description", "specification", "stage", "status", "due_date", "date_required", "date_received", "started_at", "finished_at", "finished_by",
  "inspected_at", "inspected_by", "drawings", "drawing_no", "customer_po", "quote_ref", "quantity_required", "is_internal", "related_job_id", "assigned_to",
  "converted_from_sales_order_id",
].join(", ");

export async function fetchBoardJobRows(client: Pick<SupabaseClient, "from">): Promise<{ rows: Row[]; truncated: boolean }> {
  const read = (columns: string) => fetchAll<Row>((from, to) => client.from("jobs").select(columns).order("created_at", { ascending: false }).order("id").range(from, to) as unknown as PromiseLike<{ data: Row[] | null; error: unknown }>);
  try {
    return await read(JOB_BOARD_COLUMNS);
  } catch (error) {
    if (!missingDbObject(error as { code?: string; message?: string })) throw error;
    return await read("*");
  }
}

const same = (a: unknown, b: unknown): boolean =>
  a === b || (Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, index) => item === b[index]));

function sameJob(a: WorkshopJob, b: WorkshopJob): boolean {
  const before = a as unknown as Row;
  const after = b as unknown as Row;
  return Object.keys({ ...before, ...after }).every((key) => same(before[key], after[key]));
}

/** `fresh`, with the current object for each job that is the same; the current list itself when nothing changed. */
export function keepSameJobs(current: WorkshopJob[], fresh: WorkshopJob[]): WorkshopJob[] {
  if (!current.length) return fresh;
  const before = new Map(current.map((job) => [job.id, job]));
  const next = fresh.map((job) => { const old = before.get(job.id); return old && sameJob(old, job) ? old : job; });
  return next.length === current.length && next.every((job, index) => job === current[index]) ? current : next;
}
