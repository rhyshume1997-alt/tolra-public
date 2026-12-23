/**
 * Emailing several invoices at once, and marking several as sent (module 4, Invoices): the rules.
 *
 * What an office user does: opens Invoices, picks a customer (and, to look back, the invoice dates) and sees only those invoices, each with its
 * date, newest first; ticks some (or Select all)
 * and sees them added up, presses "Email selected", checks who it goes to, the message with each price and the total, and the list of PDFs, and
 * presses Send once. The customer gets ONE e-mail with every invoice attached as its own PDF, and each invoice shows as sent. For invoices that went
 * another way they tick them and press "Mark as sent": nothing is e-mailed. The browser journey is tests/e2e/invoices-email-several.spec.ts.
 */
import { describe, expect, it } from "vitest";

import { MAX_INVOICES_PER_EMAIL, MAX_INVOICE_PDFS_BYTES, invoicePdfsTooBig } from "@/lib/email/attachment-check";
import { invoicesEmailText, invoicesTotal, listWords, pickForEmail, pickToMark } from "@/lib/invoices/invoice-bundle";

type Row = Parameters<typeof invoicesEmailText>[0][number] & { id: string };
const inv = (reference: string, over: Partial<Row> = {}): Row => ({ id: `id-${reference}`, reference, customer: "Acme Ltd", rawStatus: "issued", status: "outstanding", date: "2026-12-01", dueDate: "2026-12-31", amount: 120, balance: 120, ...over });
const refs = (pick: ReturnType<typeof pickForEmail<Row>>) => (pick.ok ? pick.invoices.map((row) => row.reference) : pick.reason);

describe("which ticked invoices go in one e-mail", () => {
  it("one customer's issued invoices, oldest first", () => {
    expect(refs(pickForEmail([inv("INV-10", { date: "2026-12-05" }), inv("INV-9", { date: "2026-12-05" }), inv("INV-11", { date: "2026-12-02" })]))).toEqual(["INV-11", "INV-9", "INV-10"]);
  });

  it("nothing ticked, or invoices for two customers, is refused in plain words", () => {
    expect(pickForEmail([])).toEqual({ ok: false, reason: "Tick at least one invoice first" });
    expect(refs(pickForEmail([inv("1"), inv("2", { customer: "Zeta" })]))).toMatch(/2 different customers, and one email goes to one customer/);
    // The same customer in capitals is the same customer.
    expect(refs(pickForEmail([inv("1"), inv("2", { customer: "ACME LTD " })]))).toEqual(["1", "2"]);
  });

  it("drafts and void invoices never go: they are left out and named, and nothing goes when that is all there is", () => {
    const pick = pickForEmail([inv("1"), inv("2", { rawStatus: "draft", status: "closed" }), inv("3", { rawStatus: "Voided", status: "closed" }), inv("4", { rawStatus: "cancelled", status: "closed" })]);
    expect(pick).toMatchObject({ ok: true, leftOut: "Left out: 1 draft (issue it first) and 2 void." });
    expect(refs(pick)).toEqual(["1"]);
    // A draft for another customer doesn't make it two customers: it isn't going.
    expect(refs(pickForEmail([inv("1"), inv("2", { rawStatus: "draft", customer: "Zeta" })]))).toEqual(["1"]);
    expect(refs(pickForEmail([inv("2", { rawStatus: "draft" })]))).toMatch(/None of the ticked invoices can be emailed/);
  });

  it("20 in one e-mail; more says how many to untick", () => {
    const many = Array.from({ length: MAX_INVOICES_PER_EMAIL + 2 }, (_, i) => inv(`INV-${i}`));
    expect(refs(pickForEmail(many.slice(0, MAX_INVOICES_PER_EMAIL)))).toHaveLength(MAX_INVOICES_PER_EMAIL);
    expect(refs(pickForEmail(many))).toBe("One email can hold 20 invoices and you ticked 22. Untick 2, then send them in a second email.");
  });

  it("the PDFs together have to fit in one e-mail", () => {
    expect(invoicePdfsTooBig(MAX_INVOICE_PDFS_BYTES)).toBeNull();
    expect(invoicePdfsTooBig(MAX_INVOICE_PDFS_BYTES + 1)).toMatch(/^These PDFs come to 3\.1 MB together and one email can hold 3 MB, so nothing was sent\./);
  });
});

