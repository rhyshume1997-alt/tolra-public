/**
 * An amount above what an invoice owes (p207): the arithmetic, the question, which database function is used, what a missing function says,
 * and that every other figure (screen, PDF, statement, aged debt, reminders, year-end) reads an overpaid invoice the same way.
 */
import { createElement } from "react";
import { renderToBuffer } from "@react-pdf/renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ calls: [] as { name: string; args: Record<string, unknown> }[], answer: (() => ({ data: null, error: null })) as (name: string) => { data: unknown; error: unknown } }));
vi.mock("@/lib/supabase", () => ({ supabase: { rpc: async (name: string, args: Record<string, unknown>) => { h.calls.push({ name, args }); return h.answer(name); } }, isSupabaseConfigured: true }));

import { InvoicePDF, type InvoicePdfData } from "@/components/pdf/InvoicePDF";
import { computePdfTotals } from "@/components/pdf/pdf-totals";
import { agedDebtors } from "@/lib/aged-debtors";
import { JNR_PROFILE } from "@/lib/company";
import { FUNCTION_MISSING_FOR_MS, databaseHasFunction, resetDatabaseFeatureCache } from "@/lib/db-features";
import { chaseCandidates, type ChaseInvoiceRow } from "@/lib/email/chase/run";
import { compactInvoiceTotals } from "@/lib/invoice-list-totals";
import { invoicePdfCredits, invoicePdfPayments } from "@/lib/invoice-pdf-data";
import { statementInvoices } from "@/lib/invoices/customer-statement-figures";
import { NEEDS_207, askAboutExtra, extraNotAllowed, extraSavedMessage, questionStands, reversalOwesExtra, sendPayment, takesExtra } from "@/lib/invoices/record-payment";
import { isDefiniteRefusal } from "@/lib/payment-attempts";
import { overpaymentOf } from "@/lib/payments";
import { balanceDue, customerCredit, owed } from "@/lib/receivables";
import { invoicePaidFigures } from "@/lib/year-end-export";
import { pdfText } from "../support/pdf-text";

const invoice = (over: Partial<Parameters<typeof sendPayment>[1]> = {}) => ({ id: "i1", reference: "INV-0012", amount: 100, amountPaid: 0, credited: 0, refunded: 0, status: "outstanding" as const, paymentUnverified: false, ...over });
const attempt = (amount: string) => ({ requestId: "r1", amount, paidOn: "2026-12-01", method: "BACS", reference: "" });
const missing = { data: null, error: { code: "PGRST202", message: "Could not find the function public.record_invoice_overpayment in the schema cache" } };
const there = { data: null, error: { code: "22023", message: "A request id is required." } };

beforeEach(() => { h.calls = []; h.answer = () => there; resetDatabaseFeatureCache(); });

describe("overpaymentOf", () => {
  it("is the part above the balance, in whole pence, never below 0", () => {
    expect(overpaymentOf(150, 100)).toBe(50);
    expect(overpaymentOf(100, 100)).toBe(0);
    expect(overpaymentOf(99.99, 100)).toBe(0);
    expect(overpaymentOf(100.01, 100)).toBe(0.01);
    expect(overpaymentOf(0.3, 0.1)).toBe(0.2);
    expect(overpaymentOf(20, 0)).toBe(20);
    expect(overpaymentOf(20, -50)).toBe(20); // already in credit: all of it is extra
    expect(overpaymentOf(Number.NaN, 100)).toBe(0);
  });
});

describe("is p207 there?", () => {
  it("asks with nothing filled in; a yes is remembered, a missing answer only for a few minutes", async () => {
    const start = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(start);
    h.answer = () => missing;
    expect(await databaseHasFunction("record_invoice_overpayment")).toBe(false);
    expect(await databaseHasFunction("record_invoice_overpayment")).toBe(false); // ten paid invoices opened in turn ask once
    clock.mockReturnValue(start + FUNCTION_MISSING_FOR_MS);
    h.answer = () => there;
    expect(await databaseHasFunction("record_invoice_overpayment")).toBe(true);
    expect(await databaseHasFunction("record_invoice_overpayment")).toBe(true);
    expect(h.calls.map((c) => c.name)).toEqual(["record_invoice_overpayment", "record_invoice_overpayment"]);
    expect(Object.values(h.calls[0].args).every((v) => v === null)).toBe(true);
    clock.mockRestore();
  });
  it.each([["offline", { code: "", message: "Failed to fetch" }], ["a timeout", { code: "57014", message: "canceling statement" }], ["no answer at all", null]])("%s is not a yes", async (_, error) => {
    h.answer = () => ({ data: null, error });
    expect(await databaseHasFunction("record_invoice_overpayment")).toBe(false);
  });
});

