/**
 * BOUNDARY: unit tests for Track D's remittance suggestion (lib/remittance-match.ts, lib/remittance-load.ts, lib/email-reply-text.ts and
 * the banner in components/invoices/invoice-remittance-suggestion.tsx). Real-looking remittance advices and replies. Pins: our invoice
 * numbers and the figures beside them are found (several in one remittance) and shown as information only, never as "the amount paid";
 * a payment is offered on an open invoice, as UNSURE when the sender isn't its customer; "not paid", disputes, questions and our own
 * quoted invoice e-mail never are; and nothing is recorded without the person's click (the loader only reads; rendering calls nothing).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({ default: ({ href, children, className }: { href: string; children: unknown; className?: string }) => createElement("a", { href, className }, children as never) }));

import { InvoiceRemittanceView, RemittanceHintText } from "@/components/invoices/invoice-remittance-suggestion";
import { newReplyText } from "@/lib/email-reply-text";
import { paidLeavesView, paymentSavedMessage } from "@/lib/invoice-pay-view";
import { invoiceSearchFilter, invoiceSearchRef, invoiceSearchSpellings, loadInvoiceRemittances, loadRecordedPayments } from "@/lib/remittance-load";
import { REMITTANCE_AUTO_RECORD, type RecordedPayment, type RemittanceEmail, type RemittanceInvoice, liveRemittanceLine, remittanceQuestion, remittanceSuggestion, remittanceUnsureHeadline, remittancesFor } from "@/lib/remittance-match";

const ACME = ["accounts@acme-engineering.co.uk", "sarah.jones@acme-engineering.co.uk"];
const inv = (ref: string, balance: number, over: Partial<RemittanceInvoice> = {}): RemittanceInvoice => ({ id: `id-${ref}`, ref, customer: "Acme Engineering Ltd", status: "issued", balance, customerEmails: ACME, ...over });
const INVOICES = [inv("INV-0001", 1200), inv("INV-0002", 350), inv("INV-0003", 480.5), inv("INV-0004", 0, { status: "paid" }), inv("INV-0005", 75, { status: "draft" })];

const email = (bodyText: string, over: Partial<RemittanceEmail> = {}): RemittanceEmail => ({
  id: "e-1", fromAddress: "Acme Accounts <accounts@acme-engineering.co.uk>", subject: "Remittance Advice - Acme Engineering Ltd", bodyText, receivedAt: "2026-12-05T09:30:00Z", ...over,
});

const SINGLE = [
  "Dear Supplier,",
  "",
  "Please find below details of a payment made by BACS on 05/12/2026.",
  "",
  "Invoice No    Date          Amount",
  "INV-0001      03.11.2026    £1,200.00",
  "",
  "Total paid: £1,200.00",
  "",
  "If you have any queries regarding this remittance, or if any details are incorrect, please contact accounts@acme-engineering.co.uk",
].join("\n");

const MULTI = [
  "Payment advice",
  "Payment run 05/12/2026 - BACS",
  "",
  "Your ref      Our ref     Amount",
  "INV-0001      PL-88812    1,200.00",
  "INV-0003      PL-88813    480.50",
  "INV-0004      PL-88814    96.00",
  "INV-0099      PL-88815    12.00",
  "",
  "Total: 1,788.50 GBP",
].join("\n");

describe("remittanceSuggestion: finds our invoices and their figures", () => {
  it("a single-invoice remittance advice: INV-0001, its figure as information; a date is not an amount", () => {
    const s = remittanceSuggestion(email(SINGLE), INVOICES);
    expect(s).not.toBeNull();
    expect(s!.sender).toBe("accounts@acme-engineering.co.uk");
    expect(s!.lines).toEqual([expect.objectContaining({ ref: "INV-0001", invoiceId: "id-INV-0001", state: "open", balance: 1200, mentions: [1200], senderKnown: true })]);
  });

  it("several invoices in one remittance: one line each with its figure as information, a paid one and one not ours", () => {
    const s = remittanceSuggestion(email(MULTI), INVOICES)!;
    expect(s.lines.map((l) => [l.ref, l.state, l.mentions, l.senderKnown])).toEqual([
      ["INV-0001", "open", [1200], true],
      ["INV-0003", "open", [480.5], true],
      ["INV-0004", "paid", [96], true],
      ["INV-0099", "unknown", [12], false],
    ]);
  });

  it("a short note from the customer: \"we've paid INV-0002 today, £350.00\"", () => {
    const s = remittanceSuggestion(email("Hi John,\nWe've paid INV-0002 today, £350.00 by BACS.\nThanks\nSarah", { fromAddress: "sarah.jones@acme-engineering.co.uk", subject: "Payment" }), INVOICES);
    expect(s!.lines[0]).toMatchObject({ ref: "INV-0002", mentions: [350], senderKnown: true });
  });

  it("a figure before the invoice number in the same sentence is still its figure", () => {
    const s = remittanceSuggestion(email("Please find payment of £1,200.00 for INV-0001 sent today by bank transfer.", { subject: "Payment" }), INVOICES);
    expect(s!.lines[0]).toMatchObject({ mentions: [1200] });
  });

  it("a part payment: offered, its figure shown, no claim either way", () => {
    const s = remittanceSuggestion(email("Payment of £500.00 has been made against INV-0001 as agreed, balance to follow.", { subject: "Part payment" }), INVOICES);
    expect(s!.lines[0]).toMatchObject({ mentions: [500], senderKnown: true });
  });

  it("from a payments system we don't hold: UNSURE whatever the figure, never an exact match", () => {
    const system = { fromAddress: "Bank Payments <noreply@payments.examplebank.co.uk>", subject: "Remittance advice from Acme Engineering Ltd" };
    for (const body of ["Remittance: INV-0002 £350.00", "Remittance: INV-0002 £300.00"]) {
      const s = remittanceSuggestion(email(body, system), INVOICES)!;
      expect(s.lines[0]).toMatchObject({ ref: "INV-0002", senderKnown: false });
      expect(remittanceUnsureHeadline(s)).toBe("Possible remittance from noreply@payments.examplebank.co.uk mentioning INV-0002 – check");
    }
  });

  it("invoice numbers written INV0002 or INV 0002 are ours too", () => {
    expect(remittanceSuggestion(email("Paid by BACS: INV0002 350.00"), INVOICES)!.lines[0].ref).toBe("INV-0002");
    expect(remittanceSuggestion(email("Paid by BACS: INV 0002 350.00"), INVOICES)!.lines[0].ref).toBe("INV-0002");
  });
});

describe("remittanceSuggestion: never a suggestion", () => {
  it.each([
    ["no payment words", "Please could you send a copy of INV-0001? Our system doesn't have it."],
    ["not paid", "We have not paid INV-0001 as the parts were rejected at inspection. Payment by BACS once replaced."],
    ["not paid, short form", "INV-0001 hasn't been paid yet, remittance to follow next week."],
    ["a dispute", "Remittance on hold: INV-0001 is disputed, the price differs from our PO."],
    ["a question", "Has INV-0001 been paid? We can't see the BACS payment on our side."],
  ])("%s", (_why, body) => {
    expect(remittanceSuggestion(email(body, { subject: "INV-0001" }), INVOICES)).toBeNull();
  });

  it("names only a draft and an invoice already paid", () => {
    expect(remittanceSuggestion(email("Payment made by BACS: INV-0005 £75.00, INV-0004 £96.00"), INVOICES)).toBeNull();
  });

  it("our own invoice e-mail quoted under a plain thank-you", () => {
    const reply = "Thanks, received.\n\nFrom: Tolra Workshop <accounts@tolra-workshop.co.uk>\nSent: 03 November 2026 16:02\nSubject: Invoice INV-0001\n\nPlease find invoice INV-0001 for £1,200.00 attached. Payment by BACS to sort code 00-00-00.";
    expect(remittanceSuggestion(email(reply, { subject: "RE: Invoice INV-0001" }), INVOICES)).toBeNull();
  });

  it("a stranger is never a plain suggestion: UNSURE, with the figure as information", () => {
    const s = remittanceSuggestion(email("BACS payment made for INV-0001: £1,000.00", { fromAddress: "someone@gmail.com" }), INVOICES)!;
    expect(s.lines[0]).toMatchObject({ senderKnown: false, mentions: [1000] });
  });
});

describe("Track A's inbox label (inbound_emails.kind)", () => {
  const plain = "INV-0002   350.00\nThanks, Acme Accounts";

  it("labelled remittance stands in for the payment words; nothing else is relaxed", () => {
    expect(remittanceSuggestion(email(plain, { subject: "Acme Engineering" }), INVOICES)).toBeNull();
    expect(remittanceSuggestion(email(plain, { subject: "Acme Engineering", kind: "remittance" }), INVOICES)!.lines[0]).toMatchObject({ ref: "INV-0002", mentions: [350], senderKnown: true });
    expect(remittanceSuggestion(email("INV-0002 hasn't been paid yet.", { subject: "Acme", kind: "remittance" }), INVOICES)).toBeNull();
    expect(remittanceSuggestion(email("INV-0002 300.00", { subject: "Acme", kind: "remittance", fromAddress: "x@gmail.com" }), INVOICES)!.lines[0]).toMatchObject({ senderKnown: false });
  });

  it.each(["auto_reply", "bounce", "system", "supplier_invoice", "complaint"] as const)("labelled %s: never, even as a full remittance advice", (kind) => {
    expect(remittanceSuggestion(email(SINGLE, { kind }), INVOICES)).toBeNull();
  });
});

// Review of #758, must-fix 1: each invoice number takes its own figures, never the last one on the line.
describe("each invoice number with its own figures", () => {
  const both350 = [inv("INV-0001", 350), inv("INV-0002", 350)];
  const bureau = { fromAddress: "payments@bureau.example", subject: "Remittance" };

  it("\"Paid INV-0001 £100.00, INV-0002 £350.00\": each number keeps its own figure; from a bureau it is UNSURE", () => {
    for (const from of [{}, bureau]) {
      const s = remittanceSuggestion(email("Paid INV-0001 £100.00, INV-0002 £350.00", from), both350)!;
      expect(s.lines.map((l) => [l.ref, l.mentions])).toEqual([["INV-0001", [100]], ["INV-0002", [350]]]);
    }
    expect(remittanceSuggestion(email("Paid INV-0001 £100.00, INV-0002 £350.00", bureau), both350)!.lines.every((l) => !l.senderKnown)).toBe(true);
  });

  it("figures before the numbers on a shared line can't be paired: none for either", () => {
    const s = remittanceSuggestion(email("Paid £100.00 INV-0001, £350.00 INV-0002"), both350)!;
    expect(s.lines.map((l) => [l.ref, l.mentions])).toEqual([["INV-0001", []], ["INV-0002", []]]);
  });

  // Review of #758, nice-to-have 4: the subject's number no longer hides the body's figures.
  it("a number in the subject with its figures in the body", () => {
    const s = remittanceSuggestion(email(["INV-0001 £500.00", "Bank fee £2.00"].join("\n"), { subject: "Remittance for INV-0001" }), INVOICES)!;
    expect(s.lines).toHaveLength(1);
    expect(s.lines[0]).toMatchObject({ ref: "INV-0001", mentions: [500], senderKnown: true, snippet: "INV-0001 £500.00" });
  });
});

// Round 3 of #758 (reviewer 2): nothing claims a match any more, so no layout can pick the wrong "paid" figure (P1, P2, RR1, RR3).
describe("round 3 of #758: figures are information only, never the amount paid", () => {
  const one350 = [inv("INV-0001", 350)];
  const one250 = [inv("INV-0001", 250)];
  const stranger = { fromAddress: "noreply@payments.examplebank.co.uk", subject: "Remittance advice" };
  const render = (s: ReturnType<typeof remittanceSuggestion>, balance: number) =>
    renderToStaticMarkup(createElement(InvoiceRemittanceView, { suggestion: s!, currentId: "id-INV-0001", balances: new Map([["id-INV-0001", balance]]), onRecord: vi.fn() }));

  it.each([
    ["P1", "Amount paid: £100.00 (invoice value £350.00)", "Remittance INV-0001", one350, [100, 350]],
    ["P1", "Payment amount £100.00 of invoice total £350.00", "Remittance for INV-0001", one350, [100, 350]],
    ["P2", "We have paid INV-0001 £100.00, balance to be paid £250.00", "Remittance", one250, [100, 250]],
    ["P2", "INV-0001 Paid today £100.00 Previously paid £250.00", "Remittance", one250, [100, 250]],
    ["RR1", "INV-0001 gross £350.00, paid £100.00", "Remittance advice", one350, [350, 100]],
    ["RR1", "INV-0001 £350.00 less 2% £7.00 paid £343.00", "Remittance advice", one350, [350, 7, 343]],
    ["RR3", "INV-0001 Balance £350.00", "Remittance advice", one350, [350]],
    ["N1", "Remittance: INV-0001 Unpaid £350.00", "Remittance advice", one350, [350]],
    ["N2", "Payment of £350.00 for INV-0001 is scheduled for 12/12/2026", "Payment run", one350, [350]],
  ] as const)("%s: %j from a stranger is UNSURE with every figure listed, and nothing says it matches", (_, body, subject, invoices, mentions) => {
    const s = remittanceSuggestion(email(body, { ...stranger, subject }), invoices)!;
    expect(s.lines[0]).toMatchObject({ ref: "INV-0001", senderKnown: false, mentions: [...mentions] });
    expect(Object.keys(s.lines[0])).not.toContain("amountInEmail");
    expect(Object.keys(s.lines[0])).not.toContain("agrees");
    const html = render(s, invoices[0].balance);
    expect(html).toContain("Possible remittance from noreply@payments.examplebank.co.uk mentioning INV-0001 – check");
    expect(html).toContain(`Email mentions ${mentions.map((m) => `£${m.toFixed(2)}`).join(", ")}`);
    expect(html).toContain("Record payment on INV-0001?");
    expect(html).toContain("Open email");
    expect(html).not.toMatch(/agrees|exact|matches|says £|was paid|not the same/);
  });

  it("the same e-mails from the customer: the plain banner, the figures as information, still no claim", () => {
    const s = remittanceSuggestion(email("We have paid INV-0001 £100.00, balance to be paid £250.00", { subject: "Remittance" }), one250)!;
    expect(s.lines[0]).toMatchObject({ senderKnown: true, mentions: [100, 250] });
    const html = render(s, 250);
    expect(html).toContain("Looks like a remittance");
    expect(html).not.toContain("Possible remittance");
    expect(html).toContain("Email mentions £100.00, £250.00 · balance due £250.00");
    expect(html).not.toMatch(/agrees|exact|matches|says £|was paid|not the same/);
  });

  it("the Record payment hint lists the figures and says the amount starts at the balance: it never picks one", () => {
    const html = renderToStaticMarkup(createElement(RemittanceHintText, { hint: { invoiceId: "x", receivedAt: "2026-12-05T09:30:00Z", mentions: [100, 350] } }));
    expect(html).toContain("mentions £100.00, £350.00.");
    expect(html).toContain("The amount starts at the balance due: change it to what was paid");
    expect(html).not.toMatch(/says £|was paid\.|not the balance/);
    expect(renderToStaticMarkup(createElement(RemittanceHintText, { hint: { invoiceId: "x", receivedAt: null, mentions: [] } }))).toContain("gives no figure for this invoice");
  });
});

// Review of #758, must-fix 2: worked out from the live balance, and never offered again once its payment is recorded.
describe("liveRemittanceLine: as the invoice stands now", () => {
  const part = remittanceSuggestion(email("Paid INV-0001 £100.00 by BACS."), [inv("INV-0001", 350)])!;
  const line = part.lines[0];
  const payment = (over: Partial<RecordedPayment> = {}): RecordedPayment => ({ invoiceId: "id-INV-0001", amount: 100, paidOn: "2026-12-05", createdAt: "2026-12-05T10:00:00Z", ...over });

  it("before anything is recorded: offered", () => {
    expect(liveRemittanceLine(line, part, 350, [])).toMatchObject({ canRecord: true, alreadyRecorded: null });
  });

  it("after the part payment from this e-mail is recorded (balance 350 → 250): not offered again, says so", () => {
    const live = liveRemittanceLine(line, part, 250, [payment()]);
    expect(live).toMatchObject({ canRecord: false, balance: 250, alreadyRecorded: { amount: 100 } });
    const html = renderToStaticMarkup(createElement(InvoiceRemittanceView, { suggestion: part, currentId: "id-INV-0001", balances: new Map([["id-INV-0001", 250]]), payments: [payment()], onRecord: vi.fn() }));
    expect(html).not.toContain("Record payment on INV-0001?");
    expect(html).toContain("already recorded on 05/12/2026 (£100.00 paid 05/12/2026), is it this one?");
  });

  // Re-review of #758, RR2: only a payment entered since the e-mail came hides the button; one paid before it is a "check" note.
  it("RR2: the bank's payment entered a few days before the e-mail came keeps the button, with a check note", () => {
    const bankFirst = payment({ paidOn: "2026-12-02", createdAt: "2026-12-03T08:00:00Z" });
    expect(liveRemittanceLine(line, part, 250, [bankFirst])).toMatchObject({ canRecord: true, alreadyRecorded: null, otherRecorded: [bankFirst] });
    expect(liveRemittanceLine(line, part, 250, [payment({ paidOn: "2026-10-01", createdAt: "2026-10-01T08:00:00Z" })])).toMatchObject({ canRecord: true, alreadyRecorded: null, otherRecorded: [] });
  });

  it.each([
    ["an instalment of the same amount a week before", { paidOn: "2026-11-28", createdAt: "2026-11-28T09:00:00Z" }],
    ["an instalment two weeks before", { paidOn: "2026-11-21", createdAt: "2026-11-21T09:00:00Z" }],
    ["a late entry of an old payment, entered after the e-mail", { paidOn: "2026-10-01", createdAt: "2026-12-06T09:00:00Z" }],
  ])("RR2: %s is never \"already recorded\": the button stays, with a check note", (_, over) => {
    const earlier = payment(over);
    const live = liveRemittanceLine(line, part, 250, [earlier]);
    expect(live).toMatchObject({ canRecord: true, alreadyRecorded: null, otherRecorded: [earlier] });
    const html = renderToStaticMarkup(createElement(InvoiceRemittanceView, { suggestion: part, currentId: "id-INV-0001", balances: new Map([["id-INV-0001", 250]]), payments: [earlier], onRecord: vi.fn() }));
    expect(html).toContain("Record payment on INV-0001?");
    expect(html).not.toContain("already recorded");
    expect(html).toContain("check it isn&#x27;t this payment");
  });

  // Re-review 2 of #758, RN3: the window is in UK dates, and a payment with no paid_on is never in it.
  it("RN3: a payment dated 15 UK days before a late-evening e-mail, entered after it, doesn't hide the button", () => {
    const late = remittanceSuggestion(email("Paid INV-0001 £100.00 by BACS.", { receivedAt: "2026-07-15T23:30:00Z" }), [inv("INV-0001", 350)])!;
    const old = payment({ paidOn: "2026-07-01", createdAt: "2026-07-16T10:00:00Z" });
    expect(liveRemittanceLine(late.lines[0], late, 250, [old])).toMatchObject({ canRecord: true, alreadyRecorded: null, otherRecorded: [old] });
    const noDate = payment({ paidOn: "", createdAt: "2026-07-16T10:00:00Z" });
    expect(liveRemittanceLine(late.lines[0], late, 250, [noDate])).toMatchObject({ canRecord: true, alreadyRecorded: null });
    // Recorded from this e-mail (paid the same UK day, entered after it): hidden, as before.
    expect(liveRemittanceLine(late.lines[0], late, 250, [payment({ paidOn: "2026-07-16", createdAt: "2026-07-16T10:00:00Z" })]).canRecord).toBe(false);
  });

  it("RR2: an e-mail with no figure, or several, never hides the button; a payment on another invoice doesn't count", () => {
    const noAmount = remittanceSuggestion(email("Remittance: INV-0001 paid by BACS."), [inv("INV-0001", 350)])!;
    expect(noAmount.lines[0].mentions).toEqual([]);
    const several = remittanceSuggestion(email("Remittance: INV-0001 paid £100.00 (invoice value £350.00)."), [inv("INV-0001", 350)])!;
    expect(liveRemittanceLine(several.lines[0], several, 250, [payment()])).toMatchObject({ canRecord: true, alreadyRecorded: null, otherRecorded: [payment()] });
    const since = payment({ amount: 350, paidOn: "2026-12-05", createdAt: "2026-12-05T10:00:00Z" });
    expect(liveRemittanceLine(noAmount.lines[0], noAmount, 350, [since])).toMatchObject({ canRecord: true, alreadyRecorded: null, otherRecorded: [since] });
    expect(liveRemittanceLine(line, part, 350, [payment({ invoiceId: "id-INV-0002" })])).toMatchObject({ canRecord: true, alreadyRecorded: null, otherRecorded: [] });
  });

  it("a different amount recorded around the e-mail: still offered, with a warning", () => {
    const live = liveRemittanceLine(line, part, 300, [payment({ amount: 50 })]);
    expect(live).toMatchObject({ canRecord: true, alreadyRecorded: null });
    expect(live.otherRecorded).toHaveLength(1);
  });

  it("the state follows the live balance: a bureau line is offered (as UNSURE) while there is a balance, never once it is paid", () => {
    const bureau = remittanceSuggestion(email("Remittance: INV-0002 £350.00", { fromAddress: "noreply@payments.examplebank.co.uk" }), INVOICES)!;
    expect(liveRemittanceLine(bureau.lines[0], bureau, 350, [])).toMatchObject({ senderKnown: false, canRecord: true });
    expect(liveRemittanceLine(bureau.lines[0], bureau, 250, [])).toMatchObject({ senderKnown: false, canRecord: true });
    expect(liveRemittanceLine(bureau.lines[0], bureau, 0, [])).toMatchObject({ state: "paid", canRecord: false });
  });
});

// Review of #758, nice-to-have 3: every spelling of the number is searched for.
// Re-review of #758, RN1: a payments read that hasn't answered, or failed, never looks like "no payments".
describe("RN1: before and without the payments read", () => {
  const part = remittanceSuggestion(email("Paid INV-0001 £100.00 by BACS."), [inv("INV-0001", 350)])!;
  const render = (payments: unknown) => renderToStaticMarkup(createElement(InvoiceRemittanceView, { suggestion: part, currentId: "id-INV-0001", balances: new Map([["id-INV-0001", 350]]), payments: payments as never, onRecord: vi.fn() }));

  it("still loading: no button yet, says it is checking", () => {
    const html = render("loading");
    expect(html).not.toContain("Record payment on INV-0001?");
    expect(html).toContain("Checking the payments already recorded");
  });

  it("the read failed: the button stays, with a warning to check by hand", () => {
    const html = render(null);
    expect(html).toContain("Record payment on INV-0001?");
    expect(html).toContain("check the invoice’s payments before recording");
    expect(render([])).not.toContain("remittance-payments-unchecked");
  });

  it("loadRecordedPayments answers null, not [], when the read fails", async () => {
    const failing = { from: () => { throw new Error("network"); } };
    expect(await loadRecordedPayments(failing as never, ["id-INV-0001"])).toBeNull();
    const refused = { from: () => ({ select: () => ({ in: () => ({ order: () => ({ limit: () => Promise.resolve({ data: null, error: { code: "42501", message: "permission denied" } }) }) }) }) }) };
    expect(await loadRecordedPayments(refused as never, ["id-INV-0001"])).toBeNull();
  });
});

describe("searching every spelling", () => {
  it("INV-0002, INV0002 and INV 0002, quoted for the filter", () => {
    expect(invoiceSearchSpellings("INV-0002")).toEqual(["INV-0002", "INV0002", "INV 0002"]);
    expect(invoiceSearchFilter("INV-0002")).toBe('subject.ilike."*INV-0002*",body_text.ilike."*INV-0002*",subject.ilike."*INV0002*",body_text.ilike."*INV0002*",subject.ilike."*INV 0002*",body_text.ilike."*INV 0002*"');
    expect(invoiceSearchFilter("INV-0002,status.eq.paid")).toBeNull();
  });
});

describe("remittancesFor, wording, the reply text and the guard", () => {
  it("keeps only remittances naming this invoice while it is open, newest first", () => {
    const list = remittancesFor("id-INV-0001", [
      email(SINGLE, { id: "old", receivedAt: "2026-12-01T09:00:00Z" }),
      email(MULTI, { id: "new", receivedAt: "2026-12-05T09:00:00Z" }),
      email("Paid INV-0002 by BACS, £350.00", { id: "other" }),
    ], INVOICES);
    expect(list.map((s) => s.emailId)).toEqual(["new", "old"]);
  });

  it("says \"Record payment on INV-0001?\"", () => {
    expect(remittanceQuestion("INV-0001")).toBe("Record payment on INV-0001?");
  });

  it("newReplyText cuts Gmail and Outlook quotes and > lines", () => {
    expect(newReplyText("Paid.\nOn Mon, 3 Nov 2026 at 16:02, Tolra <a@b.co> wrote:\n> INV-0001 £1,200.00").trim()).toBe("Paid.");
    expect(newReplyText("Paid.\r\n-----Original Message-----\r\nINV-0001").trim()).toBe("Paid.");
    expect(newReplyText("Paid.\n> INV-0001\nThanks").trim()).toBe("Paid.\nThanks");
  });

  it("never records by itself", () => {
    expect(REMITTANCE_AUTO_RECORD).toBe(false);
  });

  it("invoiceSearchRef is safe inside a filter", () => {
    expect(invoiceSearchRef("INV-0001")).toBe("INV-0001");
    expect(invoiceSearchRef("INV-0001,status.eq.paid")).toBeNull();
  });
});

type Call = { table?: string; op: string; args: unknown[] };
function fakeDb(tables: Record<string, Array<Record<string, unknown>>>) {
  const calls: Call[] = [];
  const builder = (table: string) => {
    const b: Record<string, unknown> = {};
    const chain = (op: string) => (...args: unknown[]) => { calls.push({ table, op, args }); return b; };
    for (const op of ["select", "eq", "or", "gte", "order", "limit", "in", "insert", "update", "upsert", "delete"]) b[op] = chain(op);
    b.then = (resolve: (v: unknown) => unknown) => resolve({ data: tables[table] ?? [], error: null });
    return b;
  };
  return { calls, db: { from: (table: string) => builder(table), rpc: (...args: unknown[]) => { calls.push({ op: "rpc", args }); return Promise.resolve({ data: null, error: null }); } } };
}

describe("loadInvoiceRemittances reads only", () => {
  it("finds the remittance for the invoice and makes no write or rpc: nothing is recorded without the click", async () => {
    const { db, calls } = fakeDb({
      inbound_emails: [{ id: "e-7", from_address: "accounts@acme-engineering.co.uk", subject: "Remittance Advice", received_at: "2026-12-05T09:30:00Z", body_text: MULTI }],
      customers: [{ name: "Acme Engineering Ltd", email: "accounts@acme-engineering.co.uk" }],
    });
    const page = INVOICES.map((i) => ({ id: i.id, ref: i.ref, customer: i.customer, status: i.status, balance: i.balance }));
    const found = await loadInvoiceRemittances(db as never, { id: "id-INV-0003", ref: "INV-0003", issuedOn: "2026-11-03" }, page);
    expect(found).toHaveLength(1);
    expect(found[0].lines.filter((l) => l.state === "open" && l.senderKnown).map((l) => l.ref)).toEqual(["INV-0001", "INV-0003"]);
    expect(calls.filter((c) => ["insert", "update", "upsert", "delete", "rpc"].includes(c.op))).toEqual([]);
    // Only the named invoices' customers are looked up.
    expect(calls.find((c) => c.table === "customers" && c.op === "in")?.args).toEqual(["name", ["Acme Engineering Ltd"]]);
  });

  it("searches every spelling of the number (INV0003, INV 0003), not only INV-0003", async () => {
    const { db, calls } = fakeDb({ inbound_emails: [] });
    await loadInvoiceRemittances(db as never, { id: "id-INV-0003", ref: "INV-0003" }, []);
    const filter = String(calls.find((c) => c.table === "inbound_emails" && c.op === "or")?.args[0]);
    expect(filter).toContain("INV0003");
    expect(filter).toContain("INV 0003");
  });

  it("loadRecordedPayments: the payments on the named invoices, without reversed ones and reversals, and no write", async () => {
    const { db, calls } = fakeDb({
      invoice_payments: [
        { id: "p-1", invoice_id: "id-INV-0001", amount: 100, paid_on: "2026-12-05", created_at: "2026-12-05T10:00:00Z", reverses_payment_id: null },
        { id: "p-2", invoice_id: "id-INV-0001", amount: 40, paid_on: "2026-12-04", created_at: "2026-12-04T10:00:00Z", reverses_payment_id: null },
        { id: "p-3", invoice_id: "id-INV-0001", amount: -40, paid_on: "2026-12-04", created_at: "2026-12-04T11:00:00Z", reverses_payment_id: "p-2" },
      ],
    });
    expect(await loadRecordedPayments(db as never, ["id-INV-0001", "id-INV-0001"])).toEqual([{ invoiceId: "id-INV-0001", amount: 100, paidOn: "2026-12-05", createdAt: "2026-12-05T10:00:00Z" }]);
    expect(calls.find((c) => c.op === "in")?.args).toEqual(["invoice_id", ["id-INV-0001"]]);
    expect(calls.filter((c) => ["insert", "update", "upsert", "delete", "rpc"].includes(c.op))).toEqual([]);
    expect(await loadRecordedPayments(db as never, [])).toEqual([]);
  });
});

describe("the banner and the amount hint", () => {
  const s = remittanceSuggestion(email(MULTI), INVOICES)!;
  const balances = new Map(INVOICES.map((i) => [i.id, i.balance]));

  it("offers \"Record payment on …?\" for each open invoice, this one first; rendering calls nothing", () => {
    const onRecord = vi.fn();
    const html = renderToStaticMarkup(createElement(InvoiceRemittanceView, { suggestion: s, currentId: "id-INV-0003", balances, onRecord }));
    expect(html.indexOf("Record payment on INV-0003?")).toBeLessThan(html.indexOf("Record payment on INV-0001?"));
    expect(html).toContain("Email mentions £480.50 · balance due £480.50");
    expect(html).not.toContain("Record payment on INV-0004?");
    expect(html).toContain("already paid");
    expect(html).toContain("not one of our invoices on this list");
    expect(html).not.toContain("Total in the email");
    expect(html).toContain("Nothing is recorded until you check it and click Save payment.");
    expect(onRecord).not.toHaveBeenCalled();
  });

  it("an invoice paid since the e-mail (live balance 0) loses its button", () => {
    const html = renderToStaticMarkup(createElement(InvoiceRemittanceView, { suggestion: s, currentId: "id-INV-0003", balances: new Map([...balances, ["id-INV-0001", 0]]), onRecord: vi.fn() }));
    expect(html).not.toContain("Record payment on INV-0001?");
  });
});

// Follow-up to #758 (ChatGPT's and Neon's nice-to-haves).
describe("follow-up to #758: not paid yet, foreign and negative figures, already recorded, newest payments", () => {
  const one350 = [inv("INV-0001", 350)];
  const render = (s: ReturnType<typeof remittanceSuggestion>, payments: RecordedPayment[] = []) =>
    renderToStaticMarkup(createElement(InvoiceRemittanceView, { suggestion: s!, currentId: "id-INV-0001", balances: new Map([["id-INV-0001", 350]]), payments, onRecord: vi.fn() }));

  // ChatGPT 2: "Unpaid £350" and "scheduled for 12/12" are UNSURE even from the customer, with "check it has arrived".
  it.each([
    ["Remittance: INV-0001 Unpaid £350.00", "Remittance advice"],
    ["Payment of £350.00 for INV-0001 is scheduled for 12/12/2026", "Payment run"],
    ["Remittance advice: INV-0001 £350.00 will be paid on 12/12/2026 by BACS.", "Remittance"],
    ["Remittance: INV-0001 £350.00 due by 12/12/2026.", "Remittance advice"],
  ])("from the customer, %j is UNSURE: check the money has arrived", (body, subject) => {
    const s = remittanceSuggestion(email(body, { subject }), one350)!;
    expect(s).toMatchObject({ notYetPaid: true, lines: [{ ref: "INV-0001", senderKnown: true }] });
    const html = render(s);
    expect(html).toContain("invoice-remittance-unsure");
    expect(html).not.toContain("Looks like a remittance");
    expect(html).toContain("check the money has arrived in the bank before recording");
    expect(html).toContain("Record payment on INV-0001?");
  });

  it("a plain remittance from the customer is not \"not paid yet\"", () => {
    const s = remittanceSuggestion(email(SINGLE), INVOICES)!;
    expect(s.notYetPaid).toBe(false);
    expect(renderToStaticMarkup(createElement(InvoiceRemittanceView, { suggestion: s, currentId: "id-INV-0001", balances: new Map([["id-INV-0001", 1200]]), onRecord: vi.fn() }))).not.toContain("remittance-not-yet-paid");
  });

  // ChatGPT 5: a figure straight after €, $, a minus or "(" is never listed as £.
  it.each([
    ["Remittance: INV-0001 €100.00 paid by BACS.", []],
    ["Remittance: INV-0001 $100.00 paid by BACS.", []],
    ["Remittance: INV-0001 € 100.00 paid by BACS.", []],
    ["Remittance: INV-0001 paid by BACS, credit -£100.00 and £350.00.", [350]],
    ["Remittance: INV-0001 paid by BACS, less (£100.00) credit, £250.00 paid.", [250]],
    ["Remittance: INV-0001 paid by BACS, -100.00 adjustment, 250.00 paid.", [250]],
    ["Remittance: INV-0001 £350.00 paid by BACS.", [350]],
  ] as const)("%j lists %j", (body, mentions) => {
    expect(remittanceSuggestion(email(body), one350)!.lines[0].mentions).toEqual([...mentions]);
  });

  // ChatGPT 1: "already recorded" is a question, never a claim.
  it("a payment entered since the e-mail is asked about: \"already recorded on <date> (…), is it this one?\"", () => {
    const part = remittanceSuggestion(email("Paid INV-0001 £100.00 by BACS."), one350)!;
    const html = render(part, [{ invoiceId: "id-INV-0001", amount: 100, paidOn: "2026-12-05", createdAt: "2026-12-06T10:00:00Z" }]);
    expect(html).toContain("already recorded on 06/12/2026 (£100.00 paid 05/12/2026), is it this one? If not, use Record payment on the invoice.");
  });

  // ChatGPT 3: the payments are read newest first, so the latest 500 are the ones read.
  it("loadRecordedPayments reads newest first", async () => {
    const { db, calls } = fakeDb({ invoice_payments: [] });
    await loadRecordedPayments(db as never, ["id-INV-0001"]);
    expect(calls.find((c) => c.table === "invoice_payments" && c.op === "order")?.args).toEqual(["created_at", { ascending: false }]);
    expect(calls.find((c) => c.table === "invoice_payments" && c.op === "limit")?.args).toEqual([500]);
  });
});

// Neon's nice-to-have on #758: paying ANOTHER invoice in full from the banner keeps the open invoice open.
describe("lib/invoice-pay-view: the view after a payment", () => {
  it("closes the view only when nothing is open or the open invoice is the one paid", () => {
    expect(paidLeavesView(null, { id: "a", reference: "INV-0001" })).toBe(true);
    expect(paidLeavesView({ id: "a", reference: "INV-0001" }, { id: "a", reference: "INV-0001" })).toBe(true);
    expect(paidLeavesView({ id: "c", reference: "INV-0003" }, { id: "a", reference: "INV-0001" })).toBe(false);
    expect(paidLeavesView({ reference: "INV-0003" }, { reference: "INV-0001" })).toBe(false);
    expect(paidLeavesView({ reference: "INV-0001" }, { id: "a", reference: "INV-0001" })).toBe(true);
  });

  it("the payment-saved words are unchanged from the page", () => {
    expect(paymentSavedMessage("INV-0001", { paid: true, recovered: false, amount: 350, balance: 0 })).toBe("INV-0001 paid in full - £350.00 received");
    expect(paymentSavedMessage("INV-0001", { paid: true, recovered: true, amount: 350, balance: 0 })).toBe("INV-0001 paid in full");
    expect(paymentSavedMessage("INV-0001", { paid: false, recovered: false, amount: 100, balance: 250 })).toBe("£100.00 recorded on INV-0001. Part paid: £250.00 still to pay.");
    expect(paymentSavedMessage("INV-0001", { paid: false, recovered: true, amount: 100, balance: 250 })).toBe("The payment on INV-0001 had been saved. Part paid: £250.00 still to pay.");
  });

  it("the invoices page uses it: a payment in full leaves the view only through paidLeavesView", () => {
    const page = readFileSync(path.resolve(__dirname, "../../app/(dashboard)/invoices/page.tsx"), "utf8");
    expect(page).toContain("if (paid && paidLeavesView(viewingInvoice, invoice)) { setViewingInvoice(null); showPaid(); }"); // showPaid: Paid, under Done (invoices-list-parts.test.ts)
    expect(page).toContain("toast.success(paymentSavedMessage(invoice.reference, { paid, recovered, amount, balance: result.balance }));");
  });
});

// Second follow-up to #758 (reviewers' nice-to-haves on #796): more figures that aren't pounds paid, "£1,200.000", more "not paid yet" words.
describe("second follow-up to #758: figures that aren't pounds, and more not-yet-paid words", () => {
  const one350 = [inv("INV-0001", 350)];
  const listed = (body: string) => remittanceSuggestion(email(body), one350)!.lines[0].mentions;

  // 1. Currency words, a spaced or Unicode minus, "( £" and a trailing "-" are never listed as £.
  it.each([
    ["Remittance: INV-0001 EUR 100.00 paid by BACS.", []],
    ["Remittance: INV-0001 100.00 EUR paid by BACS.", []],
    ["Remittance: INV-0001 USD 100.00 paid by BACS.", []],
    ["Remittance: INV-0001 100.00 USD paid by BACS.", []],
    ["Remittance: INV-0001 100.00 euros paid by BACS.", []],
    ["Remittance: INV-0001 £100.00 EUR paid by BACS.", []],
    ["Remittance: INV-0001 paid by BACS, credit - £100.00 and £250.00 paid.", [250]],
    ["Remittance: INV-0001 paid by BACS, credit − £100.00 and £250.00 paid.", [250]],
    ["Remittance: INV-0001 paid by BACS, credit −£100.00 and £250.00 paid.", [250]],
    ["Remittance: INV-0001 paid by BACS, less ( £100.00 ) credit, £250.00 paid.", [250]],
    ["Remittance: INV-0001 paid by BACS, adjustment £100.00- and £250.00 paid.", [250]],
    ["Remittance: INV-0001 paid by BACS, adjustment 100.00- and 250.00 paid.", [250]],
    ["Remittance: INV-0001 paid by BACS, adjustment £100.00−, £250.00 paid.", [250]],
  ] as const)("%j lists %j", (body, mentions) => {
    expect(listed(body)).toEqual([...mentions]);
  });

  it.each([
    ["Remittance: INV-0001 £350.00 GBP paid by BACS.", [350]],
    ["Remittance: INV-0001 350.00 GBP paid by BACS.", [350]],
    ["Remittance: INV-0001 - £350.00 paid by BACS.", [350]],
    ["Remittance INV-0001 03/12/2026 - £350.00", [350]],
    ["Remittance: INV-0001 paid by BACS - Acme £350.00-INV", [350]],
    ["Remittance: INV-0001 £350.00 paid by BACS.", [350]],
  ] as const)("controls: %j still lists %j", (body, mentions) => {
    expect(listed(body)).toEqual([...mentions]);
  });

  // 2. "£1,200.000" is not £1.
  it.each([
    "Remittance: INV-0001 paid by BACS £1,200.000.",
    "Remittance: INV-0001 paid by BACS 1,200.000.",
    "Remittance: INV-0001 paid by BACS £1,20.",
  ])("%j lists no figure (never £1)", (body) => {
    expect(listed(body)).toEqual([]);
  });

  it("£1,200.00, £1,200 and £1,200, are still read", () => {
    expect(listed("Remittance: INV-0001 paid by BACS £1,200.00.")).toEqual([1200]);
    expect(listed("Remittance: INV-0001 paid by BACS £1,200 in full")).toEqual([1200]);
    expect(listed("Remittance: INV-0001 paid by BACS £1,200, thanks")).toEqual([1200]);
  });

  // 3. More "not paid yet" words.
  it.each([
    ["Remittance: INV-0001 £350.00, we will pay on Friday.", "Remittance advice"],
    ["Remittance: INV-0001 £350.00 payment pending.", "Remittance advice"],
    ["Remittance: INV-0001 £350.00 pending approval.", "Remittance advice"],
    ["Remittance: INV-0001 £350.00 due tomorrow.", "Remittance advice"],
    ["Remittance: INV-0001 £350.00 due today.", "Remittance advice"],
    ["Remittance: INV-0001 £350.00 due next week.", "Remittance advice"],
  ])("%j is \"not paid yet\"", (body, subject) => {
    expect(remittanceSuggestion(email(body, { subject }), one350)).toMatchObject({ notYetPaid: true });
  });

  it("a plain remittance is not \"not paid yet\" (no pending, no will pay)", () => {
    expect(remittanceSuggestion(email("Paid INV-0001 £350.00 by BACS today. Thanks, accounts."), one350)).toMatchObject({ notYetPaid: false });
  });
});
