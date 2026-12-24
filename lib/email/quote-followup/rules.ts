// Quote follow-up (SQL proposal p201): the one rule for "does this quote still need a follow-up e-mail?". Pure. Used by the scheduled
// drafting pass (run.ts) and again by Approve and send (lib/email/approve-draft.ts), so a draft made last week is re-checked against
// today's quote before anything is sent. The database function that makes the draft applies the same rule again.
import { localDate } from "@/lib/email/schedules/due";
import { effectiveQuoteStatus, storedQuoteStatus } from "@/lib/quote-status";

export type FollowupQuote = { status: unknown; valid_until?: string | null; sent_at?: string | null; total_value?: unknown };
export type FollowupFacts = {
  /** YYYY-MM-DD in the company's time zone. */
  today: string;
  /** The schedule's time zone: the sent date is taken in it, as the database does. Default Europe/London. */
  zone?: string;
  /** The schedule's "follow up after" days. */
  afterDays: number;
  /** The latest e-mail that sent this quote is marked not delivered (or a bounce is linked to it). */
  undelivered: boolean;
  /** An e-mail from the customer is linked to this quote and arrived after the quote was sent. */
  repliedAfterSent: boolean;
  /** A follow-up was already drafted for this quote (each quote is followed up once). */
  alreadyDrafted: boolean;
  /** It may have shared one e-mail with another quote, so a bounce or an answer may be recorded on that one only (sent-together.ts). */
  sentTogether?: boolean;
};
export type FollowupVerdict = "ok" | "not_sent" | "decided" | "expired" | "no_sent_date" | "not_due" | "undelivered" | "replied" | "already_drafted" | "sent_together";

/** Automatic e-mails (out-of-office, system mail) and bounces are not a customer reply; anything else, including an unclassified e-mail, is (when in doubt, do not chase). */
export const isAutomaticKind = (kind: string | null | undefined) => kind === "auto_reply" || kind === "system" || kind === "bounce";

const DAY_MS = 86_400_000;
const dayNumber = (iso: string) => Math.round(Date.parse(`${iso}T00:00:00Z`) / DAY_MS);

export function quoteFollowupVerdict(quote: FollowupQuote, facts: FollowupFacts): FollowupVerdict {
  const stored = storedQuoteStatus(quote.status);
  if (stored === "accepted" || stored === "rejected" || stored === "superseded") return "decided";
  if (stored !== "sent") return "not_sent";
  if (effectiveQuoteStatus(stored, quote.valid_until, facts.today) === "expired") return "expired";
  const at = quote.sent_at ? new Date(quote.sent_at) : null;
  if (!at || Number.isNaN(at.getTime())) return "no_sent_date";
  const sent = localDate(at, facts.zone ?? "Europe/London");
  if (facts.alreadyDrafted) return "already_drafted";
  if (facts.undelivered) return "undelivered";
  if (facts.repliedAfterSent) return "replied";
  if (facts.sentTogether) return "sent_together";
  if (dayNumber(facts.today) - dayNumber(sent) < facts.afterDays) return "not_due";
  return "ok";
}

/** Plain words for a refused approval. */
export const FOLLOWUP_REFUSAL: Record<Exclude<FollowupVerdict, "ok">, string> = {
  not_sent: "This quote has not been sent, so it isn't followed up. Do not send this follow-up.",
  decided: "This quote has been accepted, rejected or replaced, so it isn't followed up. Do not send this follow-up.",
  expired: "This quote has expired, so it isn't followed up. Do not send this follow-up.",
  no_sent_date: "This quote has no sent date, so it isn't followed up. Do not send this follow-up.",
  not_due: "This quote is not yet due a follow-up. Do not send this follow-up.",
  undelivered: "The e-mail that sent this quote was not delivered, so it isn't followed up. Fix the address and resend the quote instead.",
  replied: "The customer has replied to this quote, so it isn't followed up. Do not send this follow-up.",
  sent_together: "This quote may have been sent in one e-mail with other quotes, so Tolra can't tell whether that e-mail came back or was answered. Do not send this follow-up: check Sent Items and contact the customer yourself.",
  already_drafted: "This quote has already been followed up.",
};
