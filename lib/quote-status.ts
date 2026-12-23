/**
 * Quote lifecycle (audit D1). Stored statuses move forward only (migration 020): draft -> sent -> accepted |
 * rejected. "Expired" is derived: a draft or sent quote whose valid-until date has passed shows as expired (go-live polish item
 * 19b: a quote past its date and not decided is Expired, whether or not it went out). An accepted or rejected quote never expires,
 * and nothing is written when a quote expires: the stored status stays draft or sent (a draft past its date can still be edited and
 * given a new date, but not sent until it has one).
 */
import { baseQuoteRef } from "@/lib/quote-versions";

export type QuoteStatus = "draft" | "sent" | "accepted" | "rejected" | "expired" | "superseded";

/** "superseded": a sent quote revised as a newer version (migration 068). Final and read only; it counts in no figure but its own. */
const STATUSES: QuoteStatus[] = ["draft", "sent", "accepted", "rejected", "expired", "superseded"];

export function storedQuoteStatus(value: unknown): QuoteStatus {
  const status = String(value ?? "draft").toLowerCase() as QuoteStatus;
  return STATUSES.includes(status) ? status : "draft";
}

/** What to show: expired once valid-until is before today (valid on its last day) for a quote still undecided. */
export function effectiveQuoteStatus(stored: QuoteStatus, validUntil: string | null | undefined, today: string): QuoteStatus {
  if ((stored === "sent" || stored === "draft") && validUntil && validUntil.slice(0, 10) < today.slice(0, 10)) return "expired";
  return stored;
}

/** The customer's decision can be recorded while the stored status is draft or sent. */
export const canRecordDecision = (stored: QuoteStatus) => stored === "draft" || stored === "sent";

// ----- the figures --------------------------------------------------------------------------------------------------------------
/**
 * declined_value: what the lines the customer's PO didn't cover came to on the quote (068, lib/quote-versions declinedValueByQuote).
 * An accepted quote counts only what was ordered: its total less that.
 */
export type QuoteFigureRow = { status: unknown; valid_until?: unknown; total_value?: unknown; declined_value?: unknown };
export type Bucket = { count: number; value: number };
export type QuoteFigures = {
  byStatus: Record<QuoteStatus, Bucket>;
  /** Open: sent to the customer, still valid, no decision yet (the Quotes's "Open Quotes"; the dashboard's "Open Quotes",
   *  its pipeline value and the pipeline's "Quotes sent"). */
  open: Bucket;
  /** Drafts: not sent yet and still within their date. */
  drafts: Bucket;
  /** Expired quotes that had been sent (an expired draft never reached the customer). */
  expiredSent: Bucket;
  /**
   * Win rate = accepted / (accepted + rejected + expired-sent), in whole percent; null when that is 0. Only quotes the customer
   * received count: an expired draft was never sent, so it is in neither the numerator nor the denominator.
   */
  winRate: number | null;
};

const pence = (value: unknown) => Math.round((Number(value) || 0) * 100);

/** One definition of every quote figure, for the Quotes and the dashboard (go-live polish item 18). */
export function quoteFigures(rows: QuoteFigureRow[], today: string): QuoteFigures {
  const totals = Object.fromEntries(STATUSES.map((status) => [status, { count: 0, pence: 0 }])) as Record<QuoteStatus, { count: number; pence: number }>;
  const expiredSent = { count: 0, pence: 0 };
  for (const row of rows) {
    const stored = storedQuoteStatus(row.status);
    const status = effectiveQuoteStatus(stored, typeof row.valid_until === "string" ? row.valid_until : null, today);
    totals[status].count += 1;
    // Accepted for part of its lines (068): only the ordered lines are won.
    totals[status].pence += stored === "accepted" ? Math.max(0, pence(row.total_value) - pence(row.declined_value)) : pence(row.total_value);
    if (status === "expired" && stored === "sent") {
      expiredSent.count += 1;
      expiredSent.pence += pence(row.total_value);
    }
  }
  const byStatus = Object.fromEntries(STATUSES.map((status) => [status, { count: totals[status].count, value: totals[status].pence / 100 }])) as Record<QuoteStatus, Bucket>;
  const decided = byStatus.accepted.count + byStatus.rejected.count + expiredSent.count;
  return {
    byStatus, open: byStatus.sent, drafts: byStatus.draft, expiredSent: { count: expiredSent.count, value: expiredSent.pence / 100 },
    winRate: decided ? Math.round((byStatus.accepted.count / decided) * 100) : null,
  };
}

