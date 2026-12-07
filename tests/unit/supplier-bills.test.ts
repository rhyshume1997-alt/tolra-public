// Boundary: the pure rules and database calls of Supplier bills (Track F, p193): the 3-way match (the same cases as the Postgres proof),
// exact pence arithmetic, the statement check, row parsing, and that the store sends exactly p193's argument names, amounts as typed.
import { describe, expect, it, vi } from "vitest";

import { BILL_HINTS, checkStatement, rowToBill, statementRefs, type SupplierBill } from "@/lib/supplier-bills/bills";
import { BLOCKING_FLAGS, MATCH_FLAGS, type MatchInput, figuresProblem, lineNetPence, matchFlags, needsReason, penceToPounds, toUnits } from "@/lib/supplier-bills/match";
import { approveBill, enterBill, loadBills, rejectBill, voidBill } from "@/lib/supplier-bills/store";
import type { Db } from "@/lib/supplier-side/db";

const items = [{ description: "Bar", qty: 10, unit_price: 4, vat_pct: 20 }, { description: "Hex", qty: 5, unit_price: 2 }];
const base: MatchInput = {
  kind: "bill", hasPo: true, poItems: items, poVatEnabled: true, received: new Map([[0, 6]]), billedBefore: new Map(),
  net: "24.00", vat: "4.80", lines: [{ poLine: 0, qty: "6", unitPrice: "4.00" }],
};

describe("match", () => {
  it("a bill that matches the PO and the goods received has no flags", () => {
    expect(matchFlags(base)).toEqual([]);
  });
  it("each flag, in the fixed order", () => {
    expect(matchFlags({ ...base, hasPo: false, lines: [] })).toEqual(["no_po"]);
    expect(matchFlags({ ...base, lines: [{ poLine: 1, qty: "1", unitPrice: "2" }], net: "2.00", vat: "0.40" })).toEqual(["no_receipt"]);
    expect(matchFlags({ ...base, lines: [{ poLine: 0, qty: "7", unitPrice: "4" }], net: "28.00", vat: "5.60" })).toEqual(["qty_over_received"]);
    expect(matchFlags({ ...base, billedBefore: new Map([[0, 2]]) })).toEqual(["qty_over_received"]);
    expect(matchFlags({ ...base, lines: [{ poLine: 0, qty: "6", unitPrice: "4.01" }], net: "24.06", vat: "4.81" })).toEqual(["price_differs"]);
    expect(matchFlags({ ...base, lines: [{ poLine: 0, qty: "6", unitPrice: "4.004" }], net: "24.02", vat: "4.80" })).toEqual([]);
    expect(matchFlags({ ...base, net: "25.00", vat: "4.80" })).toEqual(["total_differs"]);
    expect(matchFlags({ ...base, net: "25.00", vat: "5.00" })).toEqual(["total_differs", "vat_differs"]);
    expect(matchFlags({ ...base, vat: "5.00" })).toEqual(["vat_differs"]);
    expect(matchFlags({ ...base, poVatEnabled: false, vat: "0.00" })).toEqual([]);
    expect(matchFlags({ ...base, lines: [{ poLine: 1, qty: "1", unitPrice: "3" }, { poLine: 0, qty: "6", unitPrice: "4" }], net: "27.00", vat: "5.40" }))
      .toEqual(["no_receipt", "price_differs"]);
    expect(MATCH_FLAGS).toEqual(["no_po", "no_receipt", "qty_over_received", "price_differs", "total_differs", "vat_differs"]);
  });
  it("a credit note is checked on its total only; a line without a PO line skips the VAT check", () => {
    expect(matchFlags({ ...base, kind: "credit", hasPo: false, net: "1.00" })).toEqual(["total_differs"]);
    expect(matchFlags({ ...base, lines: [{ poLine: 0, qty: "6", unitPrice: "4" }, { poLine: null, qty: "1", unitPrice: "1" }], net: "25.00", vat: "9.99" })).toEqual([]);
  });
  it("only no_receipt, qty_over_received, price_differs and total_differs need a reason", () => {
    expect(BLOCKING_FLAGS).toEqual(["no_receipt", "qty_over_received", "price_differs", "total_differs"]);
    expect(needsReason(["no_po", "vat_differs"])).toBe(false);
    expect(needsReason(["vat_differs", "price_differs"])).toBe(true);
  });
  it("money in whole pence: line nets round half up to the penny, like Postgres", () => {
    expect(penceToPounds(lineNetPence("0.333", "3.0001") as bigint)).toBe("1.00");
    expect(penceToPounds(lineNetPence("1", "0.005") as bigint)).toBe("0.01");
    expect(penceToPounds(lineNetPence("3", "0.1") as bigint)).toBe("0.30");
    expect(lineNetPence("1.2345", "1")).toBeNull();
    expect(toUnits("1.234", 2)).toBeNull();
    expect(toUnits("-1.5", 2)).toBe(BigInt(-150));
  });
  it("figures that can't be sent are named before Save", () => {
    expect(figuresProblem({ net: "1.234", vat: "0", lines: [] }, "1.23")).toMatch(/pounds and pence/);
    expect(figuresProblem({ net: "10", vat: "2", lines: [] }, "11.99")).toMatch(/net plus the VAT/);
    expect(figuresProblem({ net: "10", vat: "2", lines: [{ poLine: 0, qty: "0", unitPrice: "1" }] }, "12")).toMatch(/quantity/);
    expect(figuresProblem({ net: "10", vat: "2", lines: [{ poLine: 0, qty: "1", unitPrice: "1" }, { poLine: 0, qty: "1", unitPrice: "1" }] }, "12")).toMatch(/once/);
    expect(figuresProblem({ net: "10", vat: "2", lines: [] }, "12.00")).toBeNull();
  });
});

