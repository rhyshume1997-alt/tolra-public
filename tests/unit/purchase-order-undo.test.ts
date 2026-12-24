// @vitest-environment jsdom
/**
 * BOUNDARY (module 4, Purchase orders): taking an order back. Inputs: lib/purchase-orders/purchase-order-undo and its button and questions
 * (components/purchase-orders/purchase-order-undo) over a pretend database. Outputs: what is saved, what is refused and what the person reads.
 * Must not change: a check that can't be read refuses; a write names the status the person saw; nothing is saved before the question is answered.
 */
import { readFileSync } from "node:fs";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;
const h = vi.hoisted(() => ({
  tables: {} as Record<string, Array<Record<string, unknown>>>,
  /** An error for a table's reads, or for a delete ("delete:purchase_orders"). */
  errors: {} as Record<string, { code?: string; message?: string }>,
  history: [] as unknown[],
  historyError: null as unknown,
  /** Runs once, just before the next write: someone else's change. */
  meanwhile: null as null | (() => void),
  writes: [] as Array<{ table: string; verb: string; values?: Record<string, unknown> }>,
  said: [] as string[],
}));
const db = vi.hoisted(() => ({
  from(table: string) {
    let verb = "select";
    let values: Record<string, unknown> = {};
    const tests: Array<(row: Record<string, unknown>) => boolean> = [];
    let one = false;
    const run = async () => {
      const error = h.errors[verb === "select" ? table : `${verb}:${table}`];
      if (error) return { data: null, error };
      if (verb !== "select" && h.meanwhile) { h.meanwhile(); h.meanwhile = null; }
      const rows = (h.tables[table] ?? []).filter((row) => tests.every((test) => test(row)));
      if (verb !== "select" && rows.length) h.writes.push({ table, verb, ...(verb === "update" ? { values } : {}) });
      if (verb === "update") for (const row of rows) Object.assign(row, values);
      if (verb === "delete") h.tables[table] = h.tables[table].filter((row) => !rows.includes(row));
      return { data: one ? rows[0] ? { ...rows[0] } : null : rows.map((row) => ({ ...row })), error: null };
    };
    const query: Record<string, unknown> = {
      select: () => query,
      update: (next: Record<string, unknown>) => { verb = "update"; values = next; return query; },
      delete: () => { verb = "delete"; return query; },
      eq: (column: string, value: unknown) => { tests.push((row) => row[column] === value); return query; },
      in: (column: string, list: unknown[]) => { tests.push((row) => list.includes(row[column])); return query; },
      is: (column: string, value: unknown) => { tests.push((row) => (row[column] ?? null) === value); return query; },
      limit: () => query,
      maybeSingle: () => { one = true; return query; },
      then: (ok: (answer: unknown) => unknown, bad: (error: unknown) => unknown) => run().then(ok, bad),
    };
    return query;
  },
  rpc: async (name: string) => {
    if (name !== "record_activity") throw new Error(`Unexpected call of ${name}`);
    return { data: h.historyError ? null : h.history, error: h.historyError };
  },
}));
vi.mock("@/lib/supabase", () => ({ supabase: db, isSupabaseConfigured: true }));
vi.mock("sonner", () => {
  const say = (kind: string) => (text: string) => { h.said.push(`${kind}: ${text}`); };
  return { toast: { success: say("success"), error: say("error"), warning: say("warning"), info: say("info") } };
});

import { PurchaseOrderUndo } from "@/components/purchase-orders/purchase-order-undo";
import type { ManualState } from "@/lib/archive";
import type { PurchaseOrderRow } from "@/lib/purchase-orders/purchase-order-row";
import {
  cancelOrder, deleteDraft, notesWithCancelLine, notesWithoutCancelLine, putBackOrder, reasonIsValid, reopenOrder, statusBefore, tidyReason, undoFor,
} from "@/lib/purchase-orders/purchase-order-undo";
import type { Db } from "@/lib/supplier-side/db";

const client = db as unknown as Db;
const NOW = new Date("2026-12-24T10:00:00Z");
const seen = (status: string) => ({ id: "po-1", status, supplier: "Practice Steel Ltd" });
const stored = () => h.tables.purchase_orders.find((row) => row.id === "po-1");
const refusal = (message: string) => ({ status: "refused", message });
const BROKEN = { code: "57014", message: "canceling statement due to statement timeout" };
const MISSING = { code: "42P01", message: "missing" };
function order(status: string, fields: Row = {}) {
  h.tables = { purchase_orders: [{ id: "po-1", status, notes: "Ring first", received_at: null, updated_at: "v1", supplier: "Practice Steel Ltd", ...fields }], suppliers: [], supplier_bills: [], goods_receipts: [], document_attachments: [] };
}