/**
 * The Quotes page's tiles: `open` leaves out quotes archived by hand, as the dashboard's Open quotes tile does (lib/dashboard-tile-figures).
 * Drafts, accepted and the win rate still count every quote given: archiving a quote never changes how it was decided.
 */
export function quoteTileFigures<Q extends QuoteFigureRow>(rows: Q[], today: string, isArchived: (row: Q) => boolean): QuoteFigures {
  return { ...quoteFigures(rows, today), open: quoteFigures(rows.filter((row) => !isArchived(row)), today).open };
}

/** Quotes recorded as sent on or after `since` (YYYY-MM-DD, the first of the month): the dashboard's "Quotes Sent this month". */
export function sentSince(rows: Array<{ sent_at?: unknown; quote_ref?: unknown; version?: unknown }>, since: string): number {
  // Each quote once, however many of its versions (068: "QUO-0123", "QUO-0123 v2") were sent in the period.
  const quotes = new Set<string>();
  rows.forEach((row, index) => {
    if (typeof row.sent_at !== "string" || row.sent_at.slice(0, 10) < since) return;
    quotes.add(typeof row.quote_ref === "string" && row.quote_ref ? `ref:${baseQuoteRef(row.quote_ref, Number(row.version ?? 1) || 1)}` : `row:${index}`);
  });
  return quotes.size;
}

/** Newest first by date (created), then by reference so the order is the same on every load. */
export function newestFirst<T extends { date?: string; ref: string }>(rows: T[]): T[] {
  return [...rows].sort((a, b) => (b.date ?? "").localeCompare(a.date ?? "") || b.ref.localeCompare(a.ref));
}

// ----- default validity ---------------------------------------------------------------------------------------------------------
/** Used when the company's quote terms don't say how long a quote is valid. */
export const DEFAULT_QUOTE_VALIDITY_DAYS = 30;

/** The days some quote terms give ("Valid for 14 days"), or null when they don't say. */
export function termsValidityDays(terms: string | null | undefined): number | null {
  const match = /valid\s+(?:for\s+)?(\d{1,3})\s+days?/i.exec(terms ?? "");
  const days = match ? Number(match[1]) : NaN;
  return Number.isInteger(days) && days >= 1 && days <= 365 ? days : null;
}

/** Days a quote is valid for, read from the company's default quote terms ("Valid for 30 days"), else 30. */
export function quoteValidityDays(defaultQuoteTerms: string | null | undefined): number {
  return termsValidityDays(defaultQuoteTerms) ?? DEFAULT_QUOTE_VALIDITY_DAYS;
}

/** The valid-until date for a quote issued on `issued` (YYYY-MM-DD) with no date of its own: issue date + the validity days. */
export function defaultValidUntil(issued: string, days: number): string {
  const [y, m, d] = issued.slice(0, 10).split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d + days));
  return date.toISOString().slice(0, 10);
}

/**
 * The valid-until date to show and print for a quote (Rhys, PR 16): its own date when it has one; a draft with none shows today + the
 * company's validity days ("Valid for 30 days" in its default quote terms, else 30), marked provisional. Nothing is saved here: the
 * date is fixed on the quote only when it is sent (the "draft -> sent" update writes it), so a draft opened next week shows next
 * week's date. A sent or decided quote with no date has none (it is never invented after the event).
 */
export function shownValidUntil(rawStatus: string, validUntil: string | null | undefined, today: string, defaultQuoteTerms: string | null | undefined, quoteTerms?: string | null): { date: string; provisional: boolean } {
  if (validUntil) return { date: validUntil.slice(0, 10), provisional: false };
  if (rawStatus !== "draft") return { date: "", provisional: false };
  // The quote's own terms first (they are what the customer reads next to the date), then the company's default, then 30.
  return { date: defaultValidUntil(today, termsValidityDays(quoteTerms) ?? quoteValidityDays(defaultQuoteTerms)), provisional: true };
}

type DatedQuote = { rawStatus: string; validUntil: string | null | undefined; terms?: string | null };

/** The date a draft with none gets when it is sent (today + its validity), or null when it needs none (it has a date, or is not a draft). */
export function sendValidUntil(quote: DatedQuote, companyTerms: string | null | undefined, today: string): string | null {
  return quote.rawStatus === "draft" && !quote.validUntil ? shownValidUntil("draft", null, today, companyTerms, quote.terms).date : null;
}

