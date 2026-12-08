// Boundary: goods in (Track F, p191): the pure line rules, the store's calls and its unavailable-versus-error split, the switches and the inbox
// link parser. Uses fakes only; never a real database.
import { describe, expect, it, vi } from "vitest";

import { canBookIn, fullyReceived, latestPoRow, lineProgress, orderedQty, planReceipt, prefillOutstanding, voidableReceiptId, type GoodsReceipt } from "@/lib/goods-in/receipts";
import { loadReceipts, receiveInFull, receiveLines, receiveManyInFull, rowToReceipt, voidReceipt } from "@/lib/goods-in/store";
import { filedDocumentPath, filedDocumentProblem, fileDocument } from "@/lib/filed-documents";
import { isNotAvailableYet, isRpcMissing, NOT_AVAILABLE_YET, OUTCOME_UNKNOWN, SWITCHED_OFF, supplierSideErrorMessage, type Db } from "@/lib/supplier-side/db";
import { graphAttachmentId, inboxLinkForPo, inboxLinkFromQuery, inboxLinkHref } from "@/lib/supplier-side/email-link";
import { GOODS_IN_ON_MARKER, SUPPLIER_SIDE_SWITCHES, canSwitchSupplierSide, canUseSupplierSide, supplierSideSwitchChange, switchOn } from "@/lib/supplier-side/switches";

const items = [
  { description: "Stainless bar 25mm", qty: 10, unit_price: 4 },
  { description: "  ", qty: 3, unit_price: 1 },
  { description: "Brass hex", qty: 5, unit_price: 2 },
  { description: "Delivery", unit_price: 15 },
];
const receipt = (over: Partial<GoodsReceipt> = {}): GoodsReceipt => ({
  id: "r1", grnNo: "GRN-0001", receivedOn: "2026-12-01", supplierDnRef: null, supplierDnAttachmentId: null, inboundEmailId: null, inFull: false,
  overDeliveryAccepted: false, poStatusBefore: "sent", poStatusAfter: "partial_received", receivedAt: "2026-12-01T10:00:00Z", voidedAt: null, voidReason: null,
  lines: [{ id: "l1", lineIndex: 0, description: "Stainless bar 25mm", qtyOrdered: 10, qtyReceived: 4 }], ...over,
});

describe("line rules", () => {
  it("the ordered qty matches the SQL: a missing or unreadable qty counts as 1", () => {
    expect(orderedQty({ qty: 10 })).toBe(10);
    expect(orderedQty({ qty: 2.5 })).toBe(2.5);
    expect(orderedQty({})).toBe(1);
    expect(orderedQty({ qty: -3 })).toBe(1);
    expect(orderedQty({ qty: "7" as unknown as number })).toBe(7);
  });
  it("lines without a description are skipped; the index is the position in the stored array; void receipts count for nothing", () => {
    const progress = lineProgress(items, [receipt(), receipt({ id: "r2", voidedAt: "2026-12-02T00:00:00Z", lines: [{ id: "l2", lineIndex: 2, description: "Brass hex", qtyOrdered: 5, qtyReceived: 5 }] })]);
    expect(progress.map((l) => [l.index, l.ordered, l.received, l.outstanding])).toEqual([[0, 10, 4, 6], [2, 5, 0, 5], [3, 1, 0, 1]]);
    expect(fullyReceived(progress)).toBe(false);
    expect(prefillOutstanding(progress)).toEqual({ 0: "6", 2: "5", 3: "1" });
  });
  it("a PO with no lines is never 'fully received' by lines (it is booked in whole)", () => {
    expect(fullyReceived(lineProgress([], []))).toBe(false);
  });
  it("plans a partial receipt, flags over-delivery, refuses bad quantities", () => {
    const progress = lineProgress(items, [receipt()]);
    expect(planReceipt(progress, { 0: "2", 2: "" })).toEqual({ lines: [{ line: 0, qty: 2 }], problems: [], over: [] });
    expect(planReceipt(progress, { 0: "7" }).over).toEqual([0]);
    // Exact thousandths, as the SQL: ordered 0.3, received 0.1, 0.2 more is not over.
    const tenths = [{ index: 0, description: "Shim", ordered: 0.3, received: 0.1, outstanding: 0.2 }];
    expect(planReceipt(tenths, { 0: "0.2" }).over).toEqual([]);
    expect(planReceipt(tenths, { 0: "0.201" }).over).toEqual([0]);
    for (const bad of ["0", "-1", "1.2345", "abc", "1e3"]) expect(planReceipt(progress, { 0: bad }).problems.length).toBe(1);
    expect(planReceipt(progress, {}).problems).toEqual(["Enter the quantity received on at least one line."]);
  });
  it("only the latest live receipt can be voided, and only while the PO still shows what it set", () => {
    const older = receipt();
    const newer = receipt({ id: "r2", receivedAt: "2026-12-03T10:00:00Z", poStatusAfter: "received" });
    expect(voidableReceiptId([older, newer], "received")).toBe("r2");
    expect(voidableReceiptId([older, newer], "cancelled")).toBeNull();
    expect(voidableReceiptId([older, { ...newer, voidedAt: "x" }], "partial_received")).toBe("r1");
    expect(voidableReceiptId([], "sent")).toBeNull();
  });
  it("only issued, sent, confirmed or part-received POs can be booked in", () => {
    expect(["issued", "sent", "confirmed", "partial_received", "Sent"].every(canBookIn)).toBe(true);
    expect(["draft", "received", "cancelled", "", null].some(canBookIn)).toBe(false);
  });
});

