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
import { invoiceSearchRef, loadInvoiceRemittances } from "@/lib/remittance-load";
import { REMITTANCE_AUTO_RECORD, type RemittanceEmail, type RemittanceInvoice, remittanceQuestion, remittanceSuggestion, remittancesFor } from "@/lib/remittance-match";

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

  it("several invoices in one remittance: one line each, a paid one and one not ours without a basis", () => {
    const s = remittanceSuggestion(email(MULTI), INVOICES)!;
    expect(s.total).toBe(1788.5);
    expect(s.lines.map((l) => [l.ref, l.state, l.amountInEmail, l.agrees, l.basis])).toEqual([
      ["INV-0001", "open", 1200, true, "sender"],
      ["INV-0003", "open", 480.5, true, "sender"],
      ["INV-0004", "paid", 96, false, null],
      ["INV-0099", "unknown", 12, null, null],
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
});

describe("the banner and the amount hint", () => {
  const s = remittanceSuggestion(email(MULTI), INVOICES)!;
  const balances = new Map(INVOICES.map((i) => [i.id, i.balance]));

  it("offers \"Record payment on …?\" for each open invoice, this one first; rendering calls nothing", () => {
    const onRecord = vi.fn();
    const html = renderToStaticMarkup(createElement(InvoiceRemittanceView, { suggestion: s, currentId: "id-INV-0003", balances, onRecord }));
    expect(html.indexOf("Record payment on INV-0003?")).toBeLessThan(html.indexOf("Record payment on INV-0001?"));
    expect(html).toContain("Email says £480.50 · balance due £480.50");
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
    expect(renderToStaticMarkup(createElement(RemittanceHintText, { hint: { invoiceId: "x", amount: 1200, agrees: true, receivedAt: "2026-12-05T09:30:00Z" } }))).toContain("says £1,200.00.");
    expect(renderToStaticMarkup(createElement(RemittanceHintText, { hint: { invoiceId: "x", amount: 500, agrees: false, receivedAt: null } }))).toContain("That is not the balance due: check before saving.");
  });
});
