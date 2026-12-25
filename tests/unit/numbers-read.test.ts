/**
 * BOUNDARY (Numbers): how many times the page's read asks the database (lib/numbers-read.ts).
 * Inputs: the real read over a stand-in database that answers page by page, with the number of all rows when it is asked for, and at most `cap` rows
 * at once. Output: pass/fail: a list that is complete with its first page is not asked for again; every row still comes, also when the server cuts short.
 * Must not change: each case starts as a new tab does, with no answer seen yet. No network, no Supabase.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const LISTS = ["invoices", "credit_notes", "invoice_payments", "machines", "machine_runs"];
const table = (name: string, n: number) => Array.from({ length: n }, (_, i) => ({ id: `${name}-${String(i).padStart(5, "0")}` }));

function database(rows: Record<string, unknown[]>, cap = 1_000) {
  const asked: Array<[string, number]> = [];
  const from = (name: string) => {
    let [start, end, counted] = [0, 0, false];
    const query: Record<string, unknown> = {};
    for (const op of ["order", "or", "eq", "gte", "lt"]) query[op] = () => query;
    query.select = (_columns: string, options?: { count?: string }) => { counted = options?.count === "exact"; return query; };
    query.range = (first: number, last: number) => { [start, end] = [first, last]; return query; };
    query.then = (done: (value: unknown) => unknown) => {
      asked.push([name, start]);
      const all = rows[name] ?? [];
      return Promise.resolve({ data: all.slice(start, Math.min(end + 1, start + cap)), error: null, count: counted ? all.length : null }).then(done);
    };
    return query;
  };
  return { asked, client: { from } as never };
}

describe("the reads of Business Finances", () => {
  let loadNumbers: typeof import("@/lib/numbers-read").loadNumbers;
  beforeEach(async () => { vi.resetModules(); ({ loadNumbers } = await import("@/lib/numbers-read")); });

  it.each(LISTS)("500 rows of %s are complete with the first answer: no further request", async (name) => {
    const rows = { [name]: table(name, 500) };
    const db = database(rows);
    const read = await loadNumbers(db.client, 6);
    expect(db.asked).toEqual(LISTS.map((one) => [one, 0]));
    expect(Object.values(read).filter((one) => "rows" in one && one.rows.length)).toEqual([{ rows: rows[name] }]);
  });

  it("500 runs where more were expected: only the second page asked for beside the first, and nothing after them", async () => {
    const rows = { machine_runs: table("run", 500) };
    const db = database(rows);
    const read = await loadNumbers(db.client, 6, new Date(), 1_500);
    expect(db.asked).toEqual([...LISTS.map((one) => [one, 0]), ["machine_runs", 999]]);
    expect(read.runs).toEqual({ rows: rows.machine_runs });
  });

  it("a server that answers with fewer rows than there are is still read to the end", async () => {
    const rows = { invoice_payments: table("payment", 1_250), machine_runs: table("run", 900) };
    const read = await loadNumbers(database(rows, 400).client, 6, new Date(), 1_500);
    expect([read.payments, read.runs]).toEqual([{ rows: rows.invoice_payments }, { rows: rows.machine_runs }]);
  });
});