function fakeDb(answers: Record<string, { data?: unknown; error?: unknown }>, tables: Record<string, unknown[] | { error: unknown }> = {}) {
  const rpc = vi.fn(async (fn: string) => answers[fn] ?? { data: null, error: null });
  const from = vi.fn((table: string) => {
    const chain = {
      select: () => chain, eq: () => chain, order: () => chain,
      range: async (start: number) => {
        const t = tables[table];
        if (t && !Array.isArray(t)) return { data: null, error: t.error };
        return { data: start === 0 ? t ?? [] : [], error: null };
      },
    };
    return chain;
  });
  return { db: { rpc, from } as unknown as Db, rpc };
}

describe("store", () => {
  it("receiveLines sends exactly the p191 argument names", async () => {
    const { db, rpc } = fakeDb({ receive_purchase_order_lines: { data: { grn_no: "GRN-0001", po_status: "partial_received" } } });
    const result = await receiveLines(db, { purchaseOrderId: "po", lines: [{ line: 0, qty: 2 }], receivedOn: "2026-12-07", supplierDnRef: " DN1 ", dnAttachmentId: null, acceptOver: false, inboundEmailId: "e", graphAttachmentId: null, requestId: "rq" });
    expect(result).toEqual({ ok: true, value: { grn_no: "GRN-0001", po_status: "partial_received" } });
    expect(rpc).toHaveBeenCalledWith("receive_purchase_order_lines", {
      p_po: "po", p_lines: [{ line: 0, qty: 2 }], p_received_on: "2026-12-07", p_supplier_dn_ref: "DN1", p_dn_attachment: null, p_inbound_email: "e",
      p_graph_attachment: null, p_accept_over: false, p_request_id: "rq",
    });
  });
  it("a network error never says nothing was changed: the reply may have been lost after the save, so it says so and asks for a re-read", async () => {
    const lost = await receiveInFull(fakeDb({ receive_purchase_order_in_full: { error: { message: "Failed to fetch" } } }).db, "po", "rq");
    expect(lost).toEqual({ ok: false, message: OUTCOME_UNKNOWN, unavailable: false, outcomeUnknown: true });
    expect(OUTCOME_UNKNOWN).toBe("We couldn't tell whether this was saved. Check the list below before trying again.");
    expect(OUTCOME_UNKNOWN).not.toMatch(/nothing was changed/i);
    expect(supplierSideErrorMessage({ message: "NetworkError when attempting to fetch resource." }, {}, "f")).toBe(OUTCOME_UNKNOWN);
    // a refusal from the database is a real answer: nothing is re-read
    const refused = await receiveInFull(fakeDb({ receive_purchase_order_in_full: { error: { code: "55000", hint: "not_receivable", message: "x" } } }).db, "po", "rq");
    expect(refused.ok === false && refused.outcomeUnknown).toBeUndefined();
  });
  it("a refused change is shown in plain words from its hint; the switch and a missing function have their own words", async () => {
    const { db } = fakeDb({ receive_purchase_order_in_full: { error: { code: "55000", hint: "not_receivable", message: "x" } } });
    const refused = await receiveInFull(db, "po", "rq");
    expect(refused.ok).toBe(false);
    expect(!refused.ok && refused.message).toContain("can't be booked in");
    expect(supplierSideErrorMessage({ code: "42501", hint: "switch_off" }, {}, "f")).toBe(SWITCHED_OFF);
    expect(supplierSideErrorMessage({ code: "PGRST202", message: "Could not find the function" }, {}, "f")).toBe(NOT_AVAILABLE_YET);
    expect(supplierSideErrorMessage({ code: "XX000", message: "select * from secret" }, {}, "fallback")).toBe("fallback");
  });
  it("Mark received for many: unavailable on the first call means nothing changed (the page falls back); later failures are listed", async () => {
    const missing = fakeDb({ receive_purchase_order_in_full: { error: { code: "PGRST202", message: "Could not find the function public.receive_purchase_order_in_full in the schema cache" } } });
    expect(await receiveManyInFull(missing.db, ["a", "b"])).toEqual({ status: "unavailable" });
    expect(missing.rpc).toHaveBeenCalledTimes(1);
    const rpc = vi.fn().mockResolvedValueOnce({ data: { grn_no: "GRN-0001" }, error: null }).mockResolvedValueOnce({ data: null, error: { code: "55000", hint: "not_receivable" } });
    const mixed = await receiveManyInFull({ rpc, from: vi.fn() } as unknown as Db, ["a", "b"]);
    expect(mixed.status === "done" && mixed.booked).toEqual(["a"]);
    expect(mixed.status === "done" && mixed.failed.map((f) => f.id)).toEqual(["b"]);
  });
  it("falls back to today's Mark received only when the function called is the one missing", async () => {
    const inside = fakeDb({ receive_purchase_order_in_full: { error: { code: "42883", message: "function public.goods_in_line_qty(jsonb) does not exist" } } });
    const r = await receiveManyInFull(inside.db, ["a"]);
    expect(r.status).toBe("done");
    expect(r.status === "done" && r.failed[0].message).not.toBe(NOT_AVAILABLE_YET);
    expect(isRpcMissing({ code: "42883", message: "function public.receive_purchase_order_in_full(uuid, date, text, uuid, uuid, text, uuid) does not exist" }, "receive_purchase_order_in_full")).toBe(true);
    expect(isRpcMissing({ code: "42883", message: "function public.goods_in_line_qty(jsonb) does not exist" }, "receive_purchase_order_in_full")).toBe(false);
    expect(isRpcMissing({ code: "42P01", message: "relation \"public.goods_receipts\" does not exist" }, "receive_purchase_order_in_full")).toBe(false);
    expect(isRpcMissing({ code: "PGRST202", message: "Could not find the function" }, "x")).toBe(true);
  });
  it("void sends the trimmed reason", async () => {
    const { db, rpc } = fakeDb({});
    await voidReceipt(db, "g", "  wrong PO  ");
    expect(rpc).toHaveBeenCalledWith("void_goods_receipt", { p_grn: "g", p_reason: "wrong PO" });
  });
  it("reads receipts with their lines; a missing table is unavailable, any other error is an error, a bad row makes the read an error", async () => {
    const row = { id: "r1", grn_no: "GRN-0001", received_on: "2026-12-01", supplier_dn_ref: null, supplier_dn_attachment_id: null, inbound_email_id: null, in_full: false, over_delivery_accepted: false, po_status_before: "sent", po_status_after: "partial_received", received_at: "2026-12-01T10:00:00Z", voided_at: null, void_reason: null };
    const ok = fakeDb({}, { goods_receipts: [row], goods_receipt_lines: [{ id: "l1", goods_receipt_id: "r1", po_line_index: 0, description: "Bar", qty_ordered: "10.000", qty_received: "4.000" }] });
    const loaded = await loadReceipts(ok.db, "po");
    expect(loaded.status === "ready" && loaded.value[0].lines[0].qtyReceived).toBe(4);
    expect((await loadReceipts(fakeDb({}, { goods_receipts: { error: { code: "42P01" } } }).db, "po")).status).toBe("unavailable");
    expect((await loadReceipts(fakeDb({}, { goods_receipts: { error: { code: "42501" } } }).db, "po")).status).toBe("error");
    expect((await loadReceipts(fakeDb({}, { goods_receipts: [{ ...row, grn_no: null }] }).db, "po")).status).toBe("error");
    expect(rowToReceipt(null, [])).toBeNull();
    expect(isNotAvailableYet({ code: "42501" })).toBe(false);
  });
});