describe("the question", () => {
  it("names the extra, what is owed and what happens to it", async () => {
    const { question } = await askAboutExtra(invoice(), "150", "2026-12-01");
    expect(question).toMatchObject({ extra: 50, yes: "Yes, record £150.00" });
    expect(question!.text).toBe("That is £50.00 more than INV-0012 owes (£100.00). If the customer really paid £150.00, the extra £50.00 is kept as customer credit. It can be used on another of their invoices, or an admin can refund it.");
  });
  it("on a paid invoice says all of it is credit", async () => {
    const { question } = await askAboutExtra(invoice({ status: "paid", amountPaid: 100 }), "20.00", "2026-12-01");
    expect(question!.extra).toBe(20);
    expect(question!.text).toMatch(/^INV-0012 is already paid\. If the customer really paid another £20\.00, it is kept as customer credit\./);
  });
  it("without p207 it is refused in the words used before", async () => {
    h.answer = () => missing;
    expect(await askAboutExtra(invoice(), "150", "2026-12-01")).toEqual({ question: null, problem: "That is more than the balance due (£100.00)." });
  });
  it("payment to confirm, an old marked paid invoice and a silly amount are refused in plain words", async () => {
    expect((await askAboutExtra(invoice({ paymentUnverified: true }), "150", "2026-12-01")).problem).toMatch(/still to be confirmed/);
    expect((await askAboutExtra(invoice({ status: "paid" }), "150", "2026-12-01")).problem).toMatch(/never recorded/);
    expect((await askAboutExtra(invoice(), "100000000", "2026-12-01")).problem).toMatch(/too much/);
    expect(takesExtra(invoice({ status: "paid", amountPaid: 100 }))).toBe(true);
    expect(takesExtra(invoice({ status: "paid" }))).toBe(false);
    expect(takesExtra(invoice({ amountPaid: 50 }))).toBe(false);
    expect(extraNotAllowed(invoice())).toBeNull();
  });
  it("stops standing as soon as the amount, the date or the invoice is another one", async () => {
    const { question } = await askAboutExtra(invoice(), "150", "2026-12-01");
    const now = { reference: "INV-0012", amount: "150", paidOn: "2026-12-01" };
    expect(questionStands(question, now)).toBe(question);
    for (const change of [{ amount: "1500" }, { paidOn: "2026-12-02" }, { reference: "INV-0013" }]) expect(questionStands(question, { ...now, ...change })).toBeNull();
    expect(questionStands(null, now)).toBeNull();
  });
});

describe("which function records it", () => {
  const ok = (data: unknown) => { h.answer = () => ({ data, error: null }); };
  const client = { rpc: async (name: string, args: Record<string, unknown>) => { h.calls.push({ name, args }); return h.answer(name); } } as unknown as Parameters<typeof sendPayment>[0];

  it("up to the balance: record_invoice_payment, with the arguments it always had", async () => {
    ok({ status: "paid", amount_paid: 100, balance_due: 0 });
    expect(await sendPayment(client, invoice(), attempt("100.00"))).toEqual({ outcome: { status: "paid", amountPaid: 100, balance: 0 }, error: null });
    expect(h.calls).toEqual([{ name: "record_invoice_payment", args: { p_request_id: "r1", p_invoice: "i1", p_amount: 100, p_paid_on: "2026-12-01", p_method: "BACS", p_reference: null } }]);
  });
  it("above it, only with the exact extra agreed to, and what the person saw as received", async () => {
    ok({ status: "paid", amount_paid: 150, balance_due: 0 });
    await sendPayment(client, invoice({ amountPaid: 40 }), attempt("90"), 30);
    expect(h.calls[0]).toMatchObject({ name: "record_invoice_overpayment", args: { p_amount: 90, p_credit: 30, p_seen_paid: 40 } });
    // Not agreed, or a yes to another figure: the ordinary function, which refuses it.
    await sendPayment(client, invoice(), attempt("150"));
    await sendPayment(client, invoice(), attempt("150"), 20);
    expect(h.calls.slice(1).map((c) => c.name)).toEqual(["record_invoice_payment", "record_invoice_payment"]);
  });
  it("a missing function is a definite refusal (nothing saved), and is asked about again", async () => {
    await databaseHasFunction("record_invoice_overpayment");
    h.answer = () => missing;
    const { outcome, error } = await sendPayment(client, invoice(), attempt("150"), 50);
    expect(outcome).toBeNull();
    expect(isDefiniteRefusal(error)).toBe(true);
    expect((error as { message: string }).message).toBe(NEEDS_207);
    expect(await databaseHasFunction("record_invoice_overpayment")).toBe(false);
  });
  it("a lost answer stays uncertain, for both functions; so does a missing ordinary function, as before", async () => {
    h.answer = () => ({ data: null, error: { code: "", message: "Failed to fetch" } });
    expect(isDefiniteRefusal((await sendPayment(client, invoice(), attempt("150"), 50)).error)).toBe(false);
    expect(isDefiniteRefusal((await sendPayment(client, invoice(), attempt("50"))).error)).toBe(false);
    h.answer = () => missing;
    expect(isDefiniteRefusal((await sendPayment(client, invoice(), attempt("50"))).error)).toBe(false);
  });
});