const bill = (over: Partial<SupplierBill>): SupplierBill => ({
  id: "b", kind: "bill", supplierId: null, supplierName: "Acme", supplierRef: "INV-1", billDate: "2026-11-01", dueDate: null, purchaseOrderId: null,
  creditsBillId: null, net: "10.00", vat: "2.00", total: "12.00", matchFlags: [], filedDocumentId: null, poAttachmentId: null, inboundEmailId: null,
  status: "approved", enteredAt: "2026-11-02T00:00:00Z", approvedAt: null, approvedFlags: null, approveReason: null, rejectReason: null, voidReason: null, lines: [], ...over,
});

describe("statement check", () => {
  it("approved and awaiting totals, credits count against, void and rejected count for nothing", () => {
    const check = checkStatement([
      bill({ id: "1", supplierRef: "INV-1", total: "120.00" }),
      bill({ id: "2", supplierRef: "INV-2", total: "30.50", status: "entered", billDate: "2026-10-01" }),
      bill({ id: "3", supplierRef: "CN-1", kind: "credit", total: "20.00" }),
      bill({ id: "4", supplierRef: "INV-3", total: "999.99", status: "void" }),
      bill({ id: "5", supplierRef: "INV-4", total: "5.00", status: "rejected" }),
    ], "140.50", "INV-1\ninv - 2, inv-9; CN-1");
    expect([check.approved, check.awaiting, check.inTolra, check.difference]).toEqual(["100.00", "30.50", "130.50", "10.00"]);
    expect(check.missingRefs).toEqual(["inv-9"]);
    expect(check.bills.map((b) => b.id)[0]).toBe("2");
  });
  it("no difference without a valid typed balance; refs are split and de-duplicated", () => {
    expect(checkStatement([], "abc", "").difference).toBeNull();
    expect(statementRefs("A, B\nA;;C")).toEqual(["A", "B", "C"]);
  });
});

describe("rows", () => {
  it("a bill row parses with money as pounds and pence; anything odd is refused", () => {
    const row = { id: "b", kind: "bill", supplier_name: "Acme", supplier_ref: "1", bill_date: "2026-11-01", entered_at: "2026-11-01T00:00:00Z", net: 10, vat: "2", total: "12.00", match_flags: ["no_po"], status: "entered" };
    expect(rowToBill(row, [])).toMatchObject({ net: "10.00", vat: "2.00", total: "12.00", matchFlags: ["no_po"] });
    expect(rowToBill({ ...row, status: "paid" }, [])).toBeNull();
    expect(rowToBill({ ...row, net: "ten" }, [])).toBeNull();
    expect(rowToBill({ ...row, match_flags: null }, [])).toBeNull();
  });
});

function fakeDb(answers: Record<string, { data?: unknown; error?: unknown }>, tables: Record<string, unknown[] | { error: unknown }> = {}) {
  const rpc = vi.fn(async (fn: string) => answers[fn] ?? { data: null, error: null });
  const from = vi.fn((table: string) => {
    const chain: Record<string, unknown> = {};
    for (const m of ["select", "eq", "order", "ilike", "in", "is", "not"]) chain[m] = () => chain;
    chain.range = async (start: number) => {
      const t = tables[table];
      if (t && !Array.isArray(t)) return { data: null, error: t.error };
      return { data: start === 0 ? t ?? [] : [], error: null };
    };
    return chain;
  });
  return { db: { rpc, from } as unknown as Db, rpc };
}

