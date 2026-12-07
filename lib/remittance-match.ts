/**
 * Track D (plan PR 15, addendum g): "Record payment on INV-0001?" from a customer's remittance or "paid" e-mail. Pure: no database.
 *
 * INPUT: one inbound e-mail, and our invoices (number, customer, status, balance due, the addresses we hold for the customer).
 * OUTPUT: a remittance suggestion listing each of OUR invoices the e-mail names, with the money figures the e-mail gives for it, or null.
 *
 * SUGGEST ONLY. Nothing here records money, and nothing here picks "the amount paid". Each line's button only opens today's Record
 * payment box, which starts at the invoice's balance due (as today); the e-mail's figures are shown beside it as information
 * ("Email mentions £100.00, £350.00"), and a person changes the amount if needed and clicks Save payment (record_invoice_payment).
 * No figure is ever claimed to match the balance. REMITTANCE_AUTO_RECORD stays false and is pinned by a test.
 *
 * A suggestion needs ALL of:
 *   - payment words in the subject or the sender's own new text ("remittance", "payment advice", "we have paid", "BACS", "transferred",
 *     "settled") or Track A's inbox label "remittance" (lib/integrations/microsoft/inbox-kinds, stored once p184 is applied), and no
 *     "not paid", "dispute", "on hold" or payment question; a bounce, auto-reply, system, supplier or complaint label is never one;
 *   - at least one of our invoice numbers (INV-0001, INV0001, INV 0001) in the subject or new text, for an issued, unpaid invoice.
 * Each line says whether the sender is that invoice's customer (their address, or their company's own domain, never gmail etc.:
 * po-capture's senderMatches). When the sender isn't (a payments bureau, a bank), the banner is UNSURE: "Possible remittance from
 * <sender> mentioning INV-0001 – check", with Open email and the same Record payment button. Several invoices in one remittance give
 * one line each. A named invoice that is already paid, a draft, or not ours shows as such, without a button. When the e-mail says
 * the money isn't paid yet ("Unpaid", "scheduled for 12/12", "will be paid on", "due by"), the banner is UNSURE too, from anyone, with
 * "check it has arrived".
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
  /** The money figures the e-mail gives for this invoice, as information only ("Email mentions £100.00, £350.00"). Never "the amount paid". */
  mentions: number[];
  /** The sender is this invoice's customer (address, or their own company domain). When not, the banner is UNSURE. */
  senderKnown: boolean;
  snippet: string;
};
export type RemittanceSuggestion = {
  emailId: string;
  receivedAt: string | null;
  /** Who sent it, as an address ("payments@bureau.example"), for the UNSURE banner. */
  sender: string | null;
  /** The e-mail says unpaid, scheduled, "will be paid" or "due on/by": the banner is UNSURE, "check it has arrived". */
  notYetPaid: boolean;
  lines: RemittanceLine[];
};

