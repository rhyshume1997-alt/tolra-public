/**
 * Track D (plan PR 15, addendum g): "Record payment on INV-0001?" from a customer's remittance or "paid" e-mail. Pure: no database.
 *
 * INPUT: one inbound e-mail, and our invoices (number, customer, status, balance due, the addresses we hold for the customer).
 * OUTPUT: a remittance suggestion listing each of OUR invoices the e-mail names, with the amount the e-mail gives for it, or null.
 *
 * SUGGEST ONLY. Nothing here records money. Each line's button only opens today's Record payment box, which starts at the invoice's
 * balance due (as today) with the e-mail's amount shown beside it; a person checks it and clicks Save payment (record_invoice_payment).
 * REMITTANCE_AUTO_RECORD stays false and is pinned by a test. Never record a payment from this module or its callers without a click.
 *
 * A suggestion needs ALL of:
 *   - payment words in the subject or the sender's own new text ("remittance", "payment advice", "we have paid", "BACS", "transferred",
 *     "settled") or Track A's inbox label "remittance" (lib/integrations/microsoft/inbox-kinds, stored once p184 is applied), and no
 *     "not paid", "dispute", "on hold" or payment question; a bounce, auto-reply, system, supplier or complaint label is never one;
 *   - at least one of our invoice numbers (INV-0001) in the subject or new text, for an issued, unpaid invoice;
 *   - for each such invoice: the sender is that invoice's customer (address, or their own company domain, never gmail etc.), or the
 *     e-mail's amount for it is exactly its balance due (a remittance sent by a payments system, from an address we don't hold).
 * Several invoices in one remittance give one line each. A named invoice that is already paid, a draft, or not ours shows as such,
 * without a button.
 */
import { newReplyText } from "@/lib/email-reply-text";
import { type InboxKind, NEVER_RFQ_KINDS, SUPPLIER_KINDS } from "@/lib/integrations/microsoft/inbox-kinds";
import { senderMatches } from "@/lib/po-capture";

/** Never true here: a person always confirms the payment (pinned by tests/unit/remittance-match.test.ts). */
export const REMITTANCE_AUTO_RECORD = false;

export type RemittanceEmail = {
  id: string; fromAddress: string | null; subject: string | null; bodyText: string | null; receivedAt: string | null;
  /** Track A's inbox label (inbound_emails.kind, p184), when stored. A label never acts on its own: every other rule still applies. */
  kind?: InboxKind | null;
};

/** Labels that are never a customer's payment: bounces, auto-replies, system and supplier mail, complaints. */
const NOT_REMITTANCE_KINDS = new Set<InboxKind>([...NEVER_RFQ_KINDS, ...SUPPLIER_KINDS, "complaint"]);
export type RemittanceInvoice = {
  id: string;
  ref: string;
  customer: string;
  /** The stored status (issued, partial, overdue, paid, void, draft…). */
  status: string;
  /** Balance due in pounds (lib/receivables balanceDue). */
  balance: number;
  customerEmails: readonly string[];
};
export type RemittanceLine = {
  ref: string;
  invoiceId: string | null;
  /** "open": a payment can be recorded; "paid": nothing left to pay; "closed": draft, void, cancelled or written off; "unknown": not one of ours. */
  state: "open" | "paid" | "closed" | "unknown";
  balance: number | null;
  /** The amount the e-mail gives for this invoice, or null when it gives none. */
  amountInEmail: number | null;
  /** The e-mail's amount is exactly the balance due. null when either is unknown. */
  agrees: boolean | null;
  /** Why this line may be recorded: the sender is the customer, or the amount is exactly the balance. null when it may not. */
  basis: "sender" | "amount" | null;
  snippet: string;
};
export type RemittanceSuggestion = {
  emailId: string;
  receivedAt: string | null;
  lines: RemittanceLine[];
  /** A total the e-mail states ("Total paid: £1,500.00"), or null. */
  total: number | null;
};

const INVOICE_REF = /\bINV-?\s?(\d{2,})\b/gi;
const HAS_INVOICE_REF = /\bINV-?\s?\d{2,}\b/i;
const PAYMENT_WORDS = /\b(?:remittance|remit(?:ted)?|payment\s+(?:advice|notification|confirmation|run)|(?:payment|funds)\s+(?:has\s+been\s+|have\s+been\s+|was\s+|were\s+)?(?:made|sent|processed|released|transferred|scheduled|issued)|(?:we|i)\s+(?:have\s+)?(?:paid|settled|transferred|sent\s+payment)|(?:has|have)\s+(?:now\s+)?been\s+(?:paid|settled|made|sent|processed|transferred)|payment\s+of\s+£|paid\s+(?:today|by\s+bacs|via|in\s+full)|bacs|faster\s+payment|bank\s+transfer|cheque\s+(?:enclosed|sent|posted))\b/i;
const NOT_PAID = [
  /\b(?:not|\w*n't|yet\s+to|unable\s+to|cannot)\s+(?:been\s+|be\s+)?(?:paid|pay|settle[d]?|remit)\b/i,
  // Not "queries" or "incorrect": remittance footers say "if you have any queries" / "if any details are incorrect".
  /\b(?:dispute[ds]?|disputing|on\s+hold|wrong\s+(?:amount|price|invoice)|credit\s+note\s+(?:required|needed)|please\s+(?:re-?issue|amend))\b/i,
  // A question about payment ("Has INV-0001 been paid?") at the start of its sentence; "We have paid…, can you confirm?" is not one.
  /(?:^|[.!?\n]\s*)(?:when|has|have|was|did|is|could|can)\b[^.?!\n]{0,60}\b(?:paid|payment)\b[^.?!\n]{0,60}\?/im,
];
/** Money: £1,200.00, 1200.00, £1200, 1,200.00 GBP. Not a date (03.11.2026) or a version (1.2.3). */
const MONEY = /(?<![\d.,/])(?:£\s?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{2}))?|(\d{1,3}(?:,\d{3})+|\d+)\.(\d{2}))(?![\d]|[./]\d)/g;
const TOTAL_LINE = /\b(?:total|amount\s+paid|payment\s+amount|sum\s+of|total\s+paid|net\s+payment)\b[^\n]*/i;