beforeEach(() => { Object.assign(h, { errors: {}, history: [], historyError: null, meanwhile: null, writes: [], said: [] }); vi.spyOn(console, "error").mockImplementation(() => undefined); });
afterEach(() => { vi.restoreAllMocks(); });

describe("what can be taken back", () => {
  it("one thing for each status, and nothing on a sample or part received order", () => {
    expect(["draft", "issued", "sent", "confirmed", "partial_received", "received", "cancelled"].map((status) => undoFor(seen(status)))).toEqual(["delete", "cancel", "cancel", "cancel", null, "put_back", "reopen"]);
    expect(undoFor({ id: "demo-1", status: "draft" })).toBeNull();
    expect(undoFor({ id: "x", status: "sent", demo: true })).toBeNull();
  });
  it("the reason is one line of 3 to 200 characters", () => {
    expect(tidyReason("  wrong\r\nsize \n twice ")).toBe("wrong size twice");
    expect(["", " a ", "ab\n", "abc", "x".repeat(200), "x".repeat(201)].map(reasonIsValid)).toEqual([false, false, false, true, true, false]);
  });
  it("the cancel line goes last with the London date, and only the newest cancel line comes off again, wherever it is by then", () => {
    expect(notesWithCancelLine("Ring first", "wrong\nsize", NOW)).toBe("Ring first\nCancelled 24/12/2026: wrong size");
    expect(notesWithCancelLine(null, "twice", new Date("2026-07-01T23:30:00Z"))).toBe("Cancelled 02/07/2026: twice");
    expect(notesWithoutCancelLine("Ring first\n\nBay 2\nCancelled 24/12/2026: wrong size")).toBe("Ring first\n\nBay 2");
    expect(notesWithoutCancelLine("Cancelled 24/12/2026: twice")).toBeNull();
    expect(notesWithoutCancelLine("Ring first\nCancelled 24/12/2026: twice\nSupplier rang\n\nBay 2")).toBe("Ring first\nSupplier rang\n\nBay 2");
    expect(notesWithoutCancelLine("Cancelled 24/12/2026: x\nRing first")).toBe("Ring first");
    expect(notesWithoutCancelLine("Cancelled 01/12/2026: old\nCancelled 24/12/2026: new\nRing first")).toBe("Cancelled 01/12/2026: old\nRing first");
    for (const kept of ["Cancelled by phone", "Order Cancelled 24/12/2026: x\nRing first", "Ring first\n"]) expect(notesWithoutCancelLine(kept)).toBe(kept);
    expect(notesWithoutCancelLine(null)).toBeNull();
  });
  it("the status before is the newest change to the present one; issued when it isn't known", async () => {
    h.history = [{ changes: { notes: { from: "a", to: "b" } } }, { changes: null }, { changes: { status: { from: "sent", to: "cancelled" } } }, { changes: { status: { from: "confirmed", to: "cancelled" } } }];
    expect(await statusBefore(client, "po-1", "cancelled")).toBe("sent");
    expect(await statusBefore(client, "po-1", "received")).toBe("issued");
    for (const from of ["draft", "partial_received", "received", null]) {
      h.history = [{ changes: { status: { from, to: "cancelled" } } }];
      expect(await statusBefore(client, "po-1", "cancelled")).toBe("issued");
    }
    h.historyError = BROKEN;
    expect(await statusBefore(client, "po-1", "cancelled")).toBe("issued");
  });
});

describe("delete a draft", () => {
  it("removes a draft, and only a draft", async () => {
    order("draft");
    expect(await deleteDraft(client, seen("draft"))).toEqual({ status: "done" });
    expect(stored()).toBeUndefined();
    order("draft");
    h.meanwhile = () => { stored()!.status = "issued"; };
    expect(await deleteDraft(client, seen("draft"))).toEqual({ status: "changed" });
    expect(stored()).toBeTruthy();
  });
  it("is refused with a file on it, when the files can't be read, or when something else uses it", async () => {
    order("draft");
    h.tables.document_attachments = [{ id: "f", purchase_order_id: "po-1" }];
    expect(await deleteDraft(client, seen("draft"))).toEqual(refusal("This draft has files on it. Remove them first, then delete it."));
    h.errors = { document_attachments: BROKEN };
    expect(await deleteDraft(client, seen("draft"))).toEqual(refusal("Couldn't check this draft for files. Nothing was deleted; try again."));
    h.errors = { document_attachments: MISSING, "delete:purchase_orders": { code: "23503" } };
    expect(await deleteDraft(client, seen("draft"))).toEqual(refusal("Something else in Tolra uses this draft (a supplier bill or certificate), so it can't be deleted."));
    h.errors = { "delete:purchase_orders": BROKEN };
    h.tables.document_attachments = [];
    await expect(deleteDraft(client, seen("draft"))).rejects.toBe(BROKEN);
    expect(h.writes).toEqual([]);
    h.errors = { document_attachments: MISSING };
    expect(await deleteDraft(client, seen("draft"))).toEqual({ status: "done" });
  });
});

