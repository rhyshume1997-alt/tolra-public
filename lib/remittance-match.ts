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
  /**
   * The amount the e-mail says was PAID for this invoice: labelled paid / payment / remitted right before it, on a "total paid" line, or
   * the e-mail's only money figure (one invoice named). null otherwise: then nothing is claimed about agreement.
   */
  amountInEmail: number | null;
  /** Every figure the e-mail gives for this invoice, shown as information ("Email mentions £350.00, £100.00") when none is the paid one. */
  mentions: number[];
  /** The amount paid (amountInEmail) is exactly the balance due. null when either is unknown. */
  agrees: boolean | null;
  /** Why this line may be recorded: the sender is the customer, or the amount is exactly the balance. null when it may not. */
  basis: "sender" | "amount" | null;
  /** The sender is this invoice's customer (address, or their own company domain). */
  senderKnown: boolean;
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
/** A line stating the total paid ("Total paid: £1,500.00"), and any total line (shown only, never taken as paid when it isn't one). */
const PAID_TOTAL_LINE = /\b(?:total\s+paid|amount\s+paid|payment\s+amount|total\s+remitted|remittance\s+(?:amount|total)|net\s+payment)\b[^\n]*/i;
const TOTAL_LINE = /\b(?:total|sum\s+of)\b[^\n]*/i;

const refKey = (ref: string) => ref.toUpperCase().replace(/[\s-]/g, "");

/** Each amount in the text with the words just before it (since the previous amount): "gross £350.00, paid £100.00". */
function moneyWithLabels(text: string): Array<{ value: number; label: string }> {
  const out: Array<{ value: number; label: string }> = [];
  let from = 0;
  for (const m of text.matchAll(MONEY)) {
    const whole = (m[1] ?? m[3] ?? "").replace(/,/g, "");
    const pence = m[2] ?? m[4] ?? "00";
    const value = Number(`${whole}.${pence}`);
    const at = m.index ?? 0;
    if (Number.isFinite(value) && value > 0) out.push({ value, label: text.slice(from, at) });
    from = at + m[0].length;
  }
  return out;
}

function moneyIn(text: string): number[] {
  return moneyWithLabels(text).map((m) => m.value);
}

/**
 * Directly before an amount, the words that make it the amount PAID: "paid £100.00", "Amount paid: £100.00", "payment of £1,200.00",
 * "remitted £50.00". Only right before it: "payment ref 12345, gross £350.00" is not paid. Net, gross, VAT, balance, due and totals
 * other than "total paid" never are.
 */
const PAID_BEFORE = /\b(?:paid|payment(?:\s+amount)?(?:\s+of)?|remitted|remittance\s+amount|amount\s+paid|total\s+paid)\s*[:=]?\s*$/i;
/** Directly before an amount, a label saying it is NOT the amount paid (so it is never taken even as the e-mail's only figure). */
const NOT_PAID_BEFORE = /\b(?:gross|vat|balance|outstanding|due|total|invoice\s+(?:value|total|amount)|value|net|discount|less|fee|charges?)\b[^£\d\n]{0,12}$/i;

type Figure = { value: number; paid: boolean; notPaid: boolean };
function figuresIn(text: string): Figure[] {
  return moneyWithLabels(text).map((m) => {
    const paid = PAID_BEFORE.test(m.label);
    return { value: m.value, paid, notPaid: !paid && NOT_PAID_BEFORE.test(m.label) };
  });
}
const distinctValues = (values: number[]) => [...new Map(values.map((v) => [Math.round(v * 100), v])).values()];

