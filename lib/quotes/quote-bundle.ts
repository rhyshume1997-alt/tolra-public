/**
 * BOUNDARY (module 3, Quotes): what can be done with the ticked quotes together: sent to their customers, or marked as sent because they went another
 * way. Pure rules.
 * Inputs: the ticked quotes as the list holds them and today's date. Outputs: why a quote is left out, the quotes that can go in one e-mail or can be
 * marked as sent (or why none can), and the first wording of an e-mail with several quotes, which the person can change before Send.
 * Must not change: a quote goes out here only if the page's own Send would send it without a further question: not a replaced, rejected or 0.00 one,
 * not a draft past its date, and not one that has expired (its own Send asks about that first); only a draft can be marked as sent; one e-mail is for
 * one customer only; quotes are never added up for the customer (they may be a choice between them); nothing here sends or records anything.
 */
import { fmtDate } from "@/lib/dates";
import { MAX_INVOICES_PER_EMAIL } from "@/lib/email/attachment-check";
import { listWords } from "@/lib/invoices/invoice-bundle";
import { nameKey } from "@/lib/list-lookup";
import { formatQuoteCurrency, type QuoteRow } from "@/lib/quotes/quote-model";
import { effectiveQuoteStatus, quoteRejectedSendBlock, quoteSendBlock, sendValidUntil } from "@/lib/quote-status";

/** The most quotes marked as sent in one go: each one is saved again and checked on its own. */
export const MAX_QUOTES_TO_MARK = 50;

type Pickable = Pick<QuoteRow, "ref" | "customer" | "value" | "rawStatus" | "validUntil" | "date">;
export type LeftOutQuote = { ref: string; reason: string };
export type QuotePick<T> = { ok: true; quotes: T[]; leftOut: LeftOutQuote[] } | { ok: false; reason: string };

const NONE_TICKED = "Tick at least one quote first";

/** Why this quote can't be e-mailed together with others, or null: the checks of the page's own Send, in its order. */
export function quoteLeftOut(quote: Pickable, today: string): string | null {
  if (quote.rawStatus === "superseded") return "It has been replaced by a newer version: send the latest version.";
  const blocked = quoteRejectedSendBlock(quote.ref, quote.rawStatus) ?? quoteSendBlock(quote.ref, quote.value);
  if (blocked) return blocked;
  if (effectiveQuoteStatus(quote.rawStatus, quote.validUntil, today) !== "expired") return null;
  return quote.rawStatus === "draft"
    ? `It is only valid until ${fmtDate(quote.validUntil)}, which has passed. Edit the quote and set a new date first.`
    : `It expired on ${fmtDate(quote.validUntil)}. Send it on its own: Tolra then asks you about its date first.`;
}

/** Why this quote can't be marked as sent, or null. The move to Sent is for drafts: any other quote has already gone, or can't go. */
export function quoteNotMarked(quote: Pickable, today: string): string | null {
  if (quote.rawStatus === "sent") return "It is already marked as sent.";
  if (quote.rawStatus === "accepted") return "The customer has already accepted it.";
  return quoteLeftOut(quote, today);
}

/** "Left out. QUO-1: It has been replaced...", or null. A reason that already starts with the quote's number doesn't say it twice. */
export function leftOutText(leftOut: readonly LeftOutQuote[]): string | null {
  return leftOut.length ? `Left out. ${leftOut.map(({ ref, reason }) => (reason.startsWith(`${ref} `) ? reason : `${ref}: ${reason}`)).join(" ")}` : null;
}

const oldestFirst = <T extends Pickable>(quotes: readonly T[]) => [...quotes].sort((a, b) => (a.date ?? "").localeCompare(b.date ?? "") || a.ref.localeCompare(b.ref, "en-GB", { numeric: true }));

function sortOut<T extends Pickable>(ticked: readonly T[], today: string, why: typeof quoteLeftOut) {
  const leftOut = ticked.flatMap((quote) => { const reason = why(quote, today); return reason ? [{ ref: quote.ref, reason }] : []; });
  return { quotes: oldestFirst(ticked.filter((quote) => !why(quote, today))), leftOut };
}