describe("cancel an order", () => {
  it("saves the status and the reason together, after the notes as they are now, and nothing else", async () => {
    for (const status of ["issued", "sent", "confirmed"]) {
      order(status, { notes: "Edited by someone else" });
      h.writes = [];
      expect(await cancelOrder(client, seen(status), "Ordered twice", NOW)).toEqual({ status: "done" });
      expect(h.writes).toEqual([{ table: "purchase_orders", verb: "update", values: { status: "cancelled", notes: "Edited by someone else\nCancelled 24/12/2026: Ordered twice" } }]);
    }
  });
  it("is refused for a live supplier bill, and when bills can't be read; a rejected or void one, or no bills table, doesn't stop it", async () => {
    for (const status of ["entered", "approved"]) {
      order("sent");
      h.tables.supplier_bills = [{ id: "b", purchase_order_id: "po-1", status }];
      expect(await cancelOrder(client, seen("sent"), "Ordered twice")).toEqual(refusal("A supplier bill is entered against this order. Reject or void that bill first, then cancel the order."));
    }
    h.errors = { supplier_bills: BROKEN };
    expect(await cancelOrder(client, seen("sent"), "Ordered twice")).toEqual(refusal("Couldn't check for supplier bills. Nothing was changed; try again."));
    expect(h.writes).toEqual([]);
    h.errors = { supplier_bills: MISSING };
    expect(await cancelOrder(client, seen("sent"), "Ordered twice")).toEqual({ status: "done" });
    h.errors = {};
    for (const status of ["rejected", "void"]) {
      order("sent");
      h.tables.supplier_bills = [{ id: "b", purchase_order_id: "po-1", status }];
      expect(await cancelOrder(client, seen("sent"), "Ordered twice")).toEqual({ status: "done" });
    }
  });
  it("is refused without a reason, with full notes, and for a part received order", async () => {
    order("sent", { notes: "x".repeat(1990) });
    expect(await cancelOrder(client, seen("sent"), "Ordered twice")).toEqual(refusal("The notes on this order are full. Shorten the reason or the notes."));
    expect((await cancelOrder(client, seen("sent"), " a ")).status).toBe("refused");
    expect((await cancelOrder(client, seen("partial_received"), "Ordered twice")).status).toBe("changed");
    expect(h.writes).toEqual([]);
  });
  it("does nothing when the order was received, or its notes edited, since it was read", async () => {
    for (const change of [{ status: "received" }, { notes: "New note", updated_at: "v2" }]) {
      order("sent");
      h.meanwhile = () => { Object.assign(stored()!, change); };
      expect(await cancelOrder(client, seen("sent"), "Ordered twice")).toEqual({ status: "changed" });
      order("sent", change);
      if ("status" in change) expect(await cancelOrder(client, seen("sent"), "Ordered twice")).toEqual({ status: "changed" });
    }
    expect(h.writes).toEqual([]);
  });
});

describe("reopen a cancelled order", () => {
  it("goes back to what it was, without the cancel line", async () => {
    order("cancelled", { notes: "Ring first\nCancelled 24/12/2026: Ordered twice" });
    h.history = [{ changes: { status: { from: "sent", to: "cancelled" } } }];
    expect(await reopenOrder(client, seen("cancelled"))).toEqual({ status: "done" });
    expect(h.writes[0].values).toEqual({ status: "sent", notes: "Ring first" });
  });
  it("a note added under the cancel line while it was cancelled stays, and the cancel line still goes", async () => {
    order("cancelled", { notes: "Ring first\nCancelled 24/12/2026: Ordered twice\nSupplier rang, will still honour price" });
    expect(await reopenOrder(client, seen("cancelled"))).toEqual({ status: "done" });
    expect(stored()!.notes).toBe("Ring first\nSupplier rang, will still honour price");
  });
  it("is refused for a supplier who is blocked now, and when that can't be read", async () => {
    order("cancelled");
    h.tables.suppliers = [{ name: " practice steel LTD ", supplier_status: "blocked" }];
    expect(await reopenOrder(client, seen("cancelled"))).toEqual(refusal("This supplier is blocked, so the order can't be reopened."));
    h.errors = { suppliers: BROKEN };
    expect(await reopenOrder(client, seen("cancelled"))).toEqual(refusal("Couldn't check the supplier. Nothing was changed; try again."));
    expect(h.writes).toEqual([]);
  });
});