describe("which ticked invoices can be marked as sent", () => {
  it("issued ones, for any number of customers; drafts, void ones and those already marked are left alone and named", () => {
    const pick = pickToMark([inv("1"), inv("2", { customer: "Zeta" }), inv("3", { sentAt: "2026-12-02T10:00:00Z" }), inv("4", { rawStatus: "draft" }), inv("5", { rawStatus: "draft" }), inv("6", { rawStatus: "void" })]);
    expect(refs(pick)).toEqual(["1", "2"]);
    expect(pick).toMatchObject({ leftOut: "Left out: 1 already marked as sent, 2 drafts (issue them first) and 1 void." });
  });

  it("says so when there is nothing to mark", () => {
    expect(pickToMark([])).toEqual({ ok: false, reason: "Tick at least one invoice first" });
    expect(refs(pickToMark([inv("3", { sentAt: "2026-12-02T10:00:00Z" })]))).toBe("Those invoices are already marked as sent.");
    expect(refs(pickToMark([inv("4", { rawStatus: "draft" })]))).toMatch(/None of the ticked invoices can be marked as sent/);
  });
});

describe("the message, with every price added up", () => {
  it("lists each invoice with its date, price and due date, then the total", () => {
    const { subject, body } = invoicesEmailText([inv("INV-1", { amount: 1200.1, balance: 1200.1 }), inv("INV-2", { amount: 0.2, balance: 0.2 }), inv("INV-3", { amount: 60, balance: 60, date: undefined, dueDate: undefined })], "JR Machining");
    expect(subject).toBe("Invoices INV-1, INV-2 and INV-3 from JR Machining");
    expect(body).toBe([
      "Hi Acme Ltd",
      "Please find attached 3 invoices",
      "INV-1, dated 01/12/2026: £1,200.10, due on 31/12/2026\nINV-2, dated 01/12/2026: £0.20, due on 31/12/2026\nINV-3: £60.00",
      "Total: £1,260.30",
      "Payment details are on each invoice, please use the invoice number as your payment reference",
      "If anything needs checking, reply to this email",
      "Thanks,\nJR Machining",
    ].join("\n\n"));
  });

  it("says what is left to pay once something has been paid, so money already in is never asked for again", () => {
    const { body } = invoicesEmailText([inv("INV-1", { amount: 100, balance: 40 }), inv("INV-2", { amount: 50, balance: 0, status: "paid" })], "JR");
    expect(body).toContain("INV-1, dated 01/12/2026: £100.00, £40.00 left to pay, due on 31/12/2026\nINV-2, dated 01/12/2026: £50.00, paid\n");
    expect(body).toContain("\n\nTotal: £150.00, £40.00 left to pay\n\n");
    expect(invoicesEmailText([inv("INV-2", { amount: 50, balance: 0, status: "paid" }), inv("INV-3", { amount: 50, balance: 0, status: "paid" })], "JR").body).toContain("Total: £100.00, all paid");
  });

  it("an imported invoice whose payments aren't confirmed: its price only, and no claim about what is left", () => {
    const rows = [inv("INV-1", { amount: 100, balance: 40 }), inv("SQ-9", { amount: 80, balance: 0, status: "unverified" })];
    expect(invoicesTotal(rows)).toEqual({ total: 180, left: null });
    const { body } = invoicesEmailText(rows, "JR");
    expect(body).toContain("SQ-9, dated 01/12/2026: £80.00, due on 31/12/2026");
    expect(body).toContain("\n\nTotal: £180.00\n\n");
  });

  it("adds in whole pence, and a long subject is shortened to the number of invoices", () => {
    expect(invoicesTotal(Array.from({ length: 10 }, (_, i) => inv(`${i}`, { amount: 0.1, balance: 0.1 })))).toEqual({ total: 1, left: 1 });
    const many = Array.from({ length: 20 }, (_, i) => inv(`INV-10${i}`));
    expect(invoicesEmailText(many, "JR Machining").subject).toBe("20 invoices from JR Machining");
    expect(invoicesEmailText(many, "x".repeat(400)).subject.length).toBeLessThanOrEqual(200);
    expect(listWords(["a"])).toBe("a");
    expect(listWords([])).toBe("");
  });
});
