/**
 * BOUNDARY (module 6, e-mail): which quotes may have shared one e-mail with another quote: recorded on that other quote, or on this one. Pure.
 * Inputs: the quotes asked about, the company's sent quote e-mails (email_history) and all its quotes. Output: the ids of those quotes.
 * Why it is worked out: such an e-mail has one history row, on its first quote. The server's audit row for each other quote does name that history row,
 * but the audit log can't be used here: the scheduled run (service role) has no access to it, an office user's read comes back empty without an error,
 * and writing it is best effort. So a bounce or an answer can't be followed to the other quotes, and their follow-up is HELD BACK instead.
 * The first quote is held back too: a bounce or an answer may be linked to another quote of that e-mail, and nothing on the first would say so.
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

/** Does this text name the quote? "QUO-0123 v2" is another version, so it doesn't name QUO-0123. */
function named(ref: string | null, text: string): boolean {
  const own = ref?.trim();
  return Boolean(own) && text.toLowerCase().includes(own!.toLowerCase()) && new RegExp(`(?<![a-z0-9])${escaped(own!)}(?![a-z0-9]|\\s+v\\d)`, "i").test(text);
}

export function sentTogether(quotes: readonly AskedQuote[], mails: readonly QuoteMail[], all: readonly AskedQuote[]): Set<string> {
  const found = new Set<string>();
  const byCustomer = new Map<string, AskedQuote[]>();
  for (const quote of all) {
    const same = byCustomer.get(nameKey(quote.customer));
    if (same) same.push(quote); else byCustomer.set(nameKey(quote.customer), [quote]);
  }
  const dated = mails.map((mail) => ({ ...mail, time: Date.parse(mail.at ?? "") })).filter((mail) => Number.isFinite(mail.time));
  const ownMails = new Map<string, typeof dated>();
  for (const mail of dated) {
    const same = ownMails.get(mail.quoteId);
    if (same) same.push(mail); else ownMails.set(mail.quoteId, [mail]);
  }
  const near = (a: number, b: number) => Math.abs(a - b) <= SAME_SEND_MS;
  for (const quote of quotes) {
    const sent = Date.parse(quote.sent_at ?? "");
    if (!Number.isFinite(sent)) continue; // no sent date: never followed up
    const mine = ownMails.get(quote.id) ?? [];
    const own = mine.reduce((last, mail) => Math.max(last, mail.time), -Infinity);
    const explained = near(sent, own);
    const maybe = dated.some((mail) => {
      if (mail.quoteId === quote.id || mail.time <= own || mail.time < sent - SAME_SEND_MS) return false;
      // The first wording of an e-mail with several quotes names each of them.
      if (named(quote.quote_ref, `${mail.subject}\n${mail.body}`)) return true;
      // The person may have changed the wording: the same customer was e-mailed another quote around the time this one was sent.
      return !explained && near(mail.time, sent) && (mail.customer === null || nameKey(mail.customer) === nameKey(quote.customer));
    });
    // The other way round: its own e-mail may have held another quote of the same customer. It names that one; or its wording was changed so that it
    // names no quote at all, and another was sent around then with no e-mail of its own.
    const others = (byCustomer.get(nameKey(quote.customer)) ?? []).filter((other) => other.id !== quote.id);
    const first = () => mine.some((mail) => mail.time >= sent - SAME_SEND_MS && others.some((other) => {
      if (named(other.quote_ref, `${mail.subject}\n${mail.body}`)) return true;
      if (named(quote.quote_ref, `${mail.subject}\n${mail.body}`)) return false;
      const otherSent = Date.parse(other.sent_at ?? "");
      // Any e-mail of its own from then explains it: a later one may be its follow-up.
      return near(mail.time, otherSent) && !(ownMails.get(other.id) ?? []).some((sentMail) => near(sentMail.time, otherSent));
    }));
    if (maybe || first()) found.add(quote.id);
  }
  return found;
}
