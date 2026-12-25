/**
 * BOUNDARY (shared data reading): reads the rows a list of ids points at, when the list can be longer than one request's address holds.
 * Inputs: the ids (a repeated one is asked for once) and one read, given at most 100 of them. That read must not be able to answer with
 * more than 1,000 rows for 100 ids: page it with lib/fetch-all when it could.
 * Outputs: one answer with the shape a single request has, every group's rows in the order of the ids. The database orders the rows within
 * a group only, so a caller that needs its own order sorts them itself.
 * Must not change: an address over about 8 KB (more than about 200 ids) is refused and tried again for seconds, so no request holds more
 * than 100 ids, and at most 4 are on their way at once. One group that fails is the answer's failure: rows that are only part of the list
 * are never handed over. Reads only: a write split like this could be left half done.
 */
import { inWaves } from "@/lib/reports/in-waves";

export const IDS_PER_REQUEST = 100;
const TOGETHER = 4;

type Answer<T, E> = { data: T[] | null; error: E | null };

export async function readByIds<T, E>(ids: readonly string[], read: (group: string[]) => PromiseLike<Answer<T, E>>): Promise<{ data: T[]; error: null } | { data: null; error: E }> {
  const rows: T[] = [];
  for await (const answers of inWaves([...new Set(ids)], async (group) => read(group), { size: IDS_PER_REQUEST, together: TOGETHER })) {
    for (const { data, error } of answers) {
      if (error) return { data: null, error };
      rows.push(...(data ?? []));
    }
  }
  return { data: rows, error: null };
}
