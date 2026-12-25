/**
 * BOUNDARY (module 7, shared data pagination): loads every row of a list past the API's 1,000-row cap (audit D10).
 * Inputs: page fetcher `(from, to) => { data, error }` and optional `{ pageSize, maxRows, concurrency, untilEmpty }`.
 * Outputs: deduplicated rows in order plus `truncated` flag when `maxRows` is reached.
 * Must not change:
 * - Page 1 always probes the server first so a server cap smaller than `pageSize` falls back to sequential stepping.
 * - A short page is taken as the end only when it can't be a server cap cutting it: under SURE_ROWS on page 1 (every server this app runs
 *   on answers with at least that many) and not a round number (a server's cap is one: 100, 250, 1,000), or any short page once a
 *   full page has been answered. Otherwise the next page is asked for.
 * - `untilEmpty` never takes a short page as the end, whatever the server's cap: every read a send is checked against uses it.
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
/** The hosted cap is 1,000 rows an answer (supabase/config.toml max_rows; tests/unit/fetch-all.test.ts checks it stays above this). */
export const SURE_ROWS = 400;
/** A count that is a multiple of this could be a server's cap, so the next page is asked for. */
const CAP_STEP = 50;
/** The most rows one answer has held in this tab: the server's cap is at least this. */
let mostAnswered = 0;

type Page<T> = PromiseLike<{ data: T[] | null; error: unknown }>;

export async function fetchAll<T extends Record<string, unknown>>(
  page: (from: number, to: number) => Page<T>,
  options: { pageSize?: number; maxRows?: number; concurrency?: number; untilEmpty?: boolean } = {},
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
  if (first.data.length >= PAGE_SIZE) mostAnswered = Math.max(mostAnswered, first.data.length);
  const got = first.data.length;
  if (!options.untilEmpty && got < pageSize && (got < mostAnswered || (got < SURE_ROWS && got % CAP_STEP !== 0))) return { rows, truncated: false };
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
        // Page 1 was a full page, so the server doesn't cut at less: a short page is the end of the list.
        if (data.length < pageSize) return { rows, truncated: false };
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
