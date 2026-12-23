/**
 * BOUNDARY (module 7, shared data pagination): loads every row of a list past the API's 1,000-row cap (audit D10).
 * Inputs: page fetcher `(from, to) => { data, error }` and optional `{ pageSize, maxRows, concurrency }`.
 * Outputs: deduplicated rows in order plus `truncated` flag when `maxRows` is reached.
 * Must not change:
 * - Page 1 always probes the server first so a server cap smaller than `pageSize` falls back to sequential stepping.
 * - Once page 1 returns a full `pageSize`, subsequent pages fetch in parallel waves (default 4) to avoid serial round-trip waterfalls on large tables.
 * - Pages of one wave can be read at different moments, so each one starts ON the last row of the page before it. If that
 *   shared row doesn't match, a record was added or removed in between: the page is thrown away and the rest is read one page
 *   at a time. Without this check a record created while loading makes an existing row vanish (tests/db/volume.test.ts).
 *   The first page of a wave needs no shared row: it is only asked for once everything before it has been read.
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

  const keyOf = (row: T): unknown => row.id ?? JSON.stringify(row);
  const append = (data: T[]): boolean => {
    for (const row of data) {
      const key = keyOf(row);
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

  if (first.data.length === pageSize && pageSize > 1 && concurrency > 1) {
    const step = pageSize - 1; // pages of a wave overlap by one row
    let inStep = true;
    while (inStep) {
      const waveCount = Math.min(concurrency, Math.ceil((maxRows - rows.length) / step));
      const starts = Array.from({ length: waveCount }, (_, i) => offset + i * step);
      const results = await Promise.all(starts.map((start) => page(start, start + pageSize - 1)));
      let lastKey: unknown;
      for (let i = 0; i < results.length; i += 1) {
        const { data, error } = results[i];
        if (error) throw error;
        if (!data?.length || (i > 0 && keyOf(data[0]) !== lastKey)) { inStep = false; break; }
        if (append(data)) return { rows, truncated: true };
        lastKey = keyOf(data[data.length - 1]);
        offset = starts[i] + data.length;
        if (data.length < pageSize) { inStep = false; break; }
      }
    }
  }

  // One page at a time: small server caps, the end of the list, and any list that changed while the pages above were read.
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
