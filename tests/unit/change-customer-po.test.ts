/**
 * BOUNDARY (module 3, Sales Orders). Inputs: lib/sales-orders/change-customer-po.ts and save-order-edit.ts over small in-memory tables that filter as
 * the database does. Output: pass / fail. Proves: which database function changes the number, which draft invoices follow it, what a person is told, and
 * that Edit never overwrites an order somebody else changed or wipes notes nobody saw.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

import { sameAsListed } from "@/lib/sales-orders/ack-bundle";
import { changeCustomerPo, holdsNumber, linesHoldNumber } from "@/lib/sales-orders/change-customer-po";
import { dateAndNotesChange, saveOrderEdit } from "@/lib/sales-orders/save-order-edit";
import { toSalesOrder } from "@/lib/sales-orders/sales-order-row";

type Row = Record<string, unknown>;
type Tables = Record<string, Row[]>;

function database(tables: Tables, rpc: (name: string, args: Row) => unknown = () => null, fails: string[] = []) {
  const calls: string[] = [];
  const from = (table: string) => {
    let change: Row | null = null;
    let one = false;
    const tests: Array<(row: Row) => boolean> = [];
    const run = async () => {
      if (fails.includes(`${table} ${change ? "write" : "read"}`)) return { data: null, error: { message: "boom" } };
      const hit = (tables[table] ?? []).filter((row) => tests.every((test) => test(row)));
      const data = structuredClone(hit);
      if (change) for (const row of hit) Object.assign(row, change);
      return { data: one ? data[0] ?? null : data, error: null };
    };
    const q: Record<string, unknown> = {
      select: () => q, limit: () => q, order: () => q,
      update: (values: Row) => { change = values; return q; },
      eq: (column: string, value: unknown) => { tests.push((row) => row[column] === value); return q; },
      in: (column: string, values: unknown[]) => { tests.push((row) => values.includes(row[column])); return q; },
      not: (column: string) => { tests.push((row) => row[column] != null); return q; },
      maybeSingle: () => { one = true; return q; },
      then: (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => run().then(ok, bad),
    };
    return q;
  };
  const client = { from, rpc: async (name: string, args: Row) => { calls.push(`${name} ${JSON.stringify(args)}`); const answer = rpc(name, args) as Row; return answer && "code" in answer ? { data: null, error: answer } : { data: answer, error: null }; } };
  return { calls, client: client as unknown as SupabaseClient };
}

const listed = { id: "so1", ref: "PO-WRONG", customerPo: "PO-WRONG" };
const savedOrder = (over: Row = {}): Row => ({ id: "so1", customer_po: "PO-WRONG", quote_id: null, ...over });
const answer = (over: Row = {}): Row => ({ changed: true, so_number: "PO-RIGHT", customer_po: "PO-RIGHT", job_id: "j1", job_no: "J-0001", job_updated: true, ...over });

describe("changeCustomerPo", () => {
  it("a hand-typed order: its own function, then only this order's drafts that still have the old number", async () => {
    const tables: Tables = {
      sales_orders: [savedOrder()],
      delivery_notes: [
        { id: "n1", sales_order_id: "so1", invoice_id: "byNote" }, { id: "n2", sales_order_id: "so1", invoice_id: "shared" }, { id: "n3", sales_order_id: "so2", invoice_id: "shared" },
        { id: "n4", sales_order_id: "so1", invoice_id: "withLoose" }, { id: "n5", sales_order_id: null, invoice_id: "withLoose" }, { id: "n6", sales_order_id: "so1", invoice_id: null },
      ],
      invoices: [
        { id: "byJob", job_id: "j1", status: "draft", customer_po: "PO-WRONG" }, { id: "issued", job_id: "j1", status: "sent", customer_po: "PO-WRONG" },
        { id: "typed", job_id: "j1", status: "draft", customer_po: "OTHER" }, { id: "byNote", job_id: null, status: "draft", customer_po: "PO-WRONG" },
        { id: "shared", job_id: null, status: "draft", customer_po: "PO-WRONG" }, { id: "withLoose", job_id: null, status: "draft", customer_po: "PO-WRONG" },
        { id: "samePo", job_id: "j9", status: "draft", customer_po: "PO-WRONG" },
      ],
    };
    const { client, calls } = database(tables, () => answer());
    const result = await changeCustomerPo(client, listed, "  PO-RIGHT ", true);
    expect(calls).toEqual(['set_sales_order_customer_po {"p_order":"so1","p_customer_po":"PO-RIGHT"}']);
    expect(tables.invoices.filter((row) => row.customer_po === "PO-RIGHT").map((row) => row.id)).toEqual(["byJob", "byNote"]);
    expect(result).toEqual({ changed: true, now: { ref: "PO-RIGHT", customerPo: "PO-RIGHT", soNumber: "PO-RIGHT" }, said: "Customer PO on this order is now PO-RIGHT, and on job J-0001 and 2 draft invoices.", warnings: [] });
  });

  it("an order from a quote is changed through its quote; a refusal there changes nothing and is shown", async () => {
    const tables = () => ({ sales_orders: [savedOrder({ quote_id: "q1" })] });
    const good = database(tables(), () => answer({ so_number: "SO-0004", draft_invoices: 1 }));
    expect(await changeCustomerPo(good.client, listed, "PO-RIGHT", true)).toMatchObject({ now: { ref: "PO-RIGHT", soNumber: "SO-0004" }, said: "Customer PO on this order is now PO-RIGHT, and on its quote, job J-0001 and 1 draft invoice." });
    expect(good.calls).toEqual(['set_quote_customer_po {"p_quote":"q1","p_customer_po":"PO-RIGHT"}']);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const bad = database(tables(), () => ({ code: "22023", message: "Quote Q-1 is rejected: its customer PO can't be changed." }));
    await expect(changeCustomerPo(bad.client, listed, "PO-RIGHT", true)).rejects.toThrow(/^Nothing was changed\. .*Quote Q-1 is rejected/);
    expect(bad.calls).toHaveLength(1);
  });

  it("a finished job keeps its number and that is said; one that had the new number already is not called finished", async () => {
    const said = async (jobPo: string) => changeCustomerPo(database({ sales_orders: [savedOrder()], jobs: [{ id: "j1", customer_po: jobPo }] }, () => answer({ job_updated: false })).client, listed, "PO-RIGHT", true);
    expect(await said("PO-WRONG")).toMatchObject({ said: "Customer PO on this order is now PO-RIGHT.", warnings: ["Job J-0001 is finished, so it keeps the old number."] });
    expect(await said("PO-RIGHT")).toMatchObject({ said: "Customer PO on this order is now PO-RIGHT, and on job J-0001.", warnings: [] });
  });

  it("says when a draft couldn't be changed, or can't be seen by this person", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const tables = () => ({ sales_orders: [savedOrder()], invoices: [{ id: "i", job_id: "j1", status: "draft", customer_po: "PO-WRONG" }] });
    const failed = await changeCustomerPo(database(tables(), () => answer(), ["invoices write"]).client, listed, "PO-RIGHT", true);
    expect(failed).toMatchObject({ changed: true, warnings: [expect.stringContaining("The order was saved, but its draft invoices couldn't be changed.")] });
    expect((await changeCustomerPo(database(tables(), () => answer()).client, listed, "PO-RIGHT", false)).warnings).toEqual(["Check any draft invoice for this order."]);
    expect((await changeCustomerPo(database(tables(), () => answer({ job_id: null, job_no: null })).client, listed, "PO-RIGHT", false)).warnings).toEqual([]);
  });

  it("refuses an empty or over-long number, and an order whose number was changed meanwhile; the same number changes nothing", async () => {
    const { client, calls } = database({ sales_orders: [savedOrder({ customer_po: "PO-THIRD" })] }, () => answer());
    await expect(changeCustomerPo(client, listed, "   ", true)).rejects.toThrow("Enter the customer's order number");
    await expect(changeCustomerPo(client, listed, "X".repeat(101), true)).rejects.toThrow("too long");
    await expect(changeCustomerPo(client, listed, "PO-RIGHT", true)).rejects.toThrow("has changed since this list was loaded");
    expect(calls).toEqual([]);
    const same = database({ sales_orders: [savedOrder({ customer_po: "PO-RIGHT" })] }, () => answer({ changed: false, job_id: undefined }));
    expect(await changeCustomerPo(same.client, listed, "PO-RIGHT", true)).toMatchObject({ changed: false, said: "That is already the customer PO.", now: { customerPo: "PO-RIGHT" } });
  });

  it("refuses an order cancelled or closed since the list was loaded, before anything is asked for", async () => {
    for (const quote_id of [null, "q1"]) {
      const { client, calls } = database({ sales_orders: [savedOrder({ status: "closed", quote_id })] }, () => answer());
      await expect(changeCustomerPo(client, listed, "PO-RIGHT", true)).rejects.toThrow("PO-WRONG is cancelled or closed, so its customer PO can't be changed. Nothing was saved.");
      expect(calls).toEqual([]);
    }
  });

  // The answer is lost on the way back: postgrest-js gives an error with no code. `saves` says whether the database had saved the number.
  const LOST = { code: "", message: "TypeError: Failed to fetch" };
  const lostWorld = (over: Row = {}): Tables => ({
    sales_orders: [savedOrder({ so_number: "PO-WRONG", converted_to_job_id: "j1", ...over })], jobs: [{ id: "j1", job_no: "J-0001", customer_po: "PO-WRONG" }], delivery_notes: [],
    invoices: [{ id: "mine", job_id: "j1", status: "draft", customer_po: "PO-WRONG" }, { id: "issued", job_id: "j1", status: "sent", customer_po: "PO-WRONG" }, { id: "samePo", job_id: "j9", status: "draft", customer_po: "PO-WRONG" }],
  });
  const save = (tables: Tables) => { Object.assign(tables.sales_orders[0], { customer_po: "PO-RIGHT", so_number: "PO-RIGHT" }); tables.jobs[0].customer_po = "PO-RIGHT"; };
  const numbers = (tables: Tables) => tables.invoices.map((row) => row.customer_po);
  const DONE = { changed: true, now: { ref: "PO-RIGHT", customerPo: "PO-RIGHT", soNumber: "PO-RIGHT" }, said: "Customer PO on this order is now PO-RIGHT, and on job J-0001 and 1 draft invoice.", warnings: [] };

  it("a save whose answer was lost: the order is read again and its draft still gets the number", async () => {
    const tables = lostWorld();
    expect(await changeCustomerPo(database(tables, () => { save(tables); return LOST; }).client, listed, "PO-RIGHT", true)).toEqual(DONE);
    expect(numbers(tables)).toEqual(["PO-RIGHT", "PO-WRONG", "PO-WRONG"]);
  });

  it("the signal stays away: the person is told it may have been saved, and the next press finishes the draft though the database says 'not changed'", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const tables = lostWorld();
    const fails: string[] = [];
    const first = database(tables, () => { save(tables); fails.push("sales_orders read"); return LOST; }, fails);
    await expect(changeCustomerPo(first.client, listed, "PO-RIGHT", true)).rejects.toThrow(/may have been saved on PO-WRONG\. Press Save again\. .*draft invoice/);
    expect(numbers(tables)[0]).toBe("PO-WRONG");
    const second = () => answer({ changed: false, job_id: undefined, job_no: undefined, job_updated: false });
    // Someone who can't see invoices is told to check; a job that can't be read is never taken for "nothing left to do".
    expect((await changeCustomerPo(database(tables, second).client, listed, "PO-RIGHT", false)).warnings).toEqual(["Check any draft invoice for this order."]);
    await expect(changeCustomerPo(database(tables, second, ["jobs read"]).client, listed, "PO-RIGHT", true)).rejects.toThrow("has the new number, but its job and draft invoices couldn't be checked");
    expect((await changeCustomerPo(database(tables, second, ["invoices write"]).client, listed, "PO-RIGHT", true)).warnings).toEqual([expect.stringContaining("draft invoices couldn't be changed")]);
    expect(await changeCustomerPo(database(tables, second).client, listed, "PO-RIGHT", true)).toEqual(DONE);
    expect(numbers(tables)).toEqual(["PO-RIGHT", "PO-WRONG", "PO-WRONG"]);
    // Nothing is left to do now.
    expect(await changeCustomerPo(database(tables, second).client, listed, "PO-RIGHT", true)).toMatchObject({ changed: false, said: "That is already the customer PO." });
  });

  it("a lost request that was never saved stays an error and changes no draft; a refusal is never called 'may have been saved'", async () => {
    const tables = lostWorld();
    await expect(changeCustomerPo(database(tables, () => LOST).client, listed, "PO-RIGHT", true)).rejects.toEqual(LOST);
    const no = { code: "42501", message: "Only admin or office staff can change a sales order's customer PO" };
    const fails: string[] = [];
    await expect(changeCustomerPo(database(tables, () => { fails.push("sales_orders read"); return no; }, fails).client, listed, "PO-RIGHT", true)).rejects.toEqual(no);
    expect(numbers(tables)).toEqual(["PO-WRONG", "PO-WRONG", "PO-WRONG"]);
  });

  it("after a lost answer, a job this person can't see is named as one to check, and its draft still follows", async () => {
    const tables = lostWorld();
    const { client } = database(tables, () => { save(tables); tables.jobs = []; return LOST; });
    expect(await changeCustomerPo(client, listed, "PO-RIGHT", true)).toMatchObject({ said: "Customer PO on this order is now PO-RIGHT, and on 1 draft invoice.", warnings: ["Check the customer PO on its job."] });
  });

  it("an order from a quote whose answer was lost is never told 'Nothing was changed'", async () => {
    const tables = lostWorld({ quote_id: "q1" });
    const { client } = database(tables, () => { save(tables); return LOST; });
    expect(await changeCustomerPo(client, listed, "PO-RIGHT", true)).toMatchObject({ changed: true, said: "Customer PO on this order is now PO-RIGHT, and on its quote and job J-0001." });
  });

  it("finds the old number in stored lines", async () => {
    expect(holdsNumber("Customer order po-wrong", "PO-WRONG")).toBe(true);
    expect(holdsNumber("Bush", "")).toBe(false);
    const { client } = database({ sales_order_lines: [{ sales_order_id: "so1", description: "Customer order PO-WRONG" }, { sales_order_id: "so2", description: "Bush" }] });
    expect(await linesHoldNumber(client, "so1", "PO-WRONG")).toBe(true);
    expect(await linesHoldNumber(client, "so2", "PO-WRONG")).toBe(false);
  });
});

describe("Edit: order date and notes", () => {
  const row = (over: Row = {}): Row => ({ id: "so1", customer: "Acme", so_number: "SO-1", customer_po: "PO-1", order_date: "2026-12-01", total_value: 100, status: "open", notes: "Ring first\nthen deliver", updated_at: "t1", ...over });
  const opened = () => toSalesOrder(row()) as ReturnType<typeof toSalesOrder> & { id: string };

  it("saves only what was changed; emptied notes become none", () => {
    expect(dateAndNotesChange(opened(), "2026-12-01", "Ring first\nthen deliver")).toEqual({ columns: {}, patch: {} });
    expect(dateAndNotesChange(opened(), "2026-11-30", "  ")).toEqual({ columns: { order_date: "2026-11-30", notes: null }, patch: { date: "2026-11-30", notes: "" } });
    expect(dateAndNotesChange({ date: "2026-12-01" }, "2026-12-01", "")).toEqual({ columns: {}, patch: {} });
    expect(() => dateAndNotesChange(opened(), "2026-12-01", "x".repeat(2001))).toThrow("2000");
  });

  it("saves an unchanged order, and refuses one whose values, notes or job changed meanwhile", async () => {
    const tables: Tables = { sales_orders: [row()] };
    await saveOrderEdit(database(tables).client, opened(), { notes: null });
    expect(tables.sales_orders[0].notes).toBeNull();
    for (const over of [{ total_value: 5 }, { order_date: "2026-10-01" }, { notes: "Someone else's note" }]) {
      const now: Tables = { sales_orders: [row(over)] };
      await expect(saveOrderEdit(database(now).client, opened(), { customer: "Beta" }), JSON.stringify(over)).rejects.toThrow("This order wasn't saved.");
      expect(now.sales_orders[0].customer).toBe("Acme");
    }
    await expect(saveOrderEdit(database({ sales_orders: [row({ status: "converted", converted_to_job_id: "j" })] }).client, opened(), {})).rejects.toThrow("Converted to a job: change the job, not the order.");
    await expect(saveOrderEdit(database({ sales_orders: [] }).client, opened(), {})).rejects.toThrow("This order wasn't saved.");
  });

  it("a row kept without its notes can't wipe them", async () => {
    const kept = { ...opened(), notes: undefined };
    await expect(saveOrderEdit(database({ sales_orders: [row()] }).client, kept, { customer: "Beta" })).rejects.toThrow("This order wasn't saved.");
  });

  it("notes are not one of the values an email or a PDF is checked for", () => {
    expect(sameAsListed(opened(), row({ notes: "Something else" }))).toBe(true);
  });
});
