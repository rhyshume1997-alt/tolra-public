// Boundary: the pure rules and database calls of Supplier quotes (Track F, p194): row parsing, exact totals, the side-by-side comparison,
// the draft PO made from a quote (prices copied exactly, always a draft, one PO per press), and that the store sends exactly p194's argument names.
import { describe, expect, it, vi } from "vitest";

import { draftPoHeader, makeDraftPoFromQuote, poPriceProblem, type MakePoSteps } from "@/lib/supplier-quotes/make-po";
import { type SupplierQuote, compareQuotes, needKey, quoteTotalPence, rowToQuote, rowToQuoteLine, unitCost } from "@/lib/supplier-quotes/quotes";
import { chooseQuote, linkQuotePo, loadQuotes, recordQuote, withdrawQuote } from "@/lib/supplier-quotes/store";
import type { Db } from "@/lib/supplier-side/db";

const today = "2026-12-07";
let n = 0;
function q(over: Partial<SupplierQuote> & { prices?: [string, string][] } = {}): SupplierQuote {
  n += 1;
  const { prices = [["3", "12.50"]], ...rest } = over;
  const lines = prices.map(([qty, unitPrice], i) => {
    const net = rowToQuoteLine({ id: `l${n}-${i}`, line_no: i, description: `Line ${i}`, qty, unit_price: unitPrice, net: (Math.round(Number(qty) * Number(unitPrice) * 100) / 100).toFixed(2) });
    if (!net) throw new Error("bad line");
    return net;
  });
  return {
    id: `q${n}`, supplierId: null, supplierName: `Supplier ${n}`, supplierRef: null, quoteDate: "2026-12-01", validUntil: null, leadTimeDays: null,
    need: "25mm EN8 bar", jobId: null, forPurchaseOrderId: null, filedDocumentId: null, inboundEmailId: null, status: "open", chosenPoId: null,
    recordedAt: `2026-12-0${Math.min(n, 9)}T10:00:00Z`, withdrawReason: null, lines, ...rest,
  };
}

describe("rows", () => {
  const row = { id: "a", supplier_name: "Acme", need: "Bar", quote_date: "2026-12-01", recorded_at: "2026-12-01T09:00:00Z", status: "open", lead_time_days: 4 };
  it("a quote row is read; anything that does not look like one is refused, never guessed", () => {
    expect(rowToQuote(row, [])).toMatchObject({ id: "a", supplierName: "Acme", leadTimeDays: 4, status: "open", chosenPoId: null });
    expect(rowToQuote({ ...row, status: "accepted" }, [])).toBeNull();
    expect(rowToQuote({ ...row, need: null }, [])).toBeNull();
    expect(rowToQuote(null, [])).toBeNull();
    expect(rowToQuoteLine({ id: "l", line_no: 0, description: "x", qty: "1", unit_price: "1", net: "abc" })).toBeNull();
    expect(rowToQuoteLine({ id: "l", line_no: 0, description: "x", qty: "1.000", unit_price: "0.3333", net: "0.33" })?.net).toBe("0.33");
  });
  it("totals are summed in whole pence", () => {
    expect(quoteTotalPence(q({ prices: [["3", "0.10"], ["3", "0.20"]] }))).toBe(BigInt(90));
    expect(needKey("  25mm  EN8 Bar ")).toBe("25mm en8 bar");
  });
});

