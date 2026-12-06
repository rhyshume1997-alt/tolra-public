/**
 * BOUNDARY (Module 3 — Quotes): the quote follow-up queue. Pure (no React, no I/O, ZERO database queries, no writes).
 * Inputs: the quote rows the Quote Generator has already loaded (QuoteListRow shape: rawStatus, status, sentAt, date, validUntil,
 * value) and `today` as a UK calendar date (YYYY-MM-DD).
 * Outputs: `staleSent` — sent quotes still undecided and still valid (effective status "sent" from lib/quote-status, so not expired,
 * accepted, rejected or superseded, never a draft) that went out 7 or more calendar days ago (sentAt, else created date); and
 * `expiringSoon` — the same kind of quote whose valid-until date is today up to today + 7 days inclusive. Counts and values are in
 * integer pence (lib/money); a quote in both lists counts once in the combined value.
 * Must not change: the status rule comes from lib/quote-status (effectiveQuoteStatus, already applied to `status`); a quote with no
 * sent/created date, or no valid-until date, is left out of that list rather than guessed.
 */
import { calendarDate } from "@/lib/dates";
import { toPence } from "@/lib/money";
import type { QuoteStatus } from "@/lib/quote-status";

export const FOLLOW_UP_DAYS = 7;

export type FollowUpQuote = {
  id?: string;
  ref: string;
  customer: string;
  value: number;
  status: QuoteStatus;
  rawStatus: QuoteStatus;
  validUntil: string;
  sentAt?: string;
  date?: string;
};

export type FollowUpItem<Q extends FollowUpQuote = FollowUpQuote> = { quote: Q; days: number };
export type FollowUp<Q extends FollowUpQuote = FollowUpQuote> = {
  /** Sent 7+ days ago with no reply; `days` = days since it was sent, oldest first. */
  staleSent: FollowUpItem<Q>[];
  /** Valid until today..today+7; `days` = days left (0 = last day today), soonest first. */
  expiringSoon: FollowUpItem<Q>[];
  staleValuePence: number;
  expiringValuePence: number;
  /** Both lists together, each quote once. */
  totalCount: number;
  totalValuePence: number;
};

const DAY_MS = 86_400_000;
const dayNumber = (iso: string): number | null => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const t = Date.parse(`${iso}T00:00:00Z`);
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === iso ? Math.round(t / DAY_MS) : null;
};
const valuePence = (value: number) => (Number.isFinite(Number(value)) ? toPence(Number(value)) : 0);
const keyOf = (quote: FollowUpQuote, index: number) => quote.id ?? `${quote.ref}#${index}`;

/** Still waiting on the customer: stored and shown as sent (not expired, accepted, rejected, superseded or a draft). */
export const awaitingReply = (quote: FollowUpQuote) => quote.rawStatus === "sent" && quote.status === "sent";

export function quoteFollowUp<Q extends FollowUpQuote>(quotes: readonly Q[], today: string): FollowUp<Q> {
  const out: FollowUp<Q> = { staleSent: [], expiringSoon: [], staleValuePence: 0, expiringValuePence: 0, totalCount: 0, totalValuePence: 0 };
  const now = dayNumber(today.slice(0, 10));
  if (now === null) return out;
  const counted = new Set<string>();
  quotes.forEach((quote, index) => {
    if (!awaitingReply(quote)) return;
    let listed = false;
    const sent = dayNumber(calendarDate(quote.sentAt) || calendarDate(quote.date));
    if (sent !== null && now - sent >= FOLLOW_UP_DAYS) {
      out.staleSent.push({ quote, days: now - sent });
      out.staleValuePence += valuePence(quote.value);
      listed = true;
    }
    const until = dayNumber(String(quote.validUntil ?? "").slice(0, 10));
    if (until !== null && until >= now && until - now <= FOLLOW_UP_DAYS) {
      out.expiringSoon.push({ quote, days: until - now });
      out.expiringValuePence += valuePence(quote.value);
      listed = true;
    }
    const key = keyOf(quote, index);
    if (listed && !counted.has(key)) {
      counted.add(key);
      out.totalCount += 1;
      out.totalValuePence += valuePence(quote.value);
    }
  });
  out.staleSent.sort((a, b) => b.days - a.days || a.quote.ref.localeCompare(b.quote.ref));
  out.expiringSoon.sort((a, b) => a.days - b.days || a.quote.ref.localeCompare(b.quote.ref));
  return out;
}