/** How many customers the ticked quotes would go to. One that can't be e-mailed goes to nobody, so it doesn't count. */
export function customersToEmail(ticked: readonly Pickable[], today: string): number {
  return new Set(ticked.filter((quote) => !quoteLeftOut(quote, today)).map((quote) => nameKey(quote.customer))).size;
}

/** The ticked quotes that can go in one e-mail, oldest first. Two customers are refused: they go through the review of every e-mail. */
export function pickForEmail<T extends Pickable>(ticked: readonly T[], today: string): QuotePick<T> {
  if (!ticked.length) return { ok: false, reason: NONE_TICKED };
  const { quotes, leftOut } = sortOut(ticked, today, quoteLeftOut);
  if (!quotes.length) return { ok: false, reason: `None of the ticked quotes can be emailed. ${leftOutText(leftOut)}` };
  const customers = customersToEmail(quotes, today);
  if (customers > 1) return { ok: false, reason: `Those quotes are for ${customers} different customers, and one email goes to one customer. Pick a customer in the Customer box, then tick their quotes.` };
  const over = quotes.length - MAX_INVOICES_PER_EMAIL;
  if (over > 0) return { ok: false, reason: `One email can hold ${MAX_INVOICES_PER_EMAIL} quotes and you ticked ${quotes.length}. Untick ${over}, then send ${over === 1 ? "it" : "them"} in a second email.` };
  return { ok: true, quotes, leftOut };
}

/** The ticked quotes that can be marked as sent, for any number of customers. */
export function pickToMark<T extends Pickable>(ticked: readonly T[], today: string): QuotePick<T> {
  if (!ticked.length) return { ok: false, reason: NONE_TICKED };
  const { quotes, leftOut } = sortOut(ticked, today, quoteNotMarked);
  if (!quotes.length) return { ok: false, reason: `None of the ticked quotes can be marked as sent. ${leftOutText(leftOut)}` };
  if (quotes.length > MAX_QUOTES_TO_MARK) return { ok: false, reason: `You can mark ${MAX_QUOTES_TO_MARK} quotes as sent in one go and this would be ${quotes.length}. Untick ${quotes.length - MAX_QUOTES_TO_MARK}, then do those in a second go.` };
  return { ok: true, quotes, leftOut };
}

/** The drafts with no date of their own and the date each gets as it is sent ("QUO-1 until 22/01/2027"), or null when every quote has one. */
export function datesToFix(quotes: ReadonlyArray<Pick<QuoteRow, "ref" | "rawStatus" | "validUntil" | "terms">>, companyTerms: string | null | undefined, today: string): string | null {
  const dated = quotes.flatMap((quote) => { const date = sendValidUntil(quote, companyTerms, today); return date ? [`${quote.ref} until ${fmtDate(date)}`] : []; });
  return dated.length ? listWords(dated) : null;
}

type Priced = Pick<QuoteRow, "ref" | "customer" | "value" | "validUntil">;

/** The first wording of an e-mail with several quotes, in the style of the "Quote" template: each with its price and its last day. */
export function quotesEmailText(quotes: readonly Priced[], companyName: string): { subject: string; body: string } {
  const named = `Quotes ${listWords(quotes.map((quote) => quote.ref))} from ${companyName}`;
  return {
    subject: named.length <= 120 ? named : `${quotes.length} quotes from ${companyName}`.slice(0, 200),
    body: [
      `Hi ${quotes[0]?.customer.trim() ?? ""}`,
      `Please find attached ${quotes.length} quotes`,
      quotes.map((quote) => `${quote.ref}: ${formatQuoteCurrency(quote.value)}${quote.validUntil ? `, valid until ${fmtDate(quote.validUntil)}` : ""}`).join("\n"),
      "If you'd like to proceed with any of them, reply with the quote number and we'll arrange the next steps",
      "Any questions or changes needed, please let us know",
      `Thanks,\n${companyName}`,
    ].join("\n\n"),
  };
}