describe("compare", () => {
  it("groups by need (case and spaces ignored), cheapest first, marks cheapest and fastest; withdrawn quotes are left out", () => {
    const a = q({ need: "Plate 10mm", prices: [["1", "100"]], leadTimeDays: 10 });
    const b = q({ need: "plate  10MM", prices: [["1", "90"]], leadTimeDays: 3 });
    const c = q({ need: "Plate 10mm", prices: [["1", "80"]], status: "withdrawn" });
    const [group] = compareQuotes([a, b, c], today);
    expect(group.quotes.map((x) => x.quote.id)).toEqual([b.id, a.id]);
    expect(group.quotes[0]).toMatchObject({ total: "90.00", cheapest: true, fastest: true, expired: false });
    expect(group.quotes[1]).toMatchObject({ cheapest: false, fastest: false });
  });
  it("cheapest is marked only when the quotes are like for like (the same line quantities); then it is the lowest total", () => {
    const same = compareQuotes([q({ need: "Nuts", prices: [["10", "2"]] }), q({ need: "Nuts", prices: [["10", "1"]] })], today)[0];
    expect(same.likeForLike).toBe(true);
    expect(same.quotes.map((x) => [x.total, x.unitCost, x.cheapest])).toEqual([["10.00", "1.0000", true], ["20.00", "2.0000", false]]);
    // equal totals: both are cheapest
    const tie = compareQuotes([q({ need: "Washers", prices: [["10", "1"]] }), q({ need: "Washers", prices: [["10", "1"]] })], today)[0];
    expect(tie.quotes.map((x) => x.cheapest)).toEqual([true, true]);
    // the same line quantities in a different order are still like for like
    const reordered = compareQuotes([q({ need: "Kit", prices: [["10", "20"], ["100", "1"]] }), q({ need: "Kit", prices: [["100", "1"], ["10", "15"]] })], today)[0];
    expect(reordered.likeForLike).toBe(true);
    expect(reordered.quotes.map((x) => [x.total, x.cheapest])).toEqual([["250.00", true], ["300.00", false]]);
    // carriage is spread over the goods (the main line is the largest qty)
    expect(unitCost(q({ prices: [["1000", "0.10"], ["1", "20"]] }))).toBe("0.1200");
  });
  it("different lines or quantities: no quote is marked cheapest and no cost per unit is shown; the totals are compared", () => {
    // 10 plates at 20 plus 100 fixings at 1 (300.00) against 10 plates at 15 (150.00): spreading the total over the fixings
    // would show 3.00 a unit against 15.00 a unit, and mark the wrong one
    const a = q({ need: "Plates", prices: [["10", "20"], ["100", "1"]] });
    const b = q({ need: "Plates", prices: [["10", "15"]] });
    const [group] = compareQuotes([a, b], today);
    expect(group.likeForLike).toBe(false);
    expect(group.quotes.map((x) => [x.quote.id, x.total, x.unitCost, x.cheapest])).toEqual([[b.id, "150.00", null, false], [a.id, "300.00", null, false]]);
    // 1,000 bolts at 10p and 500 at 15p: different quantities, totals compared, nothing marked
    const bolts = compareQuotes([q({ need: "M8 bolts", prices: [["1000", "0.10"]] }), q({ need: "M8 bolts", prices: [["500", "0.15"]] })], today)[0];
    expect(bolts.likeForLike).toBe(false);
    expect(bolts.quotes.map((x) => [x.total, x.cheapest])).toEqual([["75.00", false], ["100.00", false]]);
  });
  it("an expired quote with other quantities does not stop the live quotes being like for like", () => {
    const old = q({ need: "Pins", prices: [["50", "1"]], validUntil: "2026-12-01" });
    const x = q({ need: "Pins", prices: [["10", "3"]] });
    const y = q({ need: "Pins", prices: [["10", "2"]] });
    const [group] = compareQuotes([old, x, y], today);
    expect(group.likeForLike).toBe(true);
    expect(group.quotes.map((r) => [r.quote.id, r.cheapest])).toEqual([[y.id, true], [x.id, false], [old.id, false]]);
  });
  it("an expired quote goes last and is never cheapest; one live quote is not marked", () => {
    const old = q({ need: "Hex", prices: [["1", "1"]], validUntil: "2026-12-01" });
    const live = q({ need: "Hex", prices: [["1", "50"]], leadTimeDays: 2 });
    const [group] = compareQuotes([old, live], today);
    expect(group.quotes.map((x) => [x.quote.id, x.expired, x.cheapest, x.fastest])).toEqual([[live.id, false, false, false], [old.id, true, false, false]]);
  });
  it("needs with the newest quote come first; the comparison never changes a price", () => {
    const first = q({ need: "Older", recordedAt: "2026-11-01T00:00:00Z" });
    const second = q({ need: "Newer", recordedAt: "2026-12-05T00:00:00Z", prices: [["2", "3.3333"]] });
    const groups = compareQuotes([first, second], today);
    expect(groups.map((g) => g.need)).toEqual(["Newer", "Older"]);
    expect(groups[0].quotes[0].quote.lines[0].unitPrice).toBe("3.3333");
  });
});