const INVOICE_REF = /\bINV-?\s?(\d{2,})\b/gi;
const PAYMENT_WORDS = /\b(?:remittance|remit(?:ted)?|payment\s+(?:advice|notification|confirmation|run)|(?:payment|funds)\s+(?:has\s+been\s+|have\s+been\s+|was\s+|were\s+)?(?:made|sent|processed|released|transferred|scheduled|issued)|(?:we|i)\s+(?:have\s+)?(?:paid|settled|transferred|sent\s+payment)|(?:has|have)\s+(?:now\s+)?been\s+(?:paid|settled|made|sent|processed|transferred)|payment\s+of\s+£|paid\s+(?:today|by\s+bacs|via|in\s+full)|bacs|faster\s+payment|bank\s+transfer|cheque\s+(?:enclosed|sent|posted))\b/i;
const NOT_PAID = [
  /\b(?:not|\w*n't|yet\s+to|unable\s+to|cannot)\s+(?:been\s+|be\s+)?(?:paid|pay|settle[d]?|remit)\b/i,
  // Not "queries" or "incorrect": remittance footers say "if you have any queries" / "if any details are incorrect".
  /\b(?:dispute[ds]?|disputing|on\s+hold|wrong\s+(?:amount|price|invoice)|credit\s+note\s+(?:required|needed)|please\s+(?:re-?issue|amend))\b/i,
  // A question about payment ("Has INV-0001 been paid?") at the start of its sentence; "We have paid…, can you confirm?" is not one.
  /(?:^|[.!?\n]\s*)(?:when|has|have|was|did|is|could|can)\b[^.?!\n]{0,60}\b(?:paid|payment)\b[^.?!\n]{0,60}\?/im,
];
/**
 * Not paid yet: "Unpaid £350.00", "scheduled for 12/12", "will be paid on", "due by". The banner is then UNSURE ("check it has
 * arrived"), whoever sent it: the money may not be in the bank.
 */
const NOT_YET_PAID = /\b(?:unpaid|scheduled|pending|will\s+pay|will\s+be\s+(?:paid|made|sent|transferred|processed|released|settled)|due\s+(?:on|by|today|tomorrow|next|this|in))\b/i;
/** A currency that isn't pounds: a figure beside one of these is not pounds paid ("EUR 100.00", "100.00 USD", "100 euros"). */
const OTHER_CURRENCY = "(?:EUR|USD|CAD|AUD|NZD|CHF|JPY|SEK|NOK|DKK|PLN|INR|CNY|euros?|dollars?)";
/**
 * Money: £1,200.00, 1200.00, £1200, 1,200.00 GBP. Not a date (03.11.2026) or a version (1.2.3), "£1,200.000" (a figure with more than
 * two decimals or a comma group that isn't three digits is unclear: none, never £1), and never a figure that isn't pounds paid, so
 * isn't listed as £:
 *   - straight after €, $, "(" or a minus ("€100.00", "$100.00", "(£100.00)", "-£100.00", Unicode "−£100.00"), also with a space
 *     between ("( £100.00", "− £100.00"), or after a spaced hyphen or dash that doesn't follow a number ("credit - £100.00"; a
 *     separator after a number, date or invoice number, "INV-0001 - £350.00", is fine);
 *   - beside another currency's code or name ("EUR 100.00", "100.00 USD", "100 euros");
 *   - with a trailing minus, the accounting way to write a negative ("£100.00-", "100.00−").
 * (A "£" figure is read only from its "£": the bare-decimal branch never starts just after one.)
 */
const MONEY = new RegExp(
  "(?<![\\d.,/€$£(\\u2212-]" // a digit, separator, other currency sign, "(" or a minus directly before
  + "|[€$£(\\u2212]\\s+" // the same, with a space between
  + "|(?:^|\\n|[^\\d)\\s])[ \\t]*[-\\u2013\\u2212][ \\t]+" // a spaced minus or dash that doesn't follow a number
  + `|\\b${OTHER_CURRENCY}\\s?)` // another currency's code or name before it
  + "(?:£\\s?(\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.(\\d{2}))?|(\\d{1,3}(?:,\\d{3})+|\\d+)\\.(\\d{2}))"
  + `(?!\\d|[./,]\\d|[-\\u2212](?![\\w£$€])|\\s?${OTHER_CURRENCY}\\b)`,
  "gi",
);

const refKey = (ref: string) => ref.toUpperCase().replace(/[\s-]/g, "");

/** Every money figure in the text, in order. */
function moneyIn(text: string): number[] {
  const out: number[] = [];
  for (const m of text.matchAll(MONEY)) {
    const whole = (m[1] ?? m[3] ?? "").replace(/,/g, "");
    const value = Number(`${whole}.${m[2] ?? m[4] ?? "00"}`);
    if (Number.isFinite(value) && value > 0) out.push(value);
  }
  return out;
}

const distinctValues = (values: number[]) => [...new Map(values.map((v) => [Math.round(v * 100), v])).values()];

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
 * The figures on one line for each invoice number on it: its own part of the line, after it up to the next number ("INV-0001
 * 03/11/2026 £1,200.00", "INV-0001 £100.00, INV-0002 £350.00"). A lone number with figures only before it ("payment of £1,200.00
 * for INV-0001") takes those. When several numbers share a line and figures come before the first of them, which belongs to which
 * can't be told: none.
 */
function lineMentions(line: string, refs: RegExpMatchArray[]): number[][] {
  if (!refs.length) return [];
  const before = moneyIn(line.slice(0, refs[0].index ?? 0));
  if (refs.length > 1 && before.length) return refs.map(() => []);
  return refs.map((m, i) => {
    const from = (m.index ?? 0) + m[0].length;
    const to = i + 1 < refs.length ? (refs[i + 1].index ?? line.length) : line.length;
    const own = moneyIn(line.slice(from, to));
    return distinctValues(own.length ? own : refs.length === 1 ? before : []);
  });
}

/** The address in "Acme Accounts <accounts@acme.co.uk>", or the text as given. */
function addressOf(from: string | null): string | null {
  const raw = (from ?? "").trim();
  if (!raw) return null;
  return raw.match(/<([^<>\s]+@[^<>\s]+)>/)?.[1] ?? raw;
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
   * A payment entered on the invoice SINCE the e-mail came (and paid in the window, so not a late entry of an old payment) for the
   * e-mail's one and only figure for this invoice: taken as recorded from this e-mail, so the button goes. Never when the e-mail gives
   * no figure, or several, for the invoice.
   */
  alreadyRecorded: RecordedPayment | null;
  /** Every other payment paid in the window before the e-mail or entered since: the button stays, with "check it isn't this payment". */
  otherRecorded: RecordedPayment[];
  /** The button may be offered: open, a balance left, and not already recorded. */
  canRecord: boolean;
};

/**
 * A line as it stands NOW: its balance and state from the invoice's live balance (after any payment since the page loaded), and
 * whether the payment it describes was already recorded from it, so the same remittance is not offered twice. Only a payment of the
 * e-mail's single figure, entered since the e-mail came, hides the button. One paid in the 14 UK days before it (the bank's payment
 * entered first, or an earlier instalment) only adds "check it isn't this payment": the person decides.
 */
export function liveRemittanceLine(line: RemittanceLine, s: Pick<RemittanceSuggestion, "receivedAt">, liveBalance: number | null | undefined, payments: readonly RecordedPayment[]): LiveRemittanceLine {
  const balance = liveBalance ?? line.balance;
  const state: RemittanceLine["state"] = line.state === "open" && balance !== null && balance <= 0 ? "paid" : line.state;
  const came = Date.parse(s.receivedAt ?? "");
  // paid_on is a UK date: the window starts 14 UK days before the e-mail. A payment with no paid_on is never "in the window".
  const windowStart = Number.isFinite(came) ? ukDate(came - RECORDED_WINDOW_DAYS * 86_400_000) : "";
  const paidInWindow = (p: RecordedPayment) => Boolean(p.paidOn) && p.paidOn >= windowStart;
  const enteredSince = (p: RecordedPayment) => Number.isFinite(came) && Date.parse(p.createdAt) >= came;
  const inWindow = payments.filter((p) => line.invoiceId && p.invoiceId === line.invoiceId && p.amount > 0
    && (!Number.isFinite(came) || enteredSince(p) || paidInWindow(p)));
  const only = line.mentions.length === 1 ? line.mentions[0] : null;
  const alreadyRecorded = only === null ? null : inWindow.find((p) => samePence(p.amount, only) && enteredSince(p) && paidInWindow(p)) ?? null;
  return {
    ...line,
    balance,
    state,
    alreadyRecorded,
    otherRecorded: inWindow.filter((p) => p !== alreadyRecorded),
    canRecord: state === "open" && Boolean(line.invoiceId) && (balance ?? 0) > 0 && !alreadyRecorded,
  };
}

/** Is this e-mail a remittance naming our open invoices? null when not (see the rules at the top). */
export function remittanceSuggestion(email: RemittanceEmail, invoices: readonly RemittanceInvoice[]): RemittanceSuggestion | null {
  const text = `${email.subject ?? ""}\n${newReplyText(email.bodyText)}`;
  if (email.kind && NOT_REMITTANCE_KINDS.has(email.kind)) return null;
  // Track A's "remittance" label stands in for the payment words; a "not paid", dispute or question still rules it out.
  if (!(PAYMENT_WORDS.test(text) || email.kind === "remittance") || NOT_PAID.some((r) => r.test(text))) return null;

  const byRef = new Map(invoices.map((i) => [refKey(i.ref), i]));
  const lines: RemittanceLine[] = [];
  const byKey = new Map<string, RemittanceLine>();
  for (const line of text.split("\n")) {
    const refs = [...line.matchAll(INVOICE_REF)];
    for (const [i, mentions] of lineMentions(line, refs).entries()) {
      const m = refs[i];
      const key = refKey(m[0]);
      const known = byKey.get(key);
      if (known) {
        // Named again (the subject, then the body): a line with figures fills in the snippet of one named without any.
        if (!known.mentions.length && mentions.length) known.snippet = snippetOf(line);
        known.mentions = distinctValues([...known.mentions, ...mentions]);
        continue;
      }
      const invoice = byRef.get(key) ?? null;
      const entry: RemittanceLine = {
        ref: invoice?.ref ?? m[0].toUpperCase().replace(/\s/g, ""),
        invoiceId: invoice?.id ?? null,
        state: invoice ? stateOf(invoice) : "unknown",
        balance: invoice ? invoice.balance : null,
        mentions,
        senderKnown: invoice ? Boolean(senderMatches(email.fromAddress, invoice.customerEmails)) : false,
        snippet: snippetOf(line),
      };
      byKey.set(key, entry);
      lines.push(entry);
    }
  }
  if (!lines.some((l) => l.state === "open")) return null;
  // One invoice named with no figure next to it (its number only in the subject): the e-mail's figures, as information.
  if (lines.length === 1 && !lines[0].mentions.length) lines[0].mentions = distinctValues(moneyIn(text)).slice(0, 4);
  return { emailId: email.id, receivedAt: email.receivedAt, sender: addressOf(email.fromAddress), notYetPaid: NOT_YET_PAID.test(text), lines };
}

/** The suggestions naming this invoice while it is open, newest e-mail first. */
export function remittancesFor(invoiceId: string, emails: readonly RemittanceEmail[], invoices: readonly RemittanceInvoice[]): RemittanceSuggestion[] {
  const time = (s: RemittanceSuggestion) => Date.parse(s.receivedAt ?? "") || 0;
  return emails
    .map((e) => remittanceSuggestion(e, invoices))
    .filter((s): s is RemittanceSuggestion => Boolean(s?.lines.some((l) => l.invoiceId === invoiceId && l.state === "open")))
    .sort((a, b) => time(b) - time(a));
}

/** "Record payment on INV-0001?" */
export function remittanceQuestion(ref: string): string {
  return `Record payment on ${ref}?`;
}

/** The UNSURE banner's words, for a sender we don't hold: "Possible remittance from payments@bureau.example mentioning INV-0001 – check". */
export function remittanceUnsureHeadline(s: Pick<RemittanceSuggestion, "sender" | "lines">): string {
  return `Possible remittance from ${s.sender ?? "an unknown sender"} mentioning ${s.lines.map((l) => l.ref).join(", ")} – check`;
}