const refKey = (ref: string) => ref.toUpperCase().replace(/[\s-]/g, "");

function moneyIn(text: string): number[] {
  const out: number[] = [];
  for (const m of text.matchAll(MONEY)) {
    const whole = (m[1] ?? m[3] ?? "").replace(/,/g, "");
    const pence = m[2] ?? m[4] ?? "00";
    const value = Number(`${whole}.${pence}`);
    if (Number.isFinite(value) && value > 0) out.push(value);
  }
  return out;
}

function snippetOf(line: string) {
  return line.replace(/\s+/g, " ").trim().slice(0, 160);
}

/** Exact to the penny. */
const samePence = (a: number, b: number) => Math.round(a * 100) === Math.round(b * 100);

function stateOf(invoice: RemittanceInvoice): RemittanceLine["state"] {
  const status = String(invoice.status ?? "").trim().toLowerCase() || "draft";
  if (["draft", "void", "voided", "cancelled", "canceled", "written_off"].includes(status)) return "closed";
  if (status === "paid" || invoice.balance <= 0) return "paid";
  return "open";
}

/** Is this e-mail a remittance naming our invoices? null when not (see the rules at the top). */
export function remittanceSuggestion(email: RemittanceEmail, invoices: readonly RemittanceInvoice[]): RemittanceSuggestion | null {
  const text = `${email.subject ?? ""}\n${newReplyText(email.bodyText)}`;
  if (email.kind && NOT_REMITTANCE_KINDS.has(email.kind)) return null;
  // Track A's "remittance" label stands in for the payment words; a "not paid", dispute or question still rules it out.
  if (!(PAYMENT_WORDS.test(text) || email.kind === "remittance") || NOT_PAID.some((r) => r.test(text))) return null;

  const byRef = new Map(invoices.map((i) => [refKey(i.ref), i]));
  const lines: RemittanceLine[] = [];
  const seen = new Set<string>();
  const textLines = text.split("\n");
  for (const line of textLines) {
    for (const m of line.matchAll(INVOICE_REF)) {
      const key = refKey(m[0]);
      if (seen.has(key)) continue;
      seen.add(key);
      const invoice = byRef.get(key) ?? null;
      // The amount on the same line, after the number (a remittance table: "INV-0001  03/11/2026  £1,200.00"); else none.
      const after = line.slice((m.index ?? 0) + m[0].length);
      const amounts = moneyIn(after);
      const amountInEmail = amounts.length ? amounts[amounts.length - 1] : null;
      const state = invoice ? stateOf(invoice) : "unknown";
      lines.push({
        ref: invoice?.ref ?? m[0].toUpperCase().replace(/\s/g, ""),
        invoiceId: invoice?.id ?? null,
        state,
        balance: invoice ? invoice.balance : null,
        amountInEmail,
        agrees: invoice && amountInEmail !== null ? samePence(amountInEmail, invoice.balance) : null,
        basis: null,
        snippet: snippetOf(line),
      });
    }
  }
  if (!lines.length) return null;

  const totalLine = textLines.find((l) => TOTAL_LINE.test(l) && !HAS_INVOICE_REF.test(l));
  const totals = totalLine ? moneyIn(totalLine) : [];
  const total = totals.length ? totals[totals.length - 1] : null;
  // One invoice named with its amount nowhere on its own line: the e-mail's stated total is its amount ("Please find payment of £1,200.00 for INV-0001").
  if (lines.length === 1 && lines[0].amountInEmail === null) {
    const all = moneyIn(text);
    const only = total ?? (new Set(all.map((a) => Math.round(a * 100))).size === 1 ? all[0] : null);
    if (only !== null) {
      lines[0].amountInEmail = only;
      lines[0].agrees = lines[0].balance !== null ? samePence(only, lines[0].balance) : null;
    }
  }

  for (const line of lines) {
    if (line.state !== "open" || !line.invoiceId) continue;
    const invoice = byRef.get(refKey(line.ref))!;
    if (senderMatches(email.fromAddress, invoice.customerEmails)) line.basis = "sender";
    else if (line.agrees) line.basis = "amount";
  }
  if (!lines.some((l) => l.basis)) return null;
  return { emailId: email.id, receivedAt: email.receivedAt, lines, total };
}

/** The suggestions that name one invoice and may record on it, newest e-mail first. */
export function remittancesFor(invoiceId: string, emails: readonly RemittanceEmail[], invoices: readonly RemittanceInvoice[]): RemittanceSuggestion[] {
  const time = (s: RemittanceSuggestion) => Date.parse(s.receivedAt ?? "") || 0;
  return emails
    .map((e) => remittanceSuggestion(e, invoices))
    .filter((s): s is RemittanceSuggestion => Boolean(s?.lines.some((l) => l.invoiceId === invoiceId && l.basis)))
    .sort((a, b) => time(b) - time(a));
}

/** "Record payment on INV-0001?" */
export function remittanceQuestion(ref: string): string {
  return `Record payment on ${ref}?`;
}
