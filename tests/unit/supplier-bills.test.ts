// Boundary: the pure rules and database calls of Supplier bills (Track F, p193): the 3-way match (the same cases as the Postgres proof),
// exact pence arithmetic, the statement check, row parsing, and that the store sends exactly p193's argument names, amounts as typed.
import { describe, expect, it, vi } from "vitest";

import { BILL_HINTS, checkStatement, creditRoom, rowToBill, statementRefs, type SupplierBill } from "@/lib/supplier-bills/bills";
import { BLOCKING_FLAGS, MATCH_FLAGS, type MatchInput, figuresProblem, lineNetPence, matchFlags, needsReason, penceToPounds, poComparison, toUnits } from "@/lib/supplier-bills/match";
import { approveBill, enterBill, loadBills, loadMatchContext, rejectBill, voidBill } from "@/lib/supplier-bills/store";
import type { Db } from "@/lib/supplier-side/db";

const items = [{ description: "Bar", qty: 10, unit_price: 4, vat_pct: 20 }, { description: "Hex", qty: 5, unit_price: 2 }];
const base: MatchInput = {
  kind: "bill", hasPo: true, poItems: items, poVatEnabled: true, received: new Map([[0, 6]]), billedBefore: new Map(), billedValuePence: BigInt(0),
  creditRoom: null, net: "24.00", vat: "4.80", lines: [{ poLine: 0, qty: "6", unitPrice: "4.00" }],
};