describe("put a received order back", () => {
  it("clears the received date and returns to the status before; only that is sent", async () => {
    order("received", { received_at: "2026-12-20T10:00:00Z" });
    h.tables.goods_receipts = [{ purchase_order_id: "po-1", voided_at: "2026-12-21T10:00:00Z" }];
    h.history = [{ changes: { status: { from: "confirmed", to: "received" } } }];
    expect(await putBackOrder(client, seen("received"), true)).toEqual({ status: "done" });
    expect(h.writes[0].values).toEqual({ status: "confirmed", received_at: null });
    expect(await putBackOrder(client, seen("received"), true)).toEqual({ status: "changed" });
  });
  it("is refused with a live goods receipt, worded for the switch, and when receipts can't be read; no table is no receipt", async () => {
    order("received");
    h.tables.goods_receipts = [{ purchase_order_id: "po-1", voided_at: null }];
    expect(await putBackOrder(client, seen("received"), true)).toEqual(refusal("This order was booked in with a goods receipt. Void the latest receipt under Goods in above instead."));
    expect(await putBackOrder(client, seen("received"), false)).toEqual(refusal("This order was booked in with a goods receipt. An admin can switch Goods in on in Settings, then void the receipt there."));
    h.errors = { goods_receipts: BROKEN };
    expect(await putBackOrder(client, seen("received"), false)).toEqual(refusal("Couldn't check for goods receipts. Nothing was changed; try again."));
    expect(h.writes).toEqual([]);
    h.errors = { goods_receipts: MISSING };
    expect(await putBackOrder(client, seen("received"), false)).toEqual({ status: "done" });
  });
});