describe("make PO from a quote", () => {
  const vat = { registered: true, choice: "20" as const };
  it("the header is a DRAFT, the supplier's own prices copied exactly, the job only when migration 124 is there", () => {
    const quote = q({ supplierName: "Acme", supplierRef: "Q-9", jobId: "job-1", need: "Bar", prices: [["3", "12.5"], ["0.5", "3.3333"]] });
    const h = draftPoHeader(quote, vat, true, today);
    expect(h).toMatchObject({ supplier: "Acme", order_date: today, status: "draft", vat_enabled: true, job_id: "job-1", quote_id: null, notes: "From supplier quote Q-9: Bar" });
    expect((h.items as { qty: number; unit_price: number; vat_pct: number }[]).map((i) => [i.qty, i.unit_price, i.vat_pct])).toEqual([[3, 12.5, 20], [0.5, 3.3333, 20]]);
    expect(draftPoHeader(quote, vat, false, today)).not.toHaveProperty("job_id");
  });
  function steps(over: Partial<MakePoSteps> = {}) {
    const s = {
      createPo: vi.fn(async () => ({ poRef: "PO-0042" })), findPoId: vi.fn(async () => "po-id"),
      link: vi.fn(async () => ({ ok: true as const, value: {} })), has124: true, today, ...over,
    };
    return s as typeof s & MakePoSteps;
  }
  it("saves one draft through today's path with this press's request id, then links it", async () => {
    const s = steps();
    const quote = q();
    expect(await makeDraftPoFromQuote(s, quote, vat, "req-1")).toEqual({ ok: true, poRef: "PO-0042", poId: "po-id", linked: true });
    expect(s.createPo).toHaveBeenCalledTimes(1);
    expect(s.createPo).toHaveBeenCalledWith(expect.objectContaining({ status: "draft" }), "req-1");
    expect(s.findPoId).toHaveBeenCalledWith("PO-0042");
    expect(s.link).toHaveBeenCalledWith(quote.id, "po-id");
  });
  it("an expired quote needs the person's confirm first; the draft then says it had expired", async () => {
    const s = steps();
    const old = q({ validUntil: "2026-12-01", supplierRef: "Q-1", need: "Bar" });
    expect(await makeDraftPoFromQuote(s, old, vat, "r")).toMatchObject({ ok: false, expired: true });
    expect(s.createPo).not.toHaveBeenCalled();
    expect(await makeDraftPoFromQuote(s, old, vat, "r", { acceptExpired: true })).toMatchObject({ ok: true, poRef: "PO-0042" });
    expect(s.createPo).toHaveBeenCalledWith(expect.objectContaining({ status: "draft", notes: "From supplier quote Q-1 (expired 2026-12-01: check the prices with the supplier): Bar" }), "r");
    expect(draftPoHeader(q({ validUntil: today, need: "Bar" }), vat, true, today).notes).toBe("From supplier quote: Bar");
  });
  it("a price to more than 2 places is never copied (a PO holds pence): the line is named and nothing is saved", async () => {
    const s = steps();
    // 1,000 x £0.0255 would print "£0.03" against a £25.50 line; 1,000 x £0.004 would print "£0.00" against £4.00
    for (const price of ["0.0255", "0.004"]) {
      const quote = q({ prices: [["10", "2.50"], ["1000", price]] });
      const result = await makeDraftPoFromQuote(s, quote, vat, "r");
      expect(result).toMatchObject({ ok: false });
      expect(result.ok === false && result.message).toContain(`Line 2 (Line 1) is priced at £${price} a unit`);
    }
    expect(s.createPo).not.toHaveBeenCalled();
    // trailing zeros as the database returns them are pence
    expect(poPriceProblem(q({ prices: [["1000", "0.0200"], ["1", "12.5000"]] }))).toBeNull();
    expect(await makeDraftPoFromQuote(s, q({ prices: [["1000", "0.0200"]] }), vat, "r")).toMatchObject({ ok: true });
  });
  it("after a failed link the next press only links the PO already made: never a second PO", async () => {
    const failing = steps({ link: vi.fn(async () => ({ ok: false as const, message: "Try again.", unavailable: false as const })) });
    const quote = q();
    const first = await makeDraftPoFromQuote(failing, quote, vat, "req-1");
    expect(first).toEqual({ ok: true, poRef: "PO-0042", poId: "po-id", linked: false, linkMessage: "Try again." });
    const again = steps();
    expect(await makeDraftPoFromQuote(again, quote, vat, "req-1", { madePo: { poRef: "PO-0042", poId: "po-id" } })).toEqual({ ok: true, poRef: "PO-0042", poId: "po-id", linked: true });
    expect(again.createPo).not.toHaveBeenCalled();
    expect(again.link).toHaveBeenCalledWith(quote.id, "po-id");
  });
  it("refuses a withdrawn quote or one that already has its PO, before anything is saved", async () => {
    const s = steps();
    expect(await makeDraftPoFromQuote(s, q({ status: "withdrawn" }), vat, "r")).toMatchObject({ ok: false });
    expect(await makeDraftPoFromQuote(s, q({ status: "chosen", chosenPoId: "x" }), vat, "r")).toMatchObject({ ok: false });
    expect(s.createPo).not.toHaveBeenCalled();
  });
  it("a line that can't go on a PO, or a failed save, changes nothing; a failed link says so and keeps the PO", async () => {
    const s = steps();
    const bad = q();
    bad.lines[0] = { ...bad.lines[0], description: " " };
    expect(await makeDraftPoFromQuote(s, bad, vat, "r")).toMatchObject({ ok: false });
    expect(s.createPo).not.toHaveBeenCalled();
    const failing = steps({ createPo: vi.fn(async () => { throw new Error("boom"); }) });
    expect(await makeDraftPoFromQuote(failing, q(), vat, "r")).toEqual({ ok: false, message: "Couldn't save the purchase order. Nothing was changed; try again." });
    expect(failing.link).not.toHaveBeenCalled();
    const lost = steps({ findPoId: vi.fn(async () => null) });
    expect(await makeDraftPoFromQuote(lost, q(), vat, "r")).toMatchObject({ ok: false });
    expect(lost.link).not.toHaveBeenCalled();
    const unlinked = steps({ link: vi.fn(async () => ({ ok: false as const, message: "nope", unavailable: false })) });
    expect(await makeDraftPoFromQuote(unlinked, q(), vat, "r")).toEqual({ ok: true, poRef: "PO-0042", poId: "po-id", linked: false, linkMessage: "nope" });
  });
});