describe("store", () => {
  it("enterBill sends exactly the p193 argument names, amounts as typed", async () => {
    const { db, rpc } = fakeDb({ enter_supplier_bill: { data: { supplier_bill_id: "b", status: "entered", flags: [] } } });
    await enterBill(db, { kind: "bill", supplierId: null, supplierName: " Acme ", supplierRef: " INV-1 ", billDate: "2026-11-01", dueDate: "", purchaseOrderId: "po",
      creditsBillId: null, net: "24.00", vat: "4.80", total: "28.80", lines: [{ poLine: 0, description: " Bar ", qty: "6", unitPrice: "4.00" }],
      filedDocumentId: "f", poAttachmentId: null, requestId: "r" });
    expect(rpc).toHaveBeenCalledWith("enter_supplier_bill", { p_kind: "bill", p_supplier: null, p_supplier_name: "Acme", p_supplier_ref: "INV-1", p_bill_date: "2026-11-01",
      p_due_date: null, p_po: "po", p_credits_bill: null, p_net: "24.00", p_vat: "4.80", p_total: "28.80",
      p_lines: [{ po_line: 0, description: "Bar", qty: "6", unit_price: "4.00" }], p_filed_document: "f", p_po_attachment: null, p_inbound_email: null,
      p_inbound_attachment: null, p_request_id: "r" });
  });
  it("approve sends a reason only when given; reject and void send it trimmed", async () => {
    const { db, rpc } = fakeDb({});
    await approveBill(db, "b", null);
    expect(rpc).toHaveBeenCalledWith("approve_supplier_bill", { p_bill: "b", p_reason: null });
    await approveBill(db, "b", " price agreed by phone ");
    expect(rpc).toHaveBeenCalledWith("approve_supplier_bill", { p_bill: "b", p_reason: "price agreed by phone" });
    await rejectBill(db, "b", " wrong ");
    expect(rpc).toHaveBeenCalledWith("reject_supplier_bill", { p_bill: "b", p_reason: "wrong" });
    await voidBill(db, "b", " dup ");
    expect(rpc).toHaveBeenCalledWith("void_supplier_bill", { p_bill: "b", p_reason: "dup" });
  });
  it("refusals are plain sentences", async () => {
    const dup = await enterBill(fakeDb({ enter_supplier_bill: { error: { code: "23505", hint: "duplicate_ref", message: "x" } } }).db,
      { kind: "bill", supplierId: null, supplierName: "A", supplierRef: "1", billDate: "2026-11-01", dueDate: null, purchaseOrderId: null, creditsBillId: null,
        net: "1.00", vat: "0.00", total: "1.00", lines: [], filedDocumentId: null, poAttachmentId: null, requestId: "r" });
    expect(dup).toEqual({ ok: false, message: BILL_HINTS.duplicate_ref, unavailable: false });
    const reason = await approveBill(fakeDb({ approve_supplier_bill: { error: { code: "22023", hint: "needs_reason", message: "x" } } }).db, "b", null);
    expect(reason.ok === false && reason.message).toBe(BILL_HINTS.needs_reason);
  });
  it("loadBills: rows with lines, missing table, other error", async () => {
    const row = { id: "b", kind: "bill", supplier_name: "Acme", supplier_ref: "1", bill_date: "2026-11-01", entered_at: "2026-11-01T00:00:00Z", net: "1", vat: "0", total: "1", match_flags: [], status: "entered" };
    const ok = await loadBills(fakeDb({}, { supplier_bills: [row], supplier_bill_lines: [{ id: "l", supplier_bill_id: "b", line_no: 0, po_line_index: null, description: "x", qty: "1", unit_price: "1", net: "1" }] }).db, { all: true });
    expect(ok.status === "ready" && ok.value[0].lines.length).toBe(1);
    expect((await loadBills(fakeDb({}, { supplier_bills: { error: { code: "42P01" } } }).db, { all: true })).status).toBe("unavailable");
    expect((await loadBills(fakeDb({}, { supplier_bills: { error: { code: "42501" } } }).db, { all: true })).status).toBe("error");
  });
});
