/**
 * BOUNDARY (module 7, shared data pagination): loads every row of a list past the API's 1,000-row cap (audit D10).
 * Inputs: page fetcher `(from, to) => { data, error }` and optional `{ pageSize, maxRows, concurrency, untilEmpty, onFirst, expect, firstPage }`.
 * `onFirst`: called once with page 1's rows, only when more may follow: a part of the list, to look at. `expect`: about how many rows there are (the
 * copy from the last visit): the pages up to there are asked for together with page 1. A wrong guess costs a request, never a row.
 * `firstPage`: page 1 is only this long, so that `onFirst` has something to show sooner; the pages after it are `pageSize` long. Not together with `expect`.
 * The fetcher's answer may carry `count`, the number of all rows (`countIfUnsure`). It is only used to know that page 1 was everything.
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
 *   The first page of a wave needs no shared row: it is only asked for once everything before it has been read. Pages asked for together with
 *   page 1 (`expect`) all have one, and are thrown away when page 1 isn't a full page.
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

type Page<T> = PromiseLike<{ data: T[] | null; error: unknown; count?: number | null }>;

/**
 * For a page fetcher, as the second argument of its `select`: on page 1, while no answer in this tab has shown yet that the server gives a full page,
 * the number of all rows is asked for with it. A list that is complete with page 1 then says so itself, instead of by one more (empty) answer.
 */
export const countIfUnsure = (from: number): { count: "exact" } | undefined => (from === 0 && mostAnswered < PAGE_SIZE ? { count: "exact" } : undefined);

export async function fetchAll<T extends Record<string, unknown>>(
  page: (from: number, to: number) => Page<T>,
  options: { pageSize?: number; maxRows?: number; concurrency?: number; untilEmpty?: boolean; onFirst?: (rows: T[]) => void; expect?: number; firstPage?: number } = {},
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

  const step = pageSize - 1; // pages asked for together overlap by one row
  const early = concurrency > 1 && step > 0 ? Math.min(concurrency, Math.ceil((Math.min(options.expect ?? 0, maxRows) - pageSize) / step)) : 0;
  const firstSize = early > 0 ? pageSize : Math.min(options.firstPage ?? pageSize, pageSize);
  const asked = Array.from({ length: Math.max(0, early) + 1 }, (_, i) => Promise.resolve(page(i * step, i * step + (i ? pageSize : firstSize) - 1)));
  for (const answer of asked) answer.catch(() => {}); // the one that is waited for says it
  const first = await asked[0];
  if (first.error) throw first.error;
  if (!first.data?.length) return { rows, truncated: false };
  if (first.data.length >= PAGE_SIZE) mostAnswered = Math.max(mostAnswered, first.data.length);
  if (append(first.data)) return { rows, truncated: true };
  const got = first.data.length;
  /** The server is known to give more than `count` rows at once, or doesn't cut at such a number: a page this short is the end of the list. */
  const isEnd = (count: number) => !options.untilEmpty && (count < mostAnswered || (count < SURE_ROWS && count % CAP_STEP !== 0));
  if (got < firstSize && (isEnd(got) || (!options.untilEmpty && typeof first.count === "number" && got >= first.count))) return { rows, truncated: false };
  offset += first.data.length;
  options.onFirst?.([...rows]);

  if (got === firstSize && pageSize > 1 && concurrency > 1) {
    let inStep = true;
    let lastKey: unknown = keyOf(first.data[first.data.length - 1]);
    let wave = asked.slice(1).map((answer, i) => ({ start: (i + 1) * step, answer }));
    let shares = wave.length > 0; // the wave's first page starts on the last row read
    while (inStep) {
      if (!wave.length) {
        const waveCount = Math.min(concurrency, Math.ceil((maxRows - rows.length) / step));
        const from = offset;
        shares = false;
        wave = Array.from({ length: waveCount }, (_, i) => ({ start: from + i * step, answer: Promise.resolve(page(from + i * step, from + i * step + pageSize - 1)) }));
      }
      // Taken in order, each as soon as it is in: the page that turns out to be the last one doesn't wait for the empty ones after it.
      for (const { answer } of wave) answer.catch(() => {});
      for (let i = 0; i < wave.length; i += 1) {
        const { data, error } = await wave[i].answer;
        if (error) throw error;
        if (!data?.length || ((shares || i > 0) && keyOf(data[0]) !== lastKey)) { inStep = false; break; }
        if (append(data)) return { rows, truncated: true };
        lastKey = keyOf(data[data.length - 1]);
        offset = wave[i].start + data.length;
        if (data.length >= PAGE_SIZE) mostAnswered = Math.max(mostAnswered, data.length);
        // Page 1 was a full page, so the server doesn't cut at less: a short page is the end of the list. (A shorter page 1 shows only that much.)
        if (data.length < got || (data.length < pageSize && (firstSize === pageSize || isEnd(data.length)))) return { rows, truncated: false };
        if (data.length < pageSize) { inStep = false; break; }
      }
      wave = [];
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