/** In one invoice number's part of a line: the amount labelled paid (the last one), and every figure there, as information. */
function segmentAmounts(segment: string): { paid: number | null; mentions: number[] } {
  const found = figuresIn(segment);
  const paid = found.filter((f) => f.paid);
  return { paid: paid.length ? paid[paid.length - 1].value : null, mentions: distinctValues(found.map((f) => f.value)) };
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

/**
 * Each invoice number on one line with its own figures, from its part of the line: after it, up to the next invoice number (a
 * remittance table: "INV-0001  03/11/2026  £1,200.00", "Paid INV-0001 £100.00, INV-0002 £350.00", "INV-0001 gross £350.00, paid
 * £100.00"). A lone number with its amount just before it ("payment of £1,200.00 for INV-0001") takes that. When several numbers share
 * a line and an amount comes before the first of them ("£100.00 INV-0001, £350.00 INV-0002"), which belongs to which can't be told.
 */
function lineAmounts(line: string, refs: RegExpMatchArray[]): Array<{ paid: number | null; mentions: number[] }> {
  if (!refs.length) return [];
  const beforeText = line.slice(0, refs[0].index ?? 0);
  const before = moneyIn(beforeText);
  if (refs.length > 1 && before.length) return refs.map(() => ({ paid: null, mentions: [] }));
  return refs.map((m, i) => {
    const from = (m.index ?? 0) + m[0].length;
    const to = i + 1 < refs.length ? (refs[i + 1].index ?? line.length) : line.length;
    const segment = line.slice(from, to);
    if (moneyIn(segment).length) return segmentAmounts(segment);
    return refs.length === 1 && before.length ? segmentAmounts(beforeText) : { paid: null, mentions: [] };
  });
}

/** Why a line may be recorded, from its balance as it is now: an open invoice whose customer sent it, or exactly its balance. */
function basisOf(line: Pick<RemittanceLine, "state" | "invoiceId" | "senderKnown" | "agrees">): RemittanceLine["basis"] {
  if (line.state !== "open" || !line.invoiceId) return null;
  return line.senderKnown ? "sender" : line.agrees ? "amount" : null;
}

/** A payment already on the invoice (invoice_payments, net of reversals): when it was recorded and the date it was paid. */
export type RecordedPayment = { invoiceId: string; amount: number; paidOn: string; createdAt: string };

/** How far before the e-mail a payment can be the one it describes (the bank's payment is often recorded before the remittance arrives). */
export const RECORDED_WINDOW_DAYS = 14;

const UK_DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit" });
/** The calendar date in the UK (YYYY-MM-DD) at this moment: paid_on dates are UK dates. */
export const ukDate = (ms: number) => UK_DAY.format(new Date(ms));

export type LiveRemittanceLine = RemittanceLine & {
  /**
   * A payment of the e-mail's amount entered on the invoice SINCE the e-mail came (and paid in the window, so not a late entry of an
   * old payment): taken as recorded from this e-mail, so the button goes. Never with no amount in the e-mail.
   */
  alreadyRecorded: RecordedPayment | null;
  /** Every other payment paid in the window before the e-mail or entered since: the button stays, with "check it isn't this payment". */
  otherRecorded: RecordedPayment[];
  /** The button may be offered: open, a basis, a balance left, and not already recorded. */
  canRecord: boolean;
};

/**
 * A line as it stands NOW: its balance, agreement and basis worked out again from the invoice's live balance (after any payment since
 * the page loaded), and whether the payment it describes was already recorded from it, so the same remittance is not offered twice.
 * Only a payment of the e-mail's amount entered since the e-mail came hides the button. One paid in the 14 days before it (the bank's
 * payment entered first, or an earlier instalment of the same amount) only adds "check it isn't this payment": the person decides.
 */
export function liveRemittanceLine(line: RemittanceLine, s: Pick<RemittanceSuggestion, "receivedAt">, liveBalance: number | null | undefined, payments: readonly RecordedPayment[]): LiveRemittanceLine {
  const balance = liveBalance ?? line.balance;
  const state: RemittanceLine["state"] = line.state === "open" && balance !== null && balance <= 0 ? "paid" : line.state;
  const agrees = balance !== null && line.amountInEmail !== null ? samePence(line.amountInEmail, balance) : null;
  const came = Date.parse(s.receivedAt ?? "");
  // paid_on is a UK date: the window starts 14 UK days before the e-mail. A payment with no paid_on is never "in the window".
  const windowStart = Number.isFinite(came) ? ukDate(came - RECORDED_WINDOW_DAYS * 86_400_000) : "";
  const paidInWindow = (p: RecordedPayment) => Boolean(p.paidOn) && p.paidOn >= windowStart;
  const enteredSince = (p: RecordedPayment) => Number.isFinite(came) && Date.parse(p.createdAt) >= came;
  const inWindow = payments.filter((p) => line.invoiceId && p.invoiceId === line.invoiceId && p.amount > 0
    && (!Number.isFinite(came) || enteredSince(p) || paidInWindow(p)));
  const amount = line.amountInEmail;
  const alreadyRecorded = amount === null ? null : inWindow.find((p) => samePence(p.amount, amount) && enteredSince(p) && paidInWindow(p)) ?? null;
  const live = { ...line, balance, state, agrees };
  const basis = basisOf(live);
  return {
    ...live,
    basis,
    alreadyRecorded,
    otherRecorded: inWindow.filter((p) => p !== alreadyRecorded),
    canRecord: state === "open" && Boolean(basis) && (balance ?? 0) > 0 && !alreadyRecorded,
  };
}

/** Is this e-mail a remittance naming our invoices? null when not (see the rules at the top). */
export function remittanceSuggestion(email: RemittanceEmail, invoices: readonly RemittanceInvoice[]): RemittanceSuggestion | null {
  const text = `${email.subject ?? ""}\n${newReplyText(email.bodyText)}`;
  if (email.kind && NOT_REMITTANCE_KINDS.has(email.kind)) return null;
  // Track A's "remittance" label stands in for the payment words; a "not paid", dispute or question still rules it out.
  if (!(PAYMENT_WORDS.test(text) || email.kind === "remittance") || NOT_PAID.some((r) => r.test(text))) return null;

  const byRef = new Map(invoices.map((i) => [refKey(i.ref), i]));
  const lines: RemittanceLine[] = [];
  const byKey = new Map<string, RemittanceLine>();
  const textLines = text.split("\n");
  for (const line of textLines) {
    const refs = [...line.matchAll(INVOICE_REF)];
    for (const [i, found] of lineAmounts(line, refs).entries()) {
      const m = refs[i];
      const key = refKey(m[0]);
      const known = byKey.get(key);
      if (known) {
        // Named again: a paid-labelled amount replaces what came before; a line with figures fills in one named without any (the subject).
        if (found.paid !== null) Object.assign(known, { amountInEmail: found.paid, snippet: snippetOf(line) });
        else if (known.amountInEmail === null && !known.mentions.length && found.mentions.length) known.snippet = snippetOf(line);
        known.mentions = distinctValues([...known.mentions, ...found.mentions]);
        continue;
      }
      const invoice = byRef.get(key) ?? null;
      const entry: RemittanceLine = {
        ref: invoice?.ref ?? m[0].toUpperCase().replace(/\s/g, ""),
        invoiceId: invoice?.id ?? null,
        state: invoice ? stateOf(invoice) : "unknown",
        balance: invoice ? invoice.balance : null,
        amountInEmail: found.paid,
        mentions: found.mentions,
        agrees: null,
        basis: null,
        senderKnown: invoice ? Boolean(senderMatches(email.fromAddress, invoice.customerEmails)) : false,
        snippet: snippetOf(line),
      };
      byKey.set(key, entry);
      lines.push(entry);
    }
  }
  if (!lines.length) return null;

  const notInvoiceLine = (l: string) => !HAS_INVOICE_REF.test(l);
  const paidTotalLine = textLines.find((l) => PAID_TOTAL_LINE.test(l) && notInvoiceLine(l));
  const paidTotal = paidTotalLine ? moneyIn(paidTotalLine).at(-1) ?? null : null;
  const anyTotalLine = textLines.find((l) => TOTAL_LINE.test(l) && notInvoiceLine(l));
  const total = paidTotal ?? (anyTotalLine ? moneyIn(anyTotalLine).at(-1) ?? null : null);
  // One invoice named: the "total paid" line is its amount; or the e-mail's one and only money figure, unless that is labelled as a
  // balance, gross, VAT or other non-paid figure. Otherwise its figures are only information.
  if (lines.length === 1 && lines[0].amountInEmail === null) {
    const all = figuresIn(text);
    const values = distinctValues(all.map((f) => f.value));
    const only = values.length === 1 && !all.some((f) => f.notPaid) ? values[0] : null;
    lines[0].amountInEmail = paidTotal ?? only;
    if (lines[0].amountInEmail === null && !lines[0].mentions.length) lines[0].mentions = values.slice(0, 4);
  }
  // "Agrees" only for an amount the e-mail says was paid; the amount basis (an address we don't hold) only then too (basisOf).
  for (const line of lines) line.agrees = line.balance !== null && line.amountInEmail !== null ? samePence(line.amountInEmail, line.balance) : null;

  for (const line of lines) line.basis = basisOf(line);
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
