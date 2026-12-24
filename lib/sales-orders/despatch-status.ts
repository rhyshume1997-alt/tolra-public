/**
 * BOUNDARY (module 3, Sales Orders): marking sales orders as despatched, and putting one back to open. Only the order's status changes.
 * Inputs: the signed-in person's own client and the orders' ids. Outputs: the ids the database confirmed (row security and the checks below can
 * leave an order out without an error), with what stopped a later part, if anything did; and the wording of the question and the result.
 * Must not change: an order is despatched only from DESPATCHABLE_STATUSES and put back only from despatched, and never one that has a job, whatever
 * the screen showed; it always goes back to open, never confirmed (the database would stamp a confirmation nobody made); only confirmed ids count.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { DESPATCHABLE_STATUSES } from "@/lib/sales-order-convert";

type Client = Pick<SupabaseClient, "from">;

/** How many ids go in one request (they travel in its address). */
export const DESPATCH_PART = 100;
/** How many references the question lists before "and 3 more". */
const REFS_LISTED = 10;

/** `failure`: what stopped a later part. The orders in `saved` stay despatched. Throws when the first part fails: nothing was saved. */
export async function despatchSalesOrders(client: Client, ids: readonly string[]): Promise<{ saved: string[]; failure: unknown }> {
  const saved: string[] = [];
  for (let start = 0; start < ids.length; start += DESPATCH_PART) {
    const { data, error } = await client.from("sales_orders").update({ status: "despatched" })
      .in("id", ids.slice(start, start + DESPATCH_PART)).in("status", [...DESPATCHABLE_STATUSES]).is("converted_to_job_id", null).select("id");
    if (error && !saved.length) throw error;
    if (error) return { saved, failure: error };
    saved.push(...(data ?? []).map((row) => String(row.id)));
  }
  return { saved, failure: null };
}

/** True when the order was put back; false when it is no longer a despatched order without a job. */
export async function reopenSalesOrder(client: Client, id: string): Promise<boolean> {
  const { data, error } = await client.from("sales_orders").update({ status: "open" })
    .eq("id", id).eq("status", "despatched").is("converted_to_job_id", null).select("id");
  if (error) throw error;
  return Boolean(data?.length);
}

/** "SO-1, SO-2 and 3 more". */
export function refsWords(refs: readonly string[]): string {
  const more = refs.length - REFS_LISTED;
  return `${refs.slice(0, REFS_LISTED).join(", ")}${more > 0 ? ` and ${more} more` : ""}`;
}

export const despatchTitle = (refs: readonly string[]): string =>
  (refs.length === 1 ? `Mark ${refs[0]} as despatched?` : `Mark ${refs.length} sales orders as despatched?`);

/** What to say when not every order was saved: how many were, and which ones weren't. */
export function despatchShortfall(savedCount: number, missed: readonly string[], failed: boolean): string {
  const why = failed ? "the save stopped part way" : `${missed.length === 1 ? "it was" : "they were"} cancelled, closed or changed since you opened the list`;
  if (!savedCount) return `${refsWords(missed)} ${missed.length === 1 ? "wasn't" : "weren't"} marked as despatched, because ${why}. Refresh and check.`;
  return `${savedCount} marked as despatched. ${missed.length} ${missed.length === 1 ? "wasn't" : "weren't"}, because ${why}: ${refsWords(missed)}. Refresh and check.`;
}
