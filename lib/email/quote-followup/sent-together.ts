/**
 * BOUNDARY (module 6, e-mail): which quotes may have gone in an e-mail recorded on ANOTHER quote (several quotes in one e-mail). Pure.
 * Inputs: the quotes asked about, and the company's sent quote e-mails (email_history). Output: the ids of those quotes.
 * Why it is worked out: such an e-mail has one history row, on its first quote. The server's audit row for each other quote does name that history row,
 * but the audit log can't be used here: the scheduled run (service role) has no access to it, an office user's read comes back empty without an error,
 * and writing it is best effort. So a bounce or an answer can't be followed to the other quotes, and their follow-up is HELD BACK instead.
 * Must not change: when in doubt a quote is in the answer (held back); a quote whose own latest e-mail explains when it was sent is not. It reads,
 * sends and saves nothing.
 */
import { nameKey } from "@/lib/list-lookup";

export type AskedQuote = { id: string; quote_ref: string | null; customer: string | null; sent_at: string | null };
/** `customer`: of the quote the e-mail is recorded on; null when that quote can't be found. */
export type QuoteMail = { quoteId: string; customer: string | null; subject: string; body: string; at: string | null };

/** A quote is recorded as sent just after its e-mail went, so the two times are never this far apart. */
export const SAME_SEND_MS = 24 * 3600_000;

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function sentTogether(quotes: readonly AskedQuote[], mails: readonly QuoteMail[]): Set<string> {
  const found = new Set<string>();
  const dated = mails.map((mail) => ({ ...mail, time: Date.parse(mail.at ?? "") })).filter((mail) => Number.isFinite(mail.time));
  for (const quote of quotes) {
    const sent = Date.parse(quote.sent_at ?? "");
    if (!Number.isFinite(sent)) continue; // no sent date: never followed up
    const own = Math.max(-Infinity, ...dated.filter((mail) => mail.quoteId === quote.id).map((mail) => mail.time));
    const explained = Math.abs(sent - own) <= SAME_SEND_MS;
    const ref = quote.quote_ref?.trim();
    const names = ref ? new RegExp(`(?<![a-z0-9])${escaped(ref)}(?![a-z0-9])`, "i") : null;
    const maybe = dated.some((mail) => {
      if (mail.quoteId === quote.id || mail.time <= own || mail.time < sent - SAME_SEND_MS) return false;
      // The first wording of an e-mail with several quotes names each of them.
      if (names?.test(`${mail.subject}\n${mail.body}`)) return true;
      // The person may have changed the wording: the same customer was e-mailed another quote around the time this one was sent.
      return !explained && Math.abs(mail.time - sent) <= SAME_SEND_MS && (mail.customer === null || nameKey(mail.customer) === nameKey(quote.customer));
    });
    if (maybe) found.add(quote.id);
  }
  return found;
}