function fakeDb(answers: Record<string, { data?: unknown; error?: unknown }>, tables: Record<string, unknown[] | { error: unknown }> = {}) {
  const rpc = vi.fn(async (...call: [string, unknown?]) => answers[call[0]] ?? { data: null, error: null });
  const from = vi.fn((table: string) => {
    const chain: Record<string, unknown> = {};
    for (const m of ["select", "eq", "order", "in"]) chain[m] = () => chain;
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
  it("record sends p194's argument names, prices exactly as typed, lead time only when it is a whole number", async () => {
    const { db, rpc } = fakeDb({ record_supplier_quote: { data: { supplier_quote_id: "q", status: "open" } } });
    const result = await recordQuote(db, {
      supplierName: " Acme ", supplierRef: "", quoteDate: "2026-12-01", validUntil: null, leadTimeDays: "5", need: " Bar ", jobId: null, purchaseOrderId: null,
      lines: [{ description: " Bar ", qty: "3", unitPrice: "12.5000" }], filedDocumentId: null, requestId: "r",
    });
    expect(result.ok).toBe(true);
    expect(rpc).toHaveBeenCalledWith("record_supplier_quote", {
      p_supplier: null, p_supplier_name: "Acme", p_supplier_ref: null, p_quote_date: "2026-12-01", p_valid_until: null, p_lead_time_days: 5, p_need: "Bar",
      p_job: null, p_po: null, p_lines: [{ description: "Bar", qty: "3", unit_price: "12.5000" }], p_filed_document: null, p_inbound_email: null,
      p_graph_attachment: null, p_request_id: "r",
    });
    await recordQuote(db, { supplierName: "A", supplierRef: "", quoteDate: "2026-12-01", validUntil: null, leadTimeDays: "2.5", need: "x", jobId: null, purchaseOrderId: null, lines: [], filedDocumentId: null, requestId: "r2" });
    expect(rpc.mock.calls[1][1]).toMatchObject({ p_lead_time_days: null });
  });
  it("choose, link and withdraw call their own functions; a refusal comes back in plain words", async () => {
    const { db, rpc } = fakeDb({ withdraw_supplier_quote: { error: { code: "22023", hint: "bad_reason", message: "x" } } });
    await chooseQuote(db, "q");
    expect(rpc).toHaveBeenCalledWith("choose_supplier_quote", { p_quote: "q" });
    await linkQuotePo(db, "q", "po");
    expect(rpc).toHaveBeenCalledWith("link_supplier_quote_po", { p_quote: "q", p_po: "po" });
    expect(await withdrawQuote(db, "q", " no ")).toMatchObject({ ok: false, message: "Give a reason (3 to 500 characters)." });
    expect(rpc).toHaveBeenCalledWith("withdraw_supplier_quote", { p_quote: "q", p_reason: "no" });
  });
  it("load joins the lines to their quote; a missing table is 'not available yet'", async () => {
    const { db } = fakeDb({}, {
      supplier_quotes: [{ id: "a", supplier_name: "Acme", need: "Bar", quote_date: "2026-12-01", recorded_at: "2026-12-01T09:00:00Z", status: "open" }],
      supplier_quote_lines: [{ id: "l1", supplier_quote_id: "a", line_no: 1, description: "Cut", qty: "1", unit_price: "2", net: "2.00" },
        { id: "l0", supplier_quote_id: "a", line_no: 0, description: "Bar", qty: "3", unit_price: "12.5", net: "37.50" }],
    });
    const loaded = await loadQuotes(db);
    expect(loaded.status).toBe("ready");
    if (loaded.status === "ready") expect(loaded.value[0].lines.map((l) => l.description)).toEqual(["Bar", "Cut"]);
    const { db: missing } = fakeDb({}, { supplier_quotes: { error: { code: "42P01", message: "relation does not exist" } } });
    expect((await loadQuotes(missing)).status).toBe("unavailable");
  });
});