describe("the words afterwards", () => {
  it("saved, saved on a paid invoice, and found saved after a lost answer", () => {
    expect(extraSavedMessage("INV-0012", { recovered: false, amount: 150, extra: 50, held: 50 })).toBe("INV-0012 paid in full - £150.00 received, £50.00 kept as customer credit");
    expect(extraSavedMessage("INV-0012", { recovered: false, amount: 20, extra: 20, held: 70 })).toBe("£20.00 recorded on INV-0012 and kept as customer credit");
    expect(extraSavedMessage("INV-0012", { recovered: true, amount: 150, extra: 0, held: 50 })).toBe("The payment on INV-0012 had been saved. It is paid, with £50.00 of customer credit");
  });
  it("before a reversal: only when the extra was already used, and only as much as comes back to be owed", () => {
    const over = invoice({ status: "paid", amountPaid: 150, refunded: 50 });
    expect(reversalOwesExtra(over, 150)).toBe("£50.00 of this money was already used on another invoice or refunded, so INV-0012 will show that as owed too.");
    expect(reversalOwesExtra(invoice({ status: "paid", amountPaid: 170, refunded: 50 }), 20)).toBeNull(); // £20 not used yet
    expect(reversalOwesExtra(invoice({ status: "paid", amountPaid: 150 }), 150)).toBeNull();
    expect(reversalOwesExtra(invoice({ status: "paid", amount: 120, amountPaid: 60, credited: 80, refunded: 20 }), 60)).toBeNull(); // a credit note's credit: as before
    expect(reversalOwesExtra(null, 10)).toBeNull();
  });
  it("before a reversal: nothing when the invoice goes back to owing its own total or less", () => {
    const twice = invoice({ status: "paid", amountPaid: 200, refunded: 100 }); // £100 paid twice, the second used elsewhere
    expect(balanceDue(100, 100, 0, 100)).toBe(100);
    expect(reversalOwesExtra(twice, 100)).toBeNull();
    expect(reversalOwesExtra(invoice({ status: "paid", amountPaid: 150, refunded: 50 }), 60)).toBeNull(); // £60 owed again, no more than was reversed
    expect(reversalOwesExtra(invoice({ amountPaid: 100, refunded: 100 }), 100)).toMatch(/^£100\.00 of this money/); // then the other £100 as well: £200 owed
    expect(reversalOwesExtra(invoice({ amountPaid: 30, refunded: 50 }), 30)).toMatch(/^£30\.00 of this money/); // £20 was already owed on top
  });
});

