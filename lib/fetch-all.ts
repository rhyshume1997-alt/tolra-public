/**
 * BOUNDARY (module 7, shared data pagination): loads every row of a list past the API's 1,000-row cap (audit D10).
 * Inputs: page fetcher `(from, to) => { data, error }` and optional `{ pageSize, maxRows, concurrency }`.
 * Outputs: deduplicated rows in order plus `truncated` flag when `maxRows` is reached.
 * Must not change:
 * - Page 1 always probes the server first so a server cap smaller than `pageSize` falls back to sequential stepping.
 * - Once page 1 returns a full `pageSize`, subsequent pages fetch in parallel waves (default 4) to avoid serial round-trip waterfalls on large tables.
 * - Rows are deduplicated by `id` (or JSON fallback) and bounded by `maxRows` (never silent truncation).
 */
export const MAX_LIST_ROWS = 20_000;
const PAGE_SIZE = 1_000;
const DEFAULT_CONCURRENCY = 4;

type Page<T> = PromiseLike<{ data: T[] | null; error: unknown }>;

export async function fetchAll<T extends Record<string, unknown>>(
  page: (from: number, to: number) => Page<T>,
  options: { pageSize?: number; maxRows?: number; concurrency?: number } = {},
): Promise<{ rows: T[]; truncated: boolean }> {
  const pageSize = options.pageSize ?? PAGE_SIZE;
  const maxRows = options.maxRows ?? MAX_LIST_ROWS;
  const concurrency = Math.max(1, options.concurrency ?? DEFAULT_CONCURRENCY);
  const rows: T[] = [];
  const seen = new Set<unknown>();
  let offset = 0;

  const append = (data: T[]): boolean => {
    for (const row of data) {
      const key = row.id ?? JSON.stringify(row);
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push(row);
      if (rows.length >= maxRows) return true;
    }
    return false;
  };

  const first = await page(0, pageSize - 1);
  if (first.error) throw first.error;
  if (!first.data?.length) return { rows, truncated: false };
  if (append(first.data)) return { rows, truncated: true };
  offset += first.data.length;

  if (first.data.length === pageSize && concurrency > 1) {
    for (;;) {
      const remaining = maxRows - rows.length;
      if (remaining <= 0) return { rows, truncated: true };
      const waveCount = Math.min(concurrency, Math.max(1, Math.ceil(remaining / pageSize)));
      const starts = Array.from({ length: waveCount }, (_, i) => offset + i * pageSize);
      const results = await Promise.all(starts.map((start) => page(start, start + pageSize - 1)));
      let fellBackToSequential = false;
      for (let i = 0; i < results.length; i += 1) {
        const { data, error } = results[i];
        if (error) throw error;
        if (!data?.length) return { rows, truncated: false };
        if (append(data)) return { rows, truncated: true };
        if (data.length < pageSize) {
          offset = starts[i] + data.length;
          fellBackToSequential = true;
          break;
        }
        offset = starts[i] + data.length;
      }
      if (fellBackToSequential) break;
    }
  }

  for (;;) {
    const { data, error } = await page(offset, offset + pageSize - 1);
    if (error) throw error;
    if (!data?.length) return { rows, truncated: false };
    if (append(data)) return { rows, truncated: true };
    offset += data.length;
  }
}

export const truncationNotice = (count: number) =>
  `Showing the newest ${count.toLocaleString("en-GB")} records only. Older records exist but aren't listed here.`;
