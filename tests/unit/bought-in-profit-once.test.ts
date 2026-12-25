// @vitest-environment jsdom
/**
 * BOUNDARY (module 3, Quotes): the "Bought in" and "Profit" line of an opened quote, over a stand-in database.
 * Inputs: the quote, its lines as they arrive, and what the database answers. Output: pass / fail only.
 * Must not change: it proves that the line is worked out from one set of reads however often the page redraws, waits for the lines, and never
 * turns a failed read into a figure.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ reads: [] as string[], fails: "", allowed: true, rows: {} as Record<string, Record<string, unknown>[]> }));
vi.mock("@/lib/supabase", () => {
  const from = (table: string) => {
    const answer = async () => {
      db.reads.push(table);
      if (db.fails === table) return { data: null, error: { message: "boom" } };
      return { data: table === "purchase_orders" ? [{ id: "p1", po_ref: "PO-0001", status: "sent", total_value: 30, linked_net: 30 }] : db.rows[table] ?? [], error: null };
    };
    const builder: Record<string, unknown> = new Proxy({}, { get: (_t, key: string) => (key === "then" ? (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => answer().then(ok, bad) : () => builder) });
    return builder;
  };
  return { supabase: { from, rpc: async (name: string) => { db.reads.push(name); return { data: db.allowed, error: null }; } }, isSupabaseConfigured: true };
});
vi.mock("@/lib/db-features", async (original) => ({ ...(await original<object>()), databaseHas124: async () => true }));
vi.mock("@/lib/use-user", () => ({ useUser: () => ({ activeRole: "office" }) }));

import { BoughtInProfit } from "@/components/bought-in-profit";

let root: Root;
let host: HTMLElement;
type Lines = Parameters<typeof BoughtInProfit>[0]["quoteLines"];
const draw = async (id: string, quoteLines: Lines, linesFailed = false) => {
  await act(async () => root.render(createElement(BoughtInProfit, { kind: "quote", id, quoteLines, linesFailed })));
  await act(async () => { await new Promise((done) => setTimeout(done, 10)); });
};
const profit = () => host.querySelector<HTMLElement>("[data-testid='profit']");
const lines = () => [{ quantity: 2, unitPrice: 50 }] as unknown as Lines;

beforeEach(() => { Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true }); Object.assign(db, { reads: [], fails: "", allowed: true, rows: {} }); host = document.body.appendChild(document.createElement("div")); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ""; });

describe("the profit line of an opened quote", () => {
  it("waits for the lines, then shows the figure, from one set of reads however often the page redraws", async () => {
    await draw("q1", undefined);
    expect(profit()).toBeNull();
    const asked = [...db.reads];
    expect(asked.filter((read) => read === "purchase_orders")).toHaveLength(1);
    await draw("q1", lines());
    expect(profit()!.dataset.state).toBe("estimate");
    expect(profit()!.textContent).toContain("£70.00");
    await draw("q1", lines());
    expect(db.reads).toEqual(asked);
    expect(db.reads).not.toContain("quote_line_items");
  });

  it("lines or orders that couldn't be read: unavailable, with no number", async () => {
    await draw("q1", undefined, true);
    expect(profit()!.dataset.state).toBe("unavailable");
    expect(profit()!.textContent).not.toContain("£");
    db.fails = "purchase_orders";
    await draw("q2", lines());
    expect(profit()!.dataset.state).toBe("unavailable");
    expect(profit()!.textContent).not.toContain("£");
  });
});

describe("the profit line of an opened job", () => {
  const job = async () => {
    await act(async () => root.render(createElement(BoughtInProfit, { kind: "job", id: "j1" })));
    await act(async () => { await new Promise((done) => setTimeout(done, 10)); });
  };

  it("asks for the orders, the invoices and the quote's lines together once the job is read; the figure is the same", async () => {
    db.rows = { jobs: [{ quote_id: "q1", status: "open", finished_at: null }], invoices: [{ id: "i1", status: "sent", subtotal: 100 }], credit_notes: [{ invoice_id: "i1", status: "issued", subtotal: 10 }], quote_line_items: [{ quantity: 2, unit_price: 50, declined: false }] };
    await job();
    const own = db.reads.slice(db.reads.indexOf("jobs"));
    expect(own.slice(0, 5)).toEqual(["jobs", "purchase_orders", "invoices", "quote_line_items", "credit_notes"]);
    expect(profit()!.dataset.state).toBe("actual");
    expect(profit()!.textContent).toContain("£60.00"); // 100 invoiced, less 10 credited, less 30 bought in
  });

  it.each(["invoices", "credit_notes", "purchase_orders"])("%s that couldn't be read: unavailable, with no number", async (table) => {
    db.rows = { jobs: [{ quote_id: "q1", status: "open", finished_at: null }], invoices: [{ id: "i1", status: "sent", subtotal: 100 }] };
    db.fails = table;
    await job();
    expect(profit()!.dataset.state).toBe("unavailable");
    expect(profit()!.textContent).not.toContain("£");
  });
});