describe("an overpaid invoice in every other figure: £100 invoice, £150 received", () => {
  const row = { id: "i1", invoice_ref: "INV-0012", customer: "Example Ltd", status: "paid", total: 100, amount_paid: 150, credited_amount: 0, refunded_amount: 0, payment_unverified: false, due_date: "2026-01-31" };
  const company = { ...JNR_PROFILE, name: "Example Engineering Ltd", documentName: "Example Engineering Ltd", logoSrc: undefined };
  const pdf = (r: { status: string; amount_paid: number; total: number; credited_amount?: number; refunded_amount?: number }, showCreditsInBalance = false) =>
    computePdfTotals({ lineItems: [{ description: "Bush", quantity: 1, unitPrice: r.total, vatExempt: true }], showVat: false, ...invoicePdfPayments(r), ...invoicePdfCredits(r, { showCreditsInBalance }) });

  it("credit £50, nothing owed, not chased, not on the statement's list or in aged debt", () => {
    expect(customerCredit(row)).toBe(50);
    expect(balanceDue(100, 150)).toBe(0);
    expect(owed(row)).toBe(0);
    expect(statementInvoices([row])).toEqual({ invoices: [], unconfirmed: 0 });
    expect(agedDebtors([{ customer: "Example Ltd", rawStatus: "paid", amount: 100, amountPaid: 150, credited: 0, refunded: 0, dueDate: "2026-01-31" }], "2026-12-01").totalPence).toBe(0);
    const chased = (r: object) => chaseCandidates([r as unknown as ChaseInvoiceRow], "2026-12-01", 0).length;
    expect(chased(row)).toBe(0);
    expect(chased({ ...row, status: "issued", amount_paid: 0 })).toBe(1); // the same invoice unpaid is chased
  });
  it("year-end says £150 paid and £0 owed; the list's foot counts what came in", () => {
    expect(invoicePaidFigures(row)).toEqual({ paid: 150, balance: 0, problem: null });
    expect(compactInvoiceTotals([{ rawStatus: "paid", amount: 100, amountPaid: 150, balance: 0 }])).toMatchObject({ gross: 100, paid: 150, outstanding: 0 });
  });
  it("the printed invoice says Paid £100.00, Balance due £0.00 and PAID, exactly as one paid to the penny", async () => {
    const data = (paid: number): InvoicePdfData => ({ number: "INV-0012", date: "01/12/2026", billTo: ["Example Ltd"], lineItems: [{ description: "Bush", quantity: 1, unitPrice: 100, vatPct: 20 }], vatEnabled: true, company, ...invoicePdfPayments({ status: "paid", amount_paid: paid, total: 120, credited_amount: 0, refunded_amount: 0 }) });
    const text = async (d: InvoicePdfData) => pdfText(await renderToBuffer(createElement(InvoicePDF, { data: d }) as Parameters<typeof renderToBuffer>[0]));
    const over = await text(data(170));
    expect(over).toBe(await text(data(120)));
    expect(over).toMatch(/\bPAID\b/);
    expect(over).not.toMatch(/-£|£-/);
  });
  it("Balance due on the PDF is the balance on the screen, whatever happened to the extra afterwards", () => {
    const cases = [
      { status: "paid", amount_paid: 150, credited_amount: 0, refunded_amount: 0 },
      { status: "paid", amount_paid: 150, credited_amount: 0, refunded_amount: 50 },
      { status: "partial", amount_paid: 90, credited_amount: 0, refunded_amount: 50 }, // £60 of £150 reversed after £50 was used: £60 owed
      { status: "partial", amount_paid: 90, credited_amount: 10, refunded_amount: 50 },
      { status: "issued", amount_paid: 0, credited_amount: 0, refunded_amount: 50 }, // all of it reversed: £150 owed
    ];
    for (const r of cases) for (const show of [false, true]) {
      const row = { ...r, total: 100 };
      expect(pdf(row, show).balance, JSON.stringify({ ...row, show })).toBe(balanceDue(100, r.amount_paid, r.credited_amount, r.refunded_amount));
    }
  });
  it("a reversed overpayment whose extra was already used prints Paid £0.00 and the credit on its own line, never a minus payment, in every design", async () => {
    const bounced = { status: "issued", amount_paid: 0, total: 100, credited_amount: 0, refunded_amount: 50 }; // £150 received, £50 used elsewhere, the £150 reversed
    expect(invoicePdfPayments(bounced)).toEqual({ payments: 0, creditUsed: 50, paid: false, paymentUnknown: false });
    expect(invoicePdfPayments({ ...bounced, amount_paid: 20, credited_amount: 5 })).toMatchObject({ payments: 0, creditUsed: 25 }); // £125 owed, as on the screen
    expect(invoicePdfPayments({ ...bounced, amount_paid: 50 })).toEqual({ payments: 0, paid: false, paymentUnknown: false }); // exactly covered: no line
    for (const design of ["classic", "modern", "minimal"]) {
      const text = async (over: object) => pdfText(await renderToBuffer(createElement(InvoicePDF, { data: { number: "INV-0012", date: "01/12/2026", billTo: ["Example Ltd"], lineItems: [{ description: "Bush", quantity: 1, unitPrice: 100, vatPct: 0 }], vatEnabled: false, company, design, ...invoicePdfPayments({ ...bounced, ...over }) } }) as Parameters<typeof renderToBuffer>[0]));
      const out = await text({});
      expect(out, design).toMatch(/Paid\s*:\s*£0\.00\s*Credit used\/refunded\s*:\s*£50\.00\s*Balance due\s*:\s*£150\.00/);
      expect(out, design).not.toMatch(/-£|£-|-\d+\.\d\d/);
      expect(await text({ refunded_amount: 0 }), design).not.toContain("Credit used");
    }
  });
  it("an invoice with no overpayment prints exactly the figures it did", () => {
    for (const r of [{ status: "issued", amount_paid: 0 }, { status: "partial", amount_paid: 40.1 }, { status: "paid", amount_paid: 100 }, { status: "partial", amount_paid: 20, credited_amount: 60, refunded_amount: 20 }, { status: "paid", amount_paid: 60, credited_amount: 80, refunded_amount: 40 }])
      expect(invoicePdfPayments({ ...r, total: 100 })).toEqual(invoicePdfPayments({ status: r.status, amount_paid: r.amount_paid }));
    expect(invoicePdfPayments({ status: "paid", amount_paid: 0, total: 100 })).toEqual({ paid: false, paymentUnknown: true });
  });
});