describe("the button and its question", () => {
  let root: Root;
  const onDone = vi.fn();
  const setState = vi.fn(async () => undefined);
  const row = (status: string, fields: Partial<PurchaseOrderRow> = {}): PurchaseOrderRow => ({ ...seen(status), ref: "PO-0012", date: "2026-12-01", delivery: "", value: 100, ...fields });
  const button = (name: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === name);
  const press = async (name: string) => { await act(async () => { button(name)!.click(); await new Promise((resolve) => setTimeout(resolve, 0)); }); };
  /** Presses the question's own button (the View box's button can have the same words). */
  const answer = async (name: string) => {
    const found = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((b) => b.textContent === name)!;
    await act(async () => { found.click(); await new Promise((resolve) => setTimeout(resolve, 0)); });
  };
  const show = (po: PurchaseOrderRow, options: { goodsIn?: boolean; manual?: Array<[string, ManualState]> } = {}) => act(async () => root.render(
    createElement(PurchaseOrderUndo, { po, disabled: false, goodsIn: options.goodsIn ?? false, archive: { manual: new Map(options.manual), setState }, onDone })));
  async function type(text: string) {
    const box = document.querySelector("textarea")!;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box, text); box.dispatchEvent(new Event("input", { bubbles: true })); });
  }

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    onDone.mockClear(); setState.mockReset(); setState.mockResolvedValue(undefined);
    root = createRoot(document.body.appendChild(document.createElement("div")));
  });
  afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ""; });

  it("Cancel needs a reason; Keep order saves nothing; the text names the job and says the supplier isn't told", async () => {
    order("sent");
    await show(row("sent", { link: { kind: "job", id: "j", ref: "J-0123", customer: "Practice Co" } }));
    await press("Cancel order");
    const box = document.querySelector('[role="dialog"]')!;
    expect(box.textContent).toContain("Cancel PO-0012?");
    expect(box.textContent).toContain("Tolra does not tell the supplier: ring or e-mail them yourself. Its cost comes off Job J-0123 - Practice Co.");
    const confirm = [...box.querySelectorAll("button")].find((b) => b.textContent === "Cancel order")!;
    expect(confirm.disabled).toBe(true);
    await type("ab ");
    expect(confirm.disabled).toBe(true);
    await answer("Keep order");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect([h.writes, onDone.mock.calls]).toEqual([[], []]);
    await press("Cancel order");
    await type("Ordered twice");
    await answer("Cancel order");
    expect(stored()!.status).toBe("cancelled");
    expect(h.said).toEqual(["success: PO-0012 cancelled. Tell the supplier if they already have it."]);
    expect(onDone.mock.calls).toEqual([["po-1", "cancel"]]);
  });
  it("a refusal stays in the question; a change by someone else, or a failed save, closes it and has the list read again", async () => {
    order("draft");
    h.tables.document_attachments = [{ id: "f", purchase_order_id: "po-1" }];
    await show(row("draft"));
    await press("Delete draft");
    await answer("Delete draft");
    expect(document.querySelector('[role="alert"]')!.textContent).toBe("This draft has files on it. Remove them first, then delete it.");
    expect(onDone).not.toHaveBeenCalled();
    h.tables.document_attachments = [];
    h.meanwhile = () => { stored()!.status = "issued"; };
    await answer("Delete draft");
    expect(h.said).toEqual(["error: This order was changed by someone else, so nothing was done. The list is refreshed."]);
    h.errors = { "delete:purchase_orders": BROKEN };
    await press("Delete draft");
    await answer("Delete draft");
    expect(h.said).toHaveLength(2);
    expect(onDone.mock.calls).toEqual([["po-1", "unsure"], ["po-1", "unsure"]]);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });
  it("the save uses the order as it was when the question opened", async () => {
    order("issued");
    await show(row("draft"));
    await press("Delete draft");
    await show(row("issued"));
    await answer("Delete draft");
    expect(stored()!.status).toBe("issued");
    expect(onDone.mock.calls).toEqual([["po-1", "unsure"]]);
  });
  it("an order put back comes out of the archive too, and says so when it couldn't", async () => {
    order("received");
    await show(row("received"), { manual: [["po-1", "archived"]] });
    await press("Not received: put back");
    await answer("Put back");
    expect(setState.mock.calls).toEqual([["po-1", "auto"]]);
    expect(h.said).toEqual(["success: PO-0012 is open again"]);
    order("cancelled");
    setState.mockRejectedValue(new Error("no"));
    await show(row("cancelled"), { manual: [["po-1", "archived"]] });
    await press("Reopen order");
    await answer("Reopen order");
    expect(h.said[1]).toBe("warning: PO-0012 is open again, but it is still under Archived.");
    expect(onDone.mock.calls).toEqual([["po-1", "put_back"], ["po-1", "reopen"]]);
  });
  it("a part received order explains itself instead of a button", async () => {
    order("partial_received");
    h.tables.goods_receipts = [{ purchase_order_id: "po-1", voided_at: null }];
    await show(row("partial_received"), { goodsIn: true });
    expect(document.querySelector("button")).toBeNull();
    expect(document.body.textContent).toBe("Part of this order has been booked in, so it can't be cancelled. If that was a mistake, void its goods receipt under Goods in first.");
    await show(row("partial_received"));
    expect(document.body.textContent).toContain("an admin can switch Goods in on in Settings");
  });
  it("a part received order with no goods receipt to void (imported, or all void) isn't told to void one", async () => {
    const none = "This order is marked part received but has no goods receipt in Tolra, so it can't be cancelled here.";
    order("partial_received");
    for (const goodsIn of [true, false]) {
      await show(row("partial_received"), { goodsIn });
      expect(document.body.textContent).toBe(none);
    }
    // A receipt booked or voided since, and the list read again.
    h.tables.goods_receipts = [{ purchase_order_id: "po-1", voided_at: null }];
    await show(row("partial_received"), { goodsIn: true });
    expect(document.body.textContent).toContain("void its goods receipt under Goods in first.");
    h.tables.goods_receipts = [{ purchase_order_id: "po-1", voided_at: "2026-12-21T10:00:00Z" }];
    await show(row("partial_received"), { goodsIn: true });
    expect(document.body.textContent).toBe(none);
    h.errors = { goods_receipts: MISSING };
    await show(row("partial_received"));
    expect(document.body.textContent).toBe(none);
    h.errors = { goods_receipts: BROKEN };
    await show(row("partial_received"));
    expect(document.body.textContent).toBe("This order is part received, so it can't be cancelled. Couldn't check for its goods receipt; close this and open it again.");
    expect(document.querySelector("button")).toBeNull();
  });
});

it("the page mounts it in the View box, closes the box after a delete, and offers Cancelled as a filter", () => {
  const page = readFileSync("app/(dashboard)/purchase-orders/page.tsx", "utf8");
  expect(page).toContain("<PurchaseOrderUndo po={viewing} disabled={saving || loading || updating} goodsIn={goodsIn} archive={archive} onDone={showUndone} />");
  expect(page).toContain('if (outcome === "delete") setViewing((open) => (open?.id === id ? null : open));');
  expect(page).toContain('{ label: "Cancelled", value: "cancelled" }');
});
