/**
 * BOUNDARY (Reports, Revenue): lib/reports/revenue/load-revenue.ts. Inputs: a fake client over made-up rows whose answers can be held
 * back. Output: pass/fail: the lists that don't depend on one another are read side by side, a few parts at a time, and hold the same
 * rows in the same order as reading them part after part; the 20,000-row cap and a failed read keep their meaning.
 * Must not change: never weaken these to make a change pass. No network, no Supabase.
 */
import { describe, expect, it } from "vitest";

import { MAX_LIST_ROWS } from "@/lib/fetch-all";
import { loadRevenue } from "@/lib/reports/revenue/load-revenue";

type Row = Record<string, unknown>;
const RANGE = { from: "2026-01-01", to: "2026-12-31" };

function fake(tables: Record<string, Row[]>, options: { hold?: (name: string) => Promise<void> | void; failing?: (name: string, ids: string[]) => boolean } = {}) {
  const asked: Array<{ name: string; ids: string[] }> = [];
  const running = new Map<string, number>();
  const most = new Map<string, number>();
  const db = {
    from: (table: string) => {
      let parent: string | null = null;
      let ids: string[] = [];
      const query: Record<string, unknown> = {};
      for (const op of ["select", "or", "eq", "gte", "lt", "order"]) query[op] = () => query;
      query.in = (column: string, chunk: string[]) => { parent = column; ids = chunk; return query; };
      query.range = async (from: number, to: number) => {
        const name = parent ? `${table} by ${parent}` : table;
        if (from === 0) asked.push({ name, ids });
        const now = (running.get(name) ?? 0) + 1;
        running.set(name, now);
        most.set(name, Math.max(most.get(name) ?? 0, now));
        await options.hold?.(name);
        await new Promise((done) => setTimeout(done, 0));
        running.set(name, running.get(name)! - 1);
        if (options.failing?.(name, ids)) return { data: null, error: { message: "boom" } };
        const wanted = new Set(ids);
        return { data: tables[table].filter((row) => !parent || wanted.has(String(row[parent]))).slice(from, to + 1), error: null };
      };
      return query;
    },
  };
  return { db: db as unknown as Parameters<typeof loadRevenue>[0], asked, most };
}

const count = (n: number, make: (i: number) => Row) => Array.from({ length: n }, (_, i) => make(i));
const tables = (invoices = 730, linesEach = 2) => ({
  invoices: count(invoices, (i) => ({ id: `i${i}`, customer: `Customer ${i % 7}` })),
  credit_notes: count(3, (i) => ({ id: `c${i}` })),
  invoice_payments: count(250, (i) => ({ id: `p${i}`, amount: i, invoice_id: `i${i}` })),
  invoice_line_items: count(invoices * linesEach, (i) => ({ id: `l${i}`, invoice_id: `i${Math.floor(i / linesEach)}`, sales_order_line_id: i % 3 ? `o${i % 210}` : null })),
  sales_order_lines: count(210, (i) => ({ id: `o${i}`, part_number: `P-${i}` })),
  quotes: count(120, (i) => ({ id: `q${i}` })),
  quote_line_items: count(240, (i) => ({ id: `ql${i}`, quote_id: `q${i % 120}` })),
});
/** Part after part, a hundred ids each, in the order of the ids: how the list is defined. */
const inOrder = (rows: Row[], parent: string, ids: string[]) => {
  const out: Row[] = [];
  for (let at = 0; at < ids.length; at += 100) { const part = new Set(ids.slice(at, at + 100)); out.push(...rows.filter((row) => part.has(String(row[parent])))); }
  return out;
};

describe("loadRevenue", () => {
  it("every list has the same rows in the same order as reading its parts one after another, three parts at most at once", async () => {
    const all = tables();
    const { db, most, asked } = fake(all);
    const data = await loadRevenue(db, RANGE);
    const lines = inOrder(all.invoice_line_items, "invoice_id", all.invoices.map((row) => String(row.id)));
    const ok = (rows: Row[]) => ({ rows, truncated: false });
    expect(data).toEqual({
      invoices: ok(all.invoices), credits: ok(all.credit_notes), payments: ok(all.invoice_payments), quotes: ok(all.quotes),
      paymentInvoices: ok(all.invoices.slice(0, 250)),
      invoiceLines: ok(lines),
      orderLines: ok(inOrder(all.sales_order_lines, "id", [...new Set(lines.map((row) => row.sales_order_line_id).filter(Boolean).map(String))])),
      quoteLines: ok(inOrder(all.quote_line_items, "quote_id", all.quotes.map((row) => String(row.id)))),
    });
    expect(most.get("invoice_line_items by invoice_id")).toBe(3);
    expect(asked.every(({ ids }) => ids.length <= 100)).toBe(true);
  });

  it("no list waits for one it doesn't need", async () => {
    let letGo = () => {};
    const slow = new Promise<void>((go) => { letGo = go; });
    // Payments are slow: only the invoices of those payments wait for them.
    const { db, asked } = fake(tables(10), { hold: (name) => (name === "invoice_payments" ? slow : undefined) });
    const all = loadRevenue(db, RANGE);
    await new Promise((done) => setTimeout(done, 40));
    expect([...new Set(asked.map(({ name }) => name))].sort()).toEqual(["credit_notes", "invoice_line_items by invoice_id", "invoice_payments", "invoices", "quote_line_items by quote_id", "quotes", "sales_order_lines by id"]);
    letGo();
    expect((await all).paymentInvoices).toMatchObject({ truncated: false });
    expect(asked.map(({ name }) => name)).toContain("invoices by id");
  });

  it("a list past 20,000 rows is cut at exactly that many, in order, and marked", async () => {
    const all = tables(400, 60); // 24,000 lines: 6,000 a part, so the cap falls inside the fourth part, in the second wave
    const { db } = fake(all);
    const { invoiceLines } = await loadRevenue(db, RANGE);
    if (!("rows" in invoiceLines)) throw new Error("not read");
    expect(invoiceLines.truncated).toBe(true);
    expect(invoiceLines.rows).toHaveLength(MAX_LIST_ROWS);
    expect(invoiceLines.rows).toEqual(all.invoice_line_items.slice(0, MAX_LIST_ROWS));

    const wide = tables(200, 150); // 30,000 lines: the cap falls inside the second part of the first wave
    const cut = (await loadRevenue(fake(wide).db, RANGE)).invoiceLines;
    expect(cut).toEqual({ truncated: true, rows: wide.invoice_line_items.slice(0, MAX_LIST_ROWS) });
  });

  it("a part that fails fails its list and what depends on it, and no other", async () => {
    const { db } = fake(tables(), { failing: (name, ids) => name.startsWith("invoice_line_items") && ids.includes("i650") });
    const data = await loadRevenue(db, RANGE);
    expect([data.invoiceLines, data.orderLines]).toEqual([{ failed: true }, { failed: true }]);
    for (const read of [data.invoices, data.credits, data.payments, data.paymentInvoices, data.quotes, data.quoteLines]) expect(read).toHaveProperty("rows");
  });

  it("a hidden family is not asked for at all", async () => {
    const { db, asked } = fake(tables(10));
    const data = await loadRevenue(db, RANGE, { invoices: false, quotes: true });
    expect([...new Set(asked.map(({ name }) => name))].sort()).toEqual(["quote_line_items by quote_id", "quotes"]);
    for (const read of [data.invoices, data.credits, data.payments, data.paymentInvoices, data.invoiceLines, data.orderLines]) expect(read).toEqual({ failed: true });
  });
});
