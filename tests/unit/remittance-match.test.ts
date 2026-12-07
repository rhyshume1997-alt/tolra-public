/**
 * BOUNDARY: unit tests for Track D's remittance suggestion (lib/remittance-match.ts, lib/remittance-load.ts, lib/email-reply-text.ts and
 * the banner in components/invoices/invoice-remittance-suggestion.tsx). Real-looking remittance advices and replies. Pins: our invoice
 * numbers and their amounts are found (several in one remittance), a payment is offered only on an open invoice for its customer (or an
 * exact-balance amount), "not paid", disputes, questions and our own quoted invoice e-mail never are, and nothing is recorded without
 * the person's click (the loader only reads; rendering the banner calls nothing).
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({ default: ({ href, children, className }: { href: string; children: unknown; className?: string }) => createElement("a", { href, className }, children as never) }));

import { InvoiceRemittanceView, RemittanceHintText } from "@/components/invoices/invoice-remittance-suggestion";
import { newReplyText } from "@/lib/email-reply-text";
import { invoiceSearchFilter, invoiceSearchRef, invoiceSearchSpellings, loadInvoiceRemittances, loadRecordedPayments } from "@/lib/remittance-load";
import { REMITTANCE_AUTO_RECORD, type RecordedPayment, type RemittanceEmail, type RemittanceInvoice, liveRemittanceLine, remittanceQuestion, remittanceSuggestion, remittancesFor } from "@/lib/remittance-match";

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

describe("remittanceSuggestion: finds our invoices and their amounts", () => {
  it("a single-invoice remittance advice: INV-0001, £1,200.00, the balance; a date is not an amount", () => {
    const s = remittanceSuggestion(email(SINGLE), INVOICES);
    expect(s).not.toBeNull();
    expect(s!.total).toBe(1200);
    expect(s!.lines).toEqual([expect.objectContaining({ ref: "INV-0001", invoiceId: "id-INV-0001", state: "open", balance: 1200, amountInEmail: 1200, agrees: true, basis: "sender" })]);
  });

  // Re-review 2 of #758 (RR3): an unlabelled table figure is information, never claimed as the amount paid.
  it("several invoices in one remittance: one line each with its figure as information, a paid one and one not ours without a basis", () => {
    const s = remittanceSuggestion(email(MULTI), INVOICES)!;
    expect(s.total).toBe(1788.5);
    expect(s.lines.map((l) => [l.ref, l.state, l.amountInEmail, l.mentions, l.agrees, l.basis])).toEqual([
      ["INV-0001", "open", null, [1200], null, "sender"],
      ["INV-0003", "open", null, [480.5], null, "sender"],
      ["INV-0004", "paid", null, [96], null, null],
      ["INV-0099", "unknown", null, [12], null, null],
    ]);
  });

  it("a short note from the customer: \"we've paid INV-0002 today, £350.00\"", () => {
    const s = remittanceSuggestion(email("Hi John,\nWe've paid INV-0002 today, £350.00 by BACS.\nThanks\nSarah", { fromAddress: "sarah.jones@acme-engineering.co.uk", subject: "Payment" }), INVOICES);
    expect(s!.lines[0]).toMatchObject({ ref: "INV-0002", amountInEmail: 350, agrees: true, basis: "sender" });
  });

  it("an amount before the invoice number in the same sentence is still its amount", () => {
    const s = remittanceSuggestion(email("Please find payment of £1,200.00 for INV-0001 sent today by bank transfer.", { subject: "Payment" }), INVOICES);
    expect(s!.lines[0]).toMatchObject({ amountInEmail: 1200, agrees: true });
  });

  it("a part payment: suggested, flagged as not the balance", () => {
    const s = remittanceSuggestion(email("Payment of £500.00 has been made against INV-0001 as agreed, balance to follow.", { subject: "Part payment" }), INVOICES);
    expect(s!.lines[0]).toMatchObject({ amountInEmail: 500, agrees: false, basis: "sender" });
  });

  it("from a payments system we don't hold: only when the amount is exactly the balance", () => {
    const system = { fromAddress: "noreply@payments.examplebank.co.uk", subject: "Remittance advice from Acme Engineering Ltd" };
    expect(remittanceSuggestion(email("Remittance: INV-0002 £350.00", system), INVOICES)!.lines[0]).toMatchObject({ basis: "amount" });
    expect(remittanceSuggestion(email("Remittance: INV-0002 £300.00", system), INVOICES)).toBeNull();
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

  it("a stranger whose amount isn't exactly the balance", () => {
    expect(remittanceSuggestion(email("BACS payment made for INV-0001: £1,000.00", { fromAddress: "someone@gmail.com" }), INVOICES)).toBeNull();
  });
});

describe("Track A's inbox label (inbound_emails.kind)", () => {
  const plain = "INV-0002   350.00\nThanks, Acme Accounts";

  it("labelled remittance stands in for the payment words; nothing else is relaxed", () => {
    expect(remittanceSuggestion(email(plain, { subject: "Acme Engineering" }), INVOICES)).toBeNull();
    expect(remittanceSuggestion(email(plain, { subject: "Acme Engineering", kind: "remittance" }), INVOICES)!.lines[0]).toMatchObject({ ref: "INV-0002", amountInEmail: 350, basis: "sender" });
    expect(remittanceSuggestion(email("INV-0002 hasn't been paid yet.", { subject: "Acme", kind: "remittance" }), INVOICES)).toBeNull();
    expect(remittanceSuggestion(email("INV-0002 300.00", { subject: "Acme", kind: "remittance", fromAddress: "x@gmail.com" }), INVOICES)).toBeNull();
  });

  it.each(["auto_reply", "bounce", "system", "supplier_invoice", "complaint"] as const)("labelled %s: never, even as a full remittance advice", (kind) => {
    expect(remittanceSuggestion(email(SINGLE, { kind }), INVOICES)).toBeNull();
  });
});

// Review of #758, must-fix 1: each invoice number takes its own amount, never the last one on the line.
describe("each invoice number with its own amount", () => {
  const both350 = [inv("INV-0001", 350), inv("INV-0002", 350)];
  const bureau = { fromAddress: "payments@bureau.example", subject: "Remittance" };

  it("\"Paid INV-0001 £100.00, INV-0002 £350.00\" from a bureau: each number keeps its own figure, but none is labelled paid, so no basis", () => {
    expect(remittanceSuggestion(email("Paid INV-0001 £100.00, INV-0002 £350.00", bureau), both350)).toBeNull();
    // Labelled paid, the bureau's exact INV-0002 amount is a basis and INV-0001's £100 is not.
    const s = remittanceSuggestion(email("INV-0001 paid £100.00, INV-0002 paid £350.00", bureau), both350)!;
    expect(s.lines.map((l) => [l.ref, l.amountInEmail, l.agrees, l.basis])).toEqual([["INV-0001", 100, false, null], ["INV-0002", 350, true, "amount"]]);
  });

  it("the same line from the customer: offered, each with its own figure as information", () => {
    const s = remittanceSuggestion(email("Paid INV-0001 £100.00, INV-0002 £350.00"), both350)!;
    expect(s.lines.map((l) => [l.ref, l.amountInEmail, l.mentions, l.agrees, l.basis])).toEqual([["INV-0001", null, [100], null, "sender"], ["INV-0002", null, [350], null, "sender"]]);
  });

  it("amounts before the numbers on a shared line can't be paired: no amount and no agreement for either", () => {
    const s = remittanceSuggestion(email("Paid £100.00 INV-0001, £350.00 INV-0002"), both350)!;
    expect(s.lines.map((l) => [l.ref, l.amountInEmail, l.agrees])).toEqual([["INV-0001", null, null], ["INV-0002", null, null]]);
    expect(remittanceSuggestion(email("Paid £100.00 INV-0001, £350.00 INV-0002", bureau), both350)).toBeNull();
  });

  // Review of #758, nice-to-have 4: the subject's number no longer hides the body's amount.
  it("a number in the subject with its amount in the body", () => {
    const s = remittanceSuggestion(email(["INV-0001 £500.00", "Bank fee £2.00"].join("\n"), { subject: "Remittance for INV-0001" }), INVOICES)!;
    expect(s.lines).toHaveLength(1);
    // Not the e-mail's only figure (a bank fee too) and not labelled paid: shown as information, no agreement claimed.
    expect(s.lines[0]).toMatchObject({ ref: "INV-0001", amountInEmail: null, mentions: [500], agrees: null, basis: "sender", snippet: "INV-0001 £500.00" });
    expect(remittanceSuggestion(email(["INV-0001 paid £500.00", "Bank fee £2.00"].join("\n"), { subject: "Remittance for INV-0001" }), INVOICES)!.lines[0]).toMatchObject({ amountInEmail: 500 });
  });
});

// Re-review of #758, RR1: the amount PAID, not the invoice's value first on the line.
describe("RR1: gross, discount and paid on one line", () => {
  const one350 = [inv("INV-0001", 350)];
  const stranger = { fromAddress: "noreply@payments.examplebank.co.uk", subject: "Remittance advice" };

  it.each([
    ["INV-0001 gross £350.00, paid £100.00", 100],
    ["INV-0001  Invoice value £350.00  Amount paid £100.00", 100],
    ["INV-0001 £350.00 less 2% £7.00 paid £343.00", 343],
  ])("\"%s\" from an address we don't hold: the paid amount, not the balance, so it is not let through", (body, paid) => {
    expect(remittanceSuggestion(email(body, stranger), one350)).toBeNull();
    // From the customer it is offered, as a part payment flagged as not the balance.
    expect(remittanceSuggestion(email(body), one350)!.lines[0]).toMatchObject({ amountInEmail: paid, agrees: false, basis: "sender" });
  });

  it("\"gross … net …\" has no paid figure: information only, never a basis for a stranger", () => {
    expect(remittanceSuggestion(email("INV-0001 gross 350.00 net 343.00", stranger), one350)).toBeNull();
    expect(remittanceSuggestion(email("INV-0001 gross 350.00 net 343.00"), one350)!.lines[0]).toMatchObject({ amountInEmail: null, mentions: [350, 343], agrees: null });
  });

  it("two different unlabelled amounts can't be told apart: no amount, no agreement", () => {
    expect(remittanceSuggestion(email("INV-0001  350.00  100.00", stranger), one350)).toBeNull();
    expect(remittanceSuggestion(email("INV-0001  350.00  100.00"), one350)!.lines[0]).toMatchObject({ amountInEmail: null, agrees: null });
  });

  it("a single amount, or the same one twice, is still the amount", () => {
    expect(remittanceSuggestion(email("INV-0001  350.00  350.00", stranger), one350)!.lines[0]).toMatchObject({ amountInEmail: 350, agrees: true, basis: "amount" });
    expect(remittanceSuggestion(email("Paid INV-0001 £350.00 by BACS.", stranger), one350)!.lines[0]).toMatchObject({ amountInEmail: 350, basis: "amount" });
  });
});

// Re-review 2 of #758, RR3: a figure counts as PAID only when labelled paid right before it, or it is the e-mail's only figure.
describe("RR3: only a paid figure is ever an exact match", () => {
  const one350 = [inv("INV-0001", 350)];
  const stranger = { fromAddress: "noreply@payments.examplebank.co.uk", subject: "Remittance advice" };

  it.each([
    ["INV-0001 Balance £350.00", [350]],
    ["INV-0001 VAT £350.00", [350]],
  ])("\"%s\": a balance or VAT figure is never the amount paid, even as the only figure", (body, mentions) => {
    expect(remittanceSuggestion(email(body, stranger), one350)).toBeNull();
    expect(remittanceSuggestion(email(body), one350)!.lines[0]).toMatchObject({ amountInEmail: null, mentions, agrees: null, basis: "sender" });
  });

  it("\"payment ref 12345\" is not a paid label: the paid £100 stays the amount", () => {
    const body = "INV-0001 paid £100.00, payment ref 12345, gross £350.00";
    expect(remittanceSuggestion(email(body, stranger), one350)).toBeNull();
    expect(remittanceSuggestion(email(body), one350)!.lines[0]).toMatchObject({ amountInEmail: 100, agrees: false });
  });

  it("a table with gross and paid columns: the \"Total paid\" line, never the gross total", () => {
    const body = ["Invoice  Gross  Paid", "INV-0001  £350.00  £100.00", "Total gross £350.00", "Total paid £100.00"].join("\n");
    expect(remittanceSuggestion(email(body, stranger), one350)).toBeNull();
    const s = remittanceSuggestion(email(body), one350)!;
    expect(s.total).toBe(100);
    expect(s.lines[0]).toMatchObject({ amountInEmail: 100, agrees: false });
  });

  it("a later paid-labelled mention replaces the first one", () => {
    const body = ["INV-0001 £350.00", "", "Breakdown: INV-0001 gross £350.00 paid £100.00"].join("\n");
    expect(remittanceSuggestion(email(body, stranger), one350)).toBeNull();
    expect(remittanceSuggestion(email(body), one350)!.lines[0]).toMatchObject({ amountInEmail: 100, agrees: false, mentions: [350, 100] });
  });

  it("paid wins over net: \"paid £350.00 (net £291.67 + VAT £58.33)\"", () => {
    const body = "INV-0001 paid £350.00 (net £291.67 + VAT £58.33)";
    expect(remittanceSuggestion(email(body), one350)!.lines[0]).toMatchObject({ amountInEmail: 350, agrees: true });
    expect(remittanceSuggestion(email(body, stranger), one350)!.lines[0]).toMatchObject({ amountInEmail: 350, basis: "amount" });
  });

  it("still an exact match: the e-mail's only figure, or one labelled paid", () => {
    expect(remittanceSuggestion(email("INV-0001 £350.00", stranger), one350)!.lines[0]).toMatchObject({ amountInEmail: 350, agrees: true, basis: "amount" });
    expect(remittanceSuggestion(email("Payment of £350.00 for INV-0001 has been made.", stranger), one350)!.lines[0]).toMatchObject({ amountInEmail: 350, basis: "amount" });
  });

  it("the banner shows unlabelled figures as information, with no \"not the same\" claim", () => {
    const s = remittanceSuggestion(email("INV-0001  350.00  100.00"), one350)!;
    const html = renderToStaticMarkup(createElement(InvoiceRemittanceView, { suggestion: s, currentId: "id-INV-0001", balances: new Map([["id-INV-0001", 350]]), onRecord: vi.fn() }));
    expect(html).toContain("Email mentions £350.00, £100.00 · balance due £350.00");
    expect(html).not.toContain("not the same");
    expect(html).toContain("Record payment on INV-0001?");
  });
});

// Review of #758, must-fix 2: worked out from the live balance, and never offered again once its payment is recorded.
describe("liveRemittanceLine: as the invoice stands now", () => {
  const part = remittanceSuggestion(email("Paid INV-0001 £100.00 by BACS."), [inv("INV-0001", 350)])!;
  const line = part.lines[0];
  const payment = (over: Partial<RecordedPayment> = {}): RecordedPayment => ({ invoiceId: "id-INV-0001", amount: 100, paidOn: "2026-12-05", createdAt: "2026-12-05T10:00:00Z", ...over });

  it("before anything is recorded: offered, flagged as a part payment", () => {
    expect(liveRemittanceLine(line, part, 350, [])).toMatchObject({ canRecord: true, agrees: false, alreadyRecorded: null });
  });

  it("after the part payment from this e-mail is recorded (balance 350 → 250): not offered again, says so", () => {
    const live = liveRemittanceLine(line, part, 250, [payment()]);
    expect(live).toMatchObject({ canRecord: false, balance: 250, alreadyRecorded: { amount: 100 } });
    const html = renderToStaticMarkup(createElement(InvoiceRemittanceView, { suggestion: part, currentId: "id-INV-0001", balances: new Map([["id-INV-0001", 250]]), payments: [payment()], onRecord: vi.fn() }));
    expect(html).not.toContain("Record payment on INV-0001?");
    expect(html).toContain("already recorded: £100.00");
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

  it("RR2: an e-mail with no amount never hides the button; a payment on another invoice doesn't count", () => {
    const noAmount = remittanceSuggestion(email("Remittance: INV-0001 paid by BACS."), [inv("INV-0001", 350)])!;
    expect(noAmount.lines[0].amountInEmail).toBeNull();
    const since = payment({ amount: 350, paidOn: "2026-12-05", createdAt: "2026-12-05T10:00:00Z" });
    expect(liveRemittanceLine(noAmount.lines[0], noAmount, 350, [since])).toMatchObject({ canRecord: true, alreadyRecorded: null, otherRecorded: [since] });
    expect(liveRemittanceLine(line, part, 350, [payment({ invoiceId: "id-INV-0002" })])).toMatchObject({ canRecord: true, alreadyRecorded: null, otherRecorded: [] });
  });

  it("a different amount recorded around the e-mail: still offered, with a warning", () => {
    const live = liveRemittanceLine(line, part, 300, [payment({ amount: 50 })]);
    expect(live).toMatchObject({ canRecord: true, alreadyRecorded: null });
    expect(live.otherRecorded).toHaveLength(1);
  });

  it("agreement and basis follow the live balance: an exact-balance bureau line stops being offered once the balance moves", () => {
    const bureau = remittanceSuggestion(email("Remittance: INV-0002 £350.00", { fromAddress: "noreply@payments.examplebank.co.uk" }), INVOICES)!;
    expect(liveRemittanceLine(bureau.lines[0], bureau, 350, [])).toMatchObject({ agrees: true, basis: "amount", canRecord: true });
    expect(liveRemittanceLine(bureau.lines[0], bureau, 250, [])).toMatchObject({ agrees: false, basis: null, canRecord: false });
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
  it("keeps only remittances that may record on this invoice, newest first", () => {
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
    expect(found[0].lines.filter((l) => l.basis).map((l) => l.ref)).toEqual(["INV-0001", "INV-0003"]);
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
    expect(html).toContain("Total in the email £1,788.50");
    expect(html).toContain("Nothing is recorded until you check the amount and click Save payment.");
    expect(onRecord).not.toHaveBeenCalled();
  });

  it("an invoice paid since the e-mail (live balance 0) loses its button", () => {
    const html = renderToStaticMarkup(createElement(InvoiceRemittanceView, { suggestion: s, currentId: "id-INV-0003", balances: new Map([...balances, ["id-INV-0001", 0]]), onRecord: vi.fn() }));
    expect(html).not.toContain("Record payment on INV-0001?");
  });

  it("the hint beside the amount says what the e-mail gave, and warns when it isn't the balance", () => {
    expect(renderToStaticMarkup(createElement(RemittanceHintText, { hint: { invoiceId: "x", amount: 1200, agrees: true, receivedAt: "2026-12-05T09:30:00Z" } }))).toContain("says £1,200.00 was paid.");
    expect(renderToStaticMarkup(createElement(RemittanceHintText, { hint: { invoiceId: "x", amount: null, agrees: null, receivedAt: null, mentions: [350, 100] } }))).toContain("mentions £350.00, £100.00: check which was paid.");
    expect(renderToStaticMarkup(createElement(RemittanceHintText, { hint: { invoiceId: "x", amount: 500, agrees: false, receivedAt: null } }))).toContain("That is not the balance due: check before saving.");
  });
});
