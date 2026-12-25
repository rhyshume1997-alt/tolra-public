/**
 * BOUNDARY (module 7, Dashboard): how the dashboard asks for rows. Read only.
 * Inputs: one query, or a paged query, made with the signed-in person's own client.
 * Outputs: the rows or the count, or null when the read failed or was cut short (it is logged).
 * Must not change: a failure blanks only the figure behind it (a dash); it never throws and never gives 0 or an empty list.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { fetchAll } from "@/lib/fetch-all";

/* eslint-disable @typescript-eslint/no-explicit-any */
export type DashboardClient = Pick<SupabaseClient, "from">;
export type Result = { data: any[] | null; count: number | null };
/** What a figure nobody is shown gets in place of a read. */
export const NOT_READ: Result = { data: null, count: null };

/** Runs one query. A failure only blanks that one figure (shown as a dash), it never fakes a number. */
export async function q(query: PromiseLike<{ data: any; count?: number | null; error: unknown }>): Promise<Result> {
  try {
    const { data, count, error } = await query;
    if (error) throw error;
    return { data: Array.isArray(data) ? data : null, count: count ?? null };
  } catch (err) {
    console.error(err);
    return NOT_READ;
  }
}

/** Like q, for figures summed over many rows: reads every page (lib/fetch-all); a partial result blanks the figure. */
export async function qAll(page: (from: number, to: number) => PromiseLike<{ data: any; error: unknown }>): Promise<Result> {
  try {
    const { rows, truncated } = await fetchAll(page);
    return { data: truncated ? null : rows, count: null };
  } catch (err) {
    console.error(err);
    return NOT_READ;
  }
}

/** A count without the rows. */
export const head = (client: DashboardClient, table: string) => client.from(table).select("*", { count: "exact", head: true });
