/**
 * BOUNDARY (module 3, RFQ): every row of a read, answered the way a single request is: `{ data, error }`.
 * Inputs: the paged read (it must be in a fixed order). Outputs: all the rows, or the error; never part of them.
 * Must not change: an RFQ's quote or e-mail is never left out because the company has more than the API gives in one answer (lib/fetch-all.ts);
 * the caller decides what a failed read means.
 */
import { fetchAll } from "@/lib/fetch-all";

export async function everyRow<T extends Record<string, unknown>>(page: Parameters<typeof fetchAll<T>>[0]): Promise<{ data: T[] | null; error: unknown }> {
  try {
    return { data: (await fetchAll<T>(page, { maxRows: Number.MAX_SAFE_INTEGER })).rows, error: null };
  } catch (error) {
    return { data: null, error };
  }
}