describe("match", () => {
  it("a bill that matches the PO and the goods received has no flags", () => {
    expect(matchFlags(base)).toEqual([]);
  });
  it("each flag, in the fixed order", () => {
    expect(matchFlags({ ...base, hasPo: false, lines: [] })).toEqual(["no_po"]);
    expect(matchFlags({ ...base, lines: [] })).toEqual(["no_line_match"]);
    expect(matchFlags({ ...base, lines: [...base.lines, { poLine: null, qty: "1", unitPrice: "0.50" }], net: "24.50", vat: "4.90" })).toEqual(["not_on_po"]);
    expect(matchFlags({ ...base, lines: [{ poLine: 1, qty: "1", unitPrice: "2" }], net: "2.00", vat: "0.40" })).toEqual(["no_receipt"]);
    expect(matchFlags({ ...base, lines: [{ poLine: 0, qty: "7", unitPrice: "4" }], net: "28.00", vat: "5.60" })).toEqual(["qty_over_received"]);
    expect(matchFlags({ ...base, billedBefore: new Map([[0, 2]]) })).toEqual(["qty_over_received"]);
    expect(matchFlags({ ...base, lines: [{ poLine: 0, qty: "6", unitPrice: "4.05" }], net: "24.30", vat: "4.86" })).toEqual(["price_differs"]);
    expect(matchFlags({ ...base, billedValuePence: BigInt(3000) })).toEqual(["over_po_total"]);
    expect(matchFlags({ ...base, net: "25.00", vat: "4.80" })).toEqual(["total_differs"]);
    expect(matchFlags({ ...base, net: "25.00", vat: "5.00" })).toEqual(["total_differs", "vat_differs"]);
    expect(matchFlags({ ...base, vat: "5.00" })).toEqual(["vat_differs"]);
    expect(matchFlags({ ...base, kind: "credit", hasPo: false, lines: [], net: "10.00", vat: "0.00", creditRoom: { netPence: BigInt(900), vatPence: BigInt(0) } })).toEqual(["over_credited"]);
    expect(matchFlags({ ...base, poVatEnabled: false, vat: "0.00" })).toEqual([]);
    expect(matchFlags({ ...base, lines: [{ poLine: 1, qty: "1", unitPrice: "3" }, { poLine: 0, qty: "6", unitPrice: "4" }], net: "27.00", vat: "5.40" }))
      .toEqual(["no_receipt", "price_differs"]);
    expect(MATCH_FLAGS).toEqual(["no_po", "no_line_match", "not_on_po", "no_receipt", "qty_over_received", "price_differs", "over_po_total", "total_differs", "vat_differs", "over_credited"]);
  });
  it("price: within 1% of the PO's unit price and within £1 on the line; the tolerance does not grow with the quantity", () => {
    expect(matchFlags({ ...base, lines: [{ poLine: 0, qty: "6", unitPrice: "4.04" }], net: "24.24", vat: "4.85" })).toEqual([]);
    expect(matchFlags({ ...base, lines: [{ poLine: 0, qty: "6", unitPrice: "4.0401" }], net: "24.24", vat: "4.85" })).toEqual(["price_differs"]);
    const plates = [{ description: "Plate", qty: 1000, unit_price: 100 }];
    const big: MatchInput = { ...base, poItems: plates, received: new Map([[0, 1000]]), net: "100000.00", vat: "20000.00", lines: [{ poLine: 0, qty: "1000", unitPrice: "100" }] };
    expect(matchFlags(big)).toEqual([]);
    // 0.5% on the unit price, but £500 on the line
    expect(matchFlags({ ...big, net: "100500.00", vat: "20100.00", lines: [{ poLine: 0, qty: "1000", unitPrice: "100.5" }] })).toEqual(["price_differs"]);
    // £1 on the line exactly is within; a penny more is not
    expect(matchFlags({ ...big, net: "100001.00", vat: "20000.20", lines: [{ poLine: 0, qty: "1000", unitPrice: "100.001" }] })).toEqual([]);
  });
  it("the review's repro PO (50,000 rivets at 2p, 2 plates at £100): every gap is flagged now", () => {
    const po = [{ description: "Rivet", qty: 50000, unit_price: 0.02 }, { description: "Plate", qty: 2, unit_price: 100 }];
    const r: MatchInput = {
      ...base, poItems: po, received: new Map([[0, 50000], [1, 2]]), net: "1200.00", vat: "240.00",
      lines: [{ poLine: 0, qty: "50000", unitPrice: "0.02" }, { poLine: 1, qty: "2", unitPrice: "100" }],
    };
    expect(matchFlags(r)).toEqual([]);
    expect(matchFlags({ ...r, lines: [], net: "50000.00", vat: "10000.00" })).toEqual(["no_line_match", "over_po_total"]);
    expect(matchFlags({ ...r, lines: [...r.lines, { poLine: null, qty: "1", unitPrice: "500" }], net: "1700.00", vat: "340.00" })).toEqual(["not_on_po", "over_po_total"]);
    expect(matchFlags({ ...r, lines: [{ poLine: 0, qty: "50000", unitPrice: "0.0249" }, r.lines[1]], net: "1445.00", vat: "289.00" })).toEqual(["price_differs", "over_po_total"]);
    expect(matchFlags({ ...r, lines: [{ poLine: null, qty: "150000", unitPrice: "0.02" }, { poLine: null, qty: "6", unitPrice: "100" }], net: "3600.00", vat: "720.00" }))
      .toEqual(["no_line_match", "not_on_po", "over_po_total"]);
    expect(matchFlags({ ...r, vat: "300.00" })).toEqual(["vat_differs"]);
    expect(matchFlags({ ...r, lines: [{ poLine: 0, qty: "50000", unitPrice: "0.025" }, r.lines[1]], net: "1450.00", vat: "290.00" })).toEqual(["price_differs", "over_po_total"]);
  });
  it("a bill with no lines: the PO's value and its VAT share; credit notes already approved are taken off what is billed", () => {
    expect(matchFlags({ ...base, lines: [], net: "50.00", vat: "10.00" })).toEqual(["no_line_match"]);
    expect(matchFlags({ ...base, lines: [], net: "50.51", vat: "10.10" })).toEqual(["no_line_match", "over_po_total"]);
    expect(matchFlags({ ...base, lines: [], net: "24.00", vat: "6.00" })).toEqual(["no_line_match", "vat_differs"]);
    expect(matchFlags({ ...base, lines: [], poVatEnabled: false, net: "24.00", vat: "0.00" })).toEqual(["no_line_match"]);
    expect(matchFlags({ ...base, billedValuePence: BigInt(2650) })).toEqual([]);
    expect(matchFlags({ ...base, billedValuePence: BigInt(2651) })).toEqual(["over_po_total"]);
    expect(poComparison(items, true, BigInt(2000), "24.00")).toEqual({ poNet: "50.00", billedBefore: "20.00", thisBill: "24.00", left: "6.00" });
    expect(poComparison(items, true, BigInt(3000), "24.00")?.left).toBe("-4.00");
  });
  it("a line not on the PO still has its VAT checked: at the PO's rate, 0 with the PO's VAT off, the bill's own when the PO's rates differ", () => {
    // Neon's example: a VAT-off PO, 6 @ £4 plus £1 carriage, VAT £500
    const carriage = [{ poLine: 0, qty: "6", unitPrice: "4" }, { poLine: null, qty: "1", unitPrice: "1" }];
    expect(matchFlags({ ...base, poVatEnabled: false, lines: carriage, net: "25.00", vat: "500.00" })).toEqual(["not_on_po", "vat_differs"]);
    expect(matchFlags({ ...base, poVatEnabled: false, lines: carriage, net: "25.00", vat: "0.00" })).toEqual(["not_on_po"]);
    // VAT on at 20%: £5.00 on £25.00; £50 is flagged
    expect(matchFlags({ ...base, lines: carriage, net: "25.00", vat: "5.00" })).toEqual(["not_on_po"]);
    expect(matchFlags({ ...base, lines: carriage, net: "25.00", vat: "50.00" })).toEqual(["not_on_po", "vat_differs"]);
    // PO lines at 20% and 5%: the carriage's rate is unknown, so the VAT is not checked
    const mixed = [{ description: "Bar", qty: 10, unit_price: 4, vat_pct: 20 }, { description: "Hex", qty: 5, unit_price: 2, vat_pct: 5 }];
    expect(matchFlags({ ...base, poItems: mixed, lines: carriage, net: "25.00", vat: "50.00" })).toEqual(["not_on_po"]);
    // every line unlinked: no line matched to the PO
    expect(matchFlags({ ...base, lines: [{ poLine: null, qty: "6", unitPrice: "4" }], net: "24.00", vat: "4.80" })).toEqual(["no_line_match", "not_on_po"]);
  });
  it("a lump-sum PO (no described lines) is valued at its stored total, VAT at 20% when on", () => {
    const lump: MatchInput = { ...base, poItems: [], poTotalValue: "100.00", lines: [], net: "50.00", vat: "10.00" };
    expect(matchFlags(lump)).toEqual(["no_line_match"]);
    expect(matchFlags({ ...lump, net: "101.00", vat: "20.20" })).toEqual(["no_line_match"]);
    expect(matchFlags({ ...lump, net: "101.01", vat: "20.20" })).toEqual(["no_line_match", "over_po_total"]);
    expect(matchFlags({ ...lump, vat: "12.00" })).toEqual(["no_line_match", "vat_differs"]);
    expect(matchFlags({ ...lump, poVatEnabled: false, vat: "0.00" })).toEqual(["no_line_match"]);
    expect(matchFlags({ ...lump, poTotalValue: null })).toEqual(["no_line_match", "over_po_total", "vat_differs"]);
    expect(matchFlags({ ...lump, poTotalValue: 100 })).toEqual(["no_line_match"]);
    expect(poComparison([], true, BigInt(2000), "50.00", "100.00")).toEqual({ poNet: "100.00", billedBefore: "20.00", thisBill: "50.00", left: "30.00" });
  });
  it("VAT: 1p a line for suppliers who round line by line", () => {
    expect(matchFlags({ ...base, vat: "4.81" })).toEqual([]);
    expect(matchFlags({ ...base, vat: "4.82" })).toEqual(["vat_differs"]);
  });
  it("a credit note: its total, and no more than is left on the bill it names", () => {
    const credit: MatchInput = { ...base, kind: "credit", hasPo: false, lines: [], net: "10.00", vat: "2.00" };
    const room = (net: number, vat: number) => ({ netPence: BigInt(net), vatPence: BigInt(vat) });
    expect(matchFlags({ ...credit, creditRoom: room(1000, 200) })).toEqual([]);
    expect(matchFlags({ ...credit, creditRoom: room(0, 0) })).toEqual(["over_credited"]);
    // net, VAT and total each: £100 net + £500 VAT against a £1,000 + £200 bill is over on the VAT; VAT alone over is over too
    expect(matchFlags({ ...credit, net: "100.00", vat: "500.00", creditRoom: room(100000, 20000) })).toEqual(["over_credited"]);
    expect(matchFlags({ ...credit, net: "0.00", vat: "2.01", creditRoom: room(1000, 200) })).toEqual(["over_credited"]);
    expect(matchFlags({ ...credit, net: "10.00", vat: "2.00", creditRoom: room(1000, 200) })).toEqual([]);
    expect(matchFlags({ ...credit, net: "1.00", vat: "0.00", lines: [{ poLine: null, qty: "1", unitPrice: "2" }] })).toEqual(["no_po", "total_differs"]); // names neither a PO nor a bill, so no_po as well
  });
  it("a credit note's qty on a PO line: no more than is billed on it, so billed never goes negative (ChatGPT M1)", () => {
    const credit: MatchInput = {
      ...base, kind: "credit", hasPo: true, received: new Map([[0, 10]]), billedBefore: new Map([[0, 10]]), billedValuePence: BigInt(100000),
      lines: [{ poLine: 0, qty: "100", unitPrice: "0.10" }], net: "10.00", vat: "2.00",
    };
    // 10 received, 10 billed: a credit of 100 x 0.10 by mistake is flagged
    expect(matchFlags(credit)).toEqual(["over_credited"]);
    // a credit on a line never billed is flagged
    expect(matchFlags({ ...credit, billedBefore: new Map(), lines: [{ poLine: 1, qty: "1", unitPrice: "2" }], net: "2.00", vat: "0.40" })).toEqual(["over_credited"]);
    // a credit of exactly the 10 billed is clean, and so is the re-bill of 10 afterwards (billed back to 0)
    expect(matchFlags({ ...credit, lines: [{ poLine: 0, qty: "10", unitPrice: "4" }], net: "40.00", vat: "8.00" })).toEqual([]);
    expect(matchFlags({ ...base, received: new Map([[0, 10]]), billedBefore: new Map([[0, 0]]), lines: [{ poLine: 0, qty: "10", unitPrice: "4" }], net: "40.00", vat: "8.00" }))
      .toEqual([]);
    // the re-bill of 10 while the 10 are still billed is over what was received
    expect(matchFlags({ ...base, received: new Map([[0, 10]]), billedBefore: new Map([[0, 10]]), lines: [{ poLine: 0, qty: "10", unitPrice: "4" }], net: "40.00", vat: "8.00" }))
      .toEqual(["qty_over_received"]);
    // billed is read as at least zero: after an approved-anyway credit took a line to -90, a bill for 90 of the 10 received is still flagged
    expect(matchFlags({ ...base, received: new Map([[0, 10]]), billedBefore: new Map([[0, -90]]), lines: [{ poLine: 0, qty: "90", unitPrice: "4" }], net: "360.00", vat: "72.00", billedValuePence: BigInt(0) }))
      .toContain("qty_over_received");
    // a line not on the PO has no qty to check, and the credit names a PO, so nothing is flagged; a credit naming neither a PO nor a bill is flagged no_po (reason to approve)
    expect(matchFlags({ ...credit, lines: [{ poLine: null, qty: "100", unitPrice: "0.10" }] })).toEqual([]);
    expect(matchFlags({ ...credit, hasPo: false })).toEqual(["no_po"]);
    // naming a bill (credit room known) is not no_po
    expect(matchFlags({ ...credit, hasPo: false, creditRoom: { netPence: BigInt(1000), vatPence: BigInt(200) } })).toEqual([]);
  });
  it("a credit on a PO with no lines and no named bill: no more net than the PO has approved (500 on a 100 PO is flagged)", () => {
    const credit: MatchInput = { ...base, kind: "credit", hasPo: true, lines: [], net: "500.00", vat: "0.00", billedValuePence: BigInt(10000) };
    expect(matchFlags(credit)).toEqual(["over_credited"]);
    expect(matchFlags({ ...credit, net: "100.00" })).toEqual([]);
    expect(matchFlags({ ...credit, net: "100.01" })).toEqual(["over_credited"]);
    // nothing approved on the PO yet: any credit is over
    expect(matchFlags({ ...credit, net: "1.00", billedValuePence: BigInt(0) })).toEqual(["over_credited"]);
    // a credit with no PO and no named bill is not checked against one: no_po
    expect(matchFlags({ ...credit, hasPo: false })).toEqual(["no_po"]);
  });
  it("every flag needs a reason, no_po too (a bill with no PO is never a one-click approve)", () => {
    expect(BLOCKING_FLAGS).toEqual(MATCH_FLAGS);
    expect(needsReason(["no_po"])).toBe(true);
    expect(needsReason(["vat_differs"])).toBe(true);
    expect(needsReason(["no_line_match"])).toBe(true);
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

describe("credit room", () => {
  it("a bill's net and VAT less its approved credit notes (this one left out); nothing left once the bill is rejected or void", () => {
    const list = [bill({ id: "x", net: "100.00", vat: "20.00" }), bill({ id: "c1", kind: "credit", net: "30.00", vat: "6.00", creditsBillId: "x" }),
      bill({ id: "c2", kind: "credit", net: "50.00", creditsBillId: "x", status: "entered" }), bill({ id: "c3", kind: "credit", net: "5.00", creditsBillId: "x", status: "void" })];
    expect(creditRoom(list, "x")).toEqual({ netPence: BigInt(7000), vatPence: BigInt(1400) });
    expect(creditRoom(list, "x", "c1")).toEqual({ netPence: BigInt(10000), vatPence: BigInt(2000) });
    expect(creditRoom([bill({ id: "x", status: "rejected" })], "x")).toEqual({ netPence: BigInt(0), vatPence: BigInt(0) });
    expect(creditRoom(list, "nope")).toBeNull();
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
  const selects: string[] = [];
  const rpc = vi.fn(async (fn: string) => answers[fn] ?? { data: null, error: null });
  const from = vi.fn((table: string) => {
    const chain: Record<string, unknown> = {};
    for (const m of ["eq", "order", "ilike", "in", "is", "not"]) chain[m] = () => chain;
    chain.select = (columns: string) => { selects.push(`${table}: ${columns}`); return chain; };
    chain.maybeSingle = async () => {
      const t = tables[table];
      return Array.isArray(t) ? { data: t[0] ?? null, error: null } : { data: null, error: t?.error ?? null };
    };
    chain.range = async (start: number) => {
      const t = tables[table];
      if (t && !Array.isArray(t)) return { data: null, error: t.error };
      return { data: start === 0 ? t ?? [] : [], error: null };
    };
    return chain;
  });
  return { db: { rpc, from } as unknown as Db, rpc, selects };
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
      p_graph_attachment: null, p_request_id: "r" });
  });
  it("approve sends a reason only when given; reject and void send it trimmed", async () => {
    const { db, rpc } = fakeDb({});
    await approveBill(db, "b", null);
    expect(rpc).toHaveBeenCalledWith("approve_supplier_bill", { p_bill: "b", p_reason: null, p_without_line_match: false });
    await approveBill(db, "b", " price agreed by phone ");
    expect(rpc).toHaveBeenCalledWith("approve_supplier_bill", { p_bill: "b", p_reason: "price agreed by phone", p_without_line_match: false });
    await approveBill(db, "b", "checked against the PO", true);
    expect(rpc).toHaveBeenCalledWith("approve_supplier_bill", { p_bill: "b", p_reason: "checked against the PO", p_without_line_match: true });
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
  it("loadMatchContext: two approved bills with the same qty both count, approved credit notes give qty and value back", async () => {
    const { db, selects } = fakeDb({}, {
      purchase_orders: [{ id: "po", po_ref: "PO-1", supplier: "Acme", status: "issued", items, vat_enabled: true }],
      goods_receipts: [{ id: "g" }],
      goods_receipt_lines: [{ id: "gl", goods_receipt_id: "g", po_line_index: 0, qty_received: 10 }],
      supplier_bills: [{ id: "b1", kind: "bill", net: "20.00" }, { id: "b2", kind: "bill", net: "20.00" }, { id: "c1", kind: "credit", net: "8.00" }, { id: "me", kind: "bill", net: "4.00" }],
      supplier_bill_lines: [
        { id: "l1", supplier_bill_id: "b1", po_line_index: 0, qty: "5" }, { id: "l2", supplier_bill_id: "b2", po_line_index: 0, qty: "5" },
        { id: "l3", supplier_bill_id: "c1", po_line_index: 0, qty: "2" },
      ],
    });
    const ctx = await loadMatchContext(db, "po", "me");
    expect(ctx.status === "ready" && [ctx.value.received.get(0), ctx.value.billedBefore.get(0), ctx.value.billedValuePence]).toEqual([10, 8, BigInt(3200)]);
    expect(selects).toContain("supplier_bill_lines: id, supplier_bill_id, po_line_index, qty");
  });
  it("loadBills: rows with lines, missing table, other error", async () => {
    const row = { id: "b", kind: "bill", supplier_name: "Acme", supplier_ref: "1", bill_date: "2026-11-01", entered_at: "2026-11-01T00:00:00Z", net: "1", vat: "0", total: "1", match_flags: [], status: "entered" };
    const ok = await loadBills(fakeDb({}, { supplier_bills: [row], supplier_bill_lines: [{ id: "l", supplier_bill_id: "b", line_no: 0, po_line_index: null, description: "x", qty: "1", unit_price: "1", net: "1" }] }).db, { all: true });
    expect(ok.status === "ready" && ok.value[0].lines.length).toBe(1);
    expect((await loadBills(fakeDb({}, { supplier_bills: { error: { code: "42P01" } } }).db, { all: true })).status).toBe("unavailable");
    expect((await loadBills(fakeDb({}, { supplier_bills: { error: { code: "42501" } } }).db, { all: true })).status).toBe("error");
  });
});