/**
 * For the "Send?" question: the date a draft with none will get, worked out from the company's details as they are loaded now (never a
 * page's copy that hasn't loaded yet, which would quietly mean 30 days). `undefined`: the details couldn't be loaded, the person is told
 * and the question is not asked.
 */
export async function dateForSendAsk(quote: DatedQuote, today: string, load: () => Promise<{ defaultQuoteTerms: string | null | undefined }>, tell: (message: string) => void): Promise<string | null | undefined> {
  try {
    return sendValidUntil(quote, (await load()).defaultQuoteTerms, today);
  } catch {
    tell("Couldn't load your company details, so the quote's valid-until date can't be worked out. Try again.");
    return undefined;
  }
}

/**
 * At Send: the quote with the date the person was shown (`asked`, from the question) fixed on it, or an error when that date is no
 * longer what Send would give (the day changed while the box was open, or the quote's terms or the company's changed). Nothing is sent then.
 */
export function withSendDate<T extends DatedQuote>(quote: T, asked: string | null, companyTerms: string | null | undefined, today: string): T | { error: string } {
  if (!asked) return quote;
  const now = sendValidUntil(quote, companyTerms, today);
  if (!now) return quote;
  if (now !== asked) return { error: "The valid-until date has changed since you were asked (the day changed, or the terms did). Nothing was sent. Press Send again." };
  return { ...quote, validUntil: asked, fixValidUntil: asked };
}

/** Why a quote cannot be sent, or null when it can: a £0.00 quote has nothing to charge for, so prices must be added first. */
export function quoteSendBlock(ref: string, totalValue: unknown): string | null {
  return pence(totalValue) <= 0 ? `${ref} is £0.00, so it can't be sent. Add prices to its lines first.` : null;
}

/**
 * Why a quote cannot be sent because of its decision, or null when it can: an accepted quote may be sent again, a rejected one may not
 * (the customer has said no; the database keeps it final, migration 020, and there is no reopen). Superseded has its own message on the page.
 */
export function quoteRejectedSendBlock(ref: string, stored: QuoteStatus): string | null {
  return stored === "rejected" ? `${ref} was rejected by the customer, so it can't be sent again. Make a new quote instead.` : null;
}

/** Whether the Send / Resend buttons are offered: not for a superseded quote (the newer version is sent) or a rejected one. */
export const canOfferSend = (stored: QuoteStatus) => stored !== "superseded" && stored !== "rejected";

/**
 * Why a quote cannot be marked accepted, or null when it can: a £0.00 quote, one with no lines, or (in the Confirm Accepted dialog)
 * ticked lines that come to £0.00 would make a sales order and job worth nothing. `lineCount` and `tickedSubtotal` are optional.
 */
export function quoteAcceptBlock(totalValue: unknown, lineCount?: number, tickedSubtotal?: number): string | null {
  if (pence(totalValue) <= 0) return "A quote for £0.00 can't be accepted. Add a price or decline it.";
  if (lineCount !== undefined && lineCount <= 0) return "A quote with no lines can't be accepted. Add a line or decline it.";
  if (tickedSubtotal !== undefined && pence(tickedSubtotal) <= 0) return "The ticked lines come to £0.00, so they can't be accepted. Tick a priced line or decline the quote.";
  return null;
}

/** How many quotes are in each (shown) status: the legend and the bar above the list, counted over the quotes in the current Show scope. */
export function statusCounts(rows: Array<{ status: QuoteStatus }>): Record<QuoteStatus, number> {
  const counts: Record<QuoteStatus, number> = { draft: 0, sent: 0, accepted: 0, rejected: 0, expired: 0, superseded: 0 };
  for (const row of rows) counts[row.status] += 1;
  return counts;
}

/** What to tell the person after an attachment upload: count what really went up, and name what was skipped for size. */
export function uploadSummary(uploaded: number, skippedTooBig: string[]): string {
  if (uploaded === 0) {
    return skippedTooBig.length ? `Nothing was uploaded: ${skippedTooBig.length === 1 ? `${skippedTooBig[0]} is` : `${skippedTooBig.length} files are`} larger than 20 MB.` : "Nothing was uploaded.";
  }
  return uploaded === 1 ? "1 attachment uploaded" : `${uploaded} attachments uploaded`;
}
