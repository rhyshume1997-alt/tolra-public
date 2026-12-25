/**
 * BOUNDARY (module 2, Jobs): reading the Job Board's rows, and keeping the rows that did not change.
 * Inputs: the database client; the jobs on the board and the jobs just read. Outputs: every row with only the columns the board uses (`onFirst`: the
 * newest FIRST_LOOK_ROWS while the rest is on its way; `newestBoardJobRows`: only the newest 1,000), and the fresh list in which a job that is the same as before is the same object.
 * Must not change:
 * - JOB_BOARD_COLUMNS covers lib/jobs/row-to-job.ts and everything that reads the device's "jobs" copy (row-to-job again, and the two places
 *   that put a queued change on it by id): a column rowToJob starts to use is added here first;
 * - no money column is read: the board shows none;
 * - the board's order is newest first, so a first look is always the top of the list that follows it, never other jobs;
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

/** The most rows of one answer, so of the first look at a long list. */
export const FIRST_BOARD_ROWS = 1_000;

/** Asked for first when the board has nothing to show: a page of cards, a tenth of the first 1,000 in size. A company with fewer jobs is asked for once. */
export const FIRST_LOOK_ROWS = 100;

/** `onFirst`, `expect` and `firstPage`: lib/fetch-all. `signal` stops the read when nobody will use it. */
export type BoardRowsRead = { onFirst?: (rows: Row[]) => void; expect?: number; firstPage?: number; signal?: AbortSignal; maxRows?: number };

export async function fetchBoardJobRows(client: Pick<SupabaseClient, "from">, { signal, ...paging }: BoardRowsRead = {}): Promise<{ rows: Row[]; truncated: boolean }> {
  const read = (columns: string) => fetchAll<Row>((from, to) => {
    const page = client.from("jobs").select(columns).order("created_at", { ascending: false }).order("id").range(from, to);
    return (signal ? page.abortSignal(signal) : page) as unknown as PromiseLike<{ data: Row[] | null; error: unknown }>;
  }, paging);
  try {
    return await read(JOB_BOARD_COLUMNS);
  } catch (error) {
    if (!missingDbObject(error as { code?: string; message?: string })) throw error;
    return await read("*");
  }
}

/** The newest FIRST_BOARD_ROWS jobs; `part`: there may be more. */
export async function newestBoardJobRows(client: Pick<SupabaseClient, "from">, signal?: AbortSignal): Promise<{ rows: Row[]; part: boolean }> {
  const { rows, truncated } = await fetchBoardJobRows(client, { signal, maxRows: FIRST_BOARD_ROWS });
  return { rows, part: truncated };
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