describe("switches and the inbox link", () => {
  it("goods in is off by default, admin switches it, admin and office use it", () => {
    expect(SUPPLIER_SIDE_SWITCHES.map((s) => s.marker)).toContain(GOODS_IN_ON_MARKER);
    expect(GOODS_IN_ON_MARKER).toBe("goods-in:on");
    expect(switchOn([], GOODS_IN_ON_MARKER)).toBe(false);
    expect(switchOn(null, GOODS_IN_ON_MARKER)).toBe(false);
    expect(switchOn(["goods-in:on"], GOODS_IN_ON_MARKER)).toBe(true);
    expect(canSwitchSupplierSide("admin")).toBe(true);
    expect(["office", "workshop", "viewer", null].some(canSwitchSupplierSide)).toBe(false);
    expect(canUseSupplierSide("office")).toBe(true);
    expect(["workshop", "viewer", undefined].some(canUseSupplierSide)).toBe(false);
    expect(supplierSideSwitchChange(GOODS_IN_ON_MARKER, true)).toEqual({ add: ["goods-in:on"], remove: [] });
    expect(supplierSideSwitchChange(GOODS_IN_ON_MARKER, false)).toEqual({ add: [], remove: ["goods-in:on"] });
  });
  it("the SQL checks the same marker text", async () => {
    const { readFileSync } = await import("node:fs");
    expect(readFileSync("supabase/proposals/p191_goods_in.sql", "utf8")).toContain(`'${GOODS_IN_ON_MARKER}' = ANY (s.hidden_nav)`);
  });
  it("reads only well-formed ids from the address (the email and PO are uuids)", () => {
    const e = "11111111-2222-4333-8444-555555555555";
    expect(inboxLinkFromQuery(`?email=${e}&attachment=nope&po=${e.toUpperCase()}`)).toEqual({ inboundEmailId: e, graphAttachmentId: "nope", purchaseOrderId: e });
    expect(inboxLinkFromQuery(null)).toEqual({ inboundEmailId: null, graphAttachmentId: null, purchaseOrderId: null });
    // read once by the page before ?po= cleans the address; it applies to the PO it names, or to the one picked when it names none
    const other = "22222222-2222-4222-8222-222222222222";
    const named = inboxLinkFromQuery(`?po=${e}&email=${e}`);
    expect(inboxLinkForPo(named, e.toUpperCase())).toEqual(named);
    expect(inboxLinkForPo(named, other)).toBeNull();
    expect(inboxLinkForPo(inboxLinkFromQuery(`?email=${e}`), other)?.inboundEmailId).toBe(e);
    expect(inboxLinkForPo(inboxLinkFromQuery(`?po=${e}`), e)).toBeNull();
    expect(inboxLinkForPo(null, e)).toBeNull();
    expect(inboxLinkHref("/purchase-orders", { purchaseOrderId: e, inboundEmailId: e, graphAttachmentId: "x" })).toBe(`/purchase-orders?po=${e}&email=${e}&attachment=x`);
    expect(inboxLinkHref("/purchase-orders", { purchaseOrderId: e, graphAttachmentId: "x" })).toBe(`/purchase-orders?po=${e}`);
  });
  it("the page reads the inbox ids before ?po= cleans its address, and hands them to both panels", async () => {
    const { readFileSync } = await import("node:fs");
    const page = readFileSync("app/(dashboard)/purchase-orders/page.tsx", "utf8");
    const read = page.indexOf("inboxLinkFromQuery(window.location.search)");
    expect(read).toBeGreaterThan(0);
    expect(read).toBeLessThan(page.indexOf("window.history.replaceState"));
    expect(page).toMatch(/const \[inboxLink\] = useState\(\(\) =>/);
    expect(page).toMatch(/<GoodsInPanel [^>]*inboxLink=\{inboxLink\}/);
  });
  it("the open PO follows the reloaded list (Book in or Void shows the new status at once)", () => {
    const opened = { id: "a", status: "sent" };
    expect(latestPoRow(opened, [{ id: "b", status: "sent" }, { id: "a", status: "partial_received" }])).toEqual({ id: "a", status: "partial_received" });
    expect(latestPoRow(opened, [])).toBe(opened);
    expect(latestPoRow(null, [opened])).toBeNull();
  });
  it("the attachment is Track C's Graph id: text up to 1,024, kept exactly as given, only with an email", () => {
    const e = "11111111-2222-4333-8444-555555555555";
    const graph = "AAMkAGI2THVSAAA+b/c=";
    const href = inboxLinkHref("/purchase-orders", { inboundEmailId: e, graphAttachmentId: graph });
    expect(href).toBe(`/purchase-orders?email=${e}&attachment=${encodeURIComponent(graph)}`);
    expect(inboxLinkFromQuery(href.split("?")[1])).toEqual({ inboundEmailId: e, graphAttachmentId: graph, purchaseOrderId: null });
    expect(inboxLinkFromQuery(`?attachment=${encodeURIComponent(graph)}`).graphAttachmentId).toBeNull();
    expect(graphAttachmentId(" " + "a".repeat(1024) + " ")).toBe("a".repeat(1024));
    expect(graphAttachmentId("a".repeat(1025))).toBeNull();
    expect(graphAttachmentId("   ")).toBeNull();
    expect(graphAttachmentId("a\u0000b")).toBeNull();
    expect(graphAttachmentId(null)).toBeNull();
  });
});

describe("filed documents", () => {
  const file = (over: Partial<File> = {}) => ({ name: "bill 12.pdf", type: "application/pdf", size: 100, ...over }) as File;
  it("paths go in the kind's folder; limits match the bucket", () => {
    expect(filedDocumentPath("org", "supplier_bill", "a/b/bill 12.pdf", 5)).toBe("org/supplier-bill/5-bill 12.pdf");
    expect(filedDocumentProblem(file())).toBeNull();
    expect(filedDocumentProblem(file({ type: "text/plain" }))).toContain("only PDF");
    expect(filedDocumentProblem(file({ size: 21 * 1024 * 1024 }))).toContain("20 MB");
  });
  it("removes the upload again when the row can't be saved", async () => {
    const remove = vi.fn(async () => ({ data: [{}], error: null }));
    const client = {
      storage: { from: () => ({ upload: async () => ({ error: null }), remove, createSignedUrl: async () => ({ data: null, error: null }) }) },
      from: () => ({ insert: () => ({ select: () => ({ single: async () => ({ data: null, error: { code: "42501" } }) }) }) }),
    };
    await expect(fileDocument(client, "org", "complaint", file())).rejects.toThrow("couldn't be filed");
    expect(remove).toHaveBeenCalledTimes(1);
  });
});
