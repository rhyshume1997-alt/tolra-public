/**
 * BOUNDARY (module 3, Sales Orders): the number and state of the jobs that orders were converted to, read by job id.
 * Inputs: the database (read only) and the order rows. Outputs: what was found, by job id.
 * Must not change: the ids go in groups of JOBS_AT_ONCE side by side, so a long list of orders is never one address too long to send. A group that
 * can't be read is logged and its jobs are left out: an order whose job is not here shows "Linked" and is treated as one whose job isn't known
 * (lib/jobs/cancel-order.ts), never as one without a job.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { type OrderJobState, orderJobState } from "@/lib/jobs/cancel-order";
import { type SalesOrder, toSalesOrder } from "@/lib/sales-orders/sales-order-row";

export const JOBS_AT_ONCE = 100;

export type OrderJobs = ReadonlyMap<string, { jobNo: string; state: OrderJobState }>;
type OrderRow = Record<string, unknown>;

/** The jobs these orders were converted to, each once. */
export const orderJobIds = (rows: readonly OrderRow[]): string[] => [...new Set(rows.map((row) => row.converted_to_job_id).filter(Boolean).map(String))];

export async function readOrderJobs(db: Pick<SupabaseClient, "from">, ids: readonly string[]): Promise<OrderJobs> {
  const groups = Array.from({ length: Math.ceil(ids.length / JOBS_AT_ONCE) }, (_, i) => ids.slice(i * JOBS_AT_ONCE, (i + 1) * JOBS_AT_ONCE));
  const found = new Map<string, { jobNo: string; state: OrderJobState }>();
  await Promise.all(groups.map(async (group) => {
    const { data, error } = await db.from("jobs").select("id, job_no, status, stage, finished_at, inspected_at").in("id", group);
    if (error) console.error(error);
    for (const job of data ?? []) found.set(String(job.id), { jobNo: String(job.job_no || ""), state: orderJobState(job) });
  }));
  return found;
}

/** The list's own rows. Without `jobs` a converted order shows "Linked": only for a list that can't be used yet. */
export const ordersWithJobs = (rows: readonly OrderRow[], jobs?: OrderJobs): SalesOrder[] => rows.map((row) => {
  const job = jobs?.get(String(row.converted_to_job_id));
  return toSalesOrder(row, job?.jobNo, job?.state);
});
