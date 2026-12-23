/**
 * BOUNDARY (module 3, Quotes): the quotes the customer has answered by e-mail, so that the "Follow up" strip never chases them.
 * Inputs: the database (read only), and the quotes with the moment each was sent.
 * Outputs: the ids of the quotes answered after they were sent. readQuoteReplies asks for the e-mails, which doesn't need the quotes, so a
 * page can start it together with its own reads; repliedAmong matches them to the quotes; repliedQuoteIds does both, one after the other.
 * Must not change: only an inbound e-mail linked to the quote by a person counts (suggestions never do), and only when it arrived after the
 * quote was sent. Automatic answers and bounces don't count. Before the Business Inbox columns exist, or on any error, none is found.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { isAutomaticKind } from "@/lib/email/quote-followup/rules";

/** One inbound e-mail linked to a quote. */
export type QuoteReply = { quote: string; at: string | null; kind: string | null };
type SentQuote = { id?: string; sentAt?: string };

/** Every inbound e-mail linked to a quote: the two reads run side by side. Never throws. */
export async function readQuoteReplies(db: SupabaseClient): Promise<QuoteReply[]> {
  try {
    const [byQuote, links] = await Promise.all([
      db.from("inbound_emails").select("id, linked_quote_id, received_at, kind").not("linked_quote_id", "is", null).order("received_at", { ascending: false }).limit(2000),
      // A manual record link (p186) counts as much as the e-mail's own quote link. Before p186 the table is missing: only the first source is used.
      db.from("inbound_email_record_links").select("record_id, inbound_emails(received_at, kind)").eq("record_type", "quote").eq("link_status", "manual").limit(2000),
    ]);
    if (byQuote.error) return [];
    const replies: QuoteReply[] = [];
    for (const m of (byQuote.data ?? []) as Array<{ linked_quote_id: string; received_at: string | null; kind: string | null }>) replies.push({ quote: m.linked_quote_id, at: m.received_at, kind: m.kind });
    if (!links.error) for (const l of (links.data ?? []) as unknown as Array<{ record_id: string; inbound_emails: { received_at: string | null; kind: string | null } | Array<{ received_at: string | null; kind: string | null }> | null }>) {
      const e = Array.isArray(l.inbound_emails) ? l.inbound_emails[0] : l.inbound_emails;
      if (e) replies.push({ quote: l.record_id, at: e.received_at, kind: e.kind });
    }
    return replies;
  } catch {
    return []; // none found
  }
}

/** When each quote was sent. The ones that never were are left out. */
function sentTimes(quotes: ReadonlyArray<SentQuote>): Map<string, number> {
  const sent = new Map<string, number>();
  for (const q of quotes) if (q.id && q.sentAt && Number.isFinite(Date.parse(q.sentAt))) sent.set(q.id, Date.parse(q.sentAt));
  return sent;
}

/** The quotes, of these, that one of the replies came to after they were sent. */
export function repliedAmong(replies: readonly QuoteReply[], quotes: ReadonlyArray<SentQuote>): Set<string> {
  const out = new Set<string>();
  const sent = sentTimes(quotes);
  for (const m of replies) {
    const at = m.at ? Date.parse(m.at) : NaN;
    const when = sent.get(m.quote);
    if (when !== undefined && Number.isFinite(at) && at > when && !isAutomaticKind(m.kind)) out.add(m.quote);
  }
  return out;
}

/** Both in one call, for a caller that already has the quotes. Nothing is asked when none of them has been sent. */
export async function repliedQuoteIds(db: SupabaseClient, quotes: ReadonlyArray<SentQuote>): Promise<Set<string>> {
  if (!sentTimes(quotes).size) return new Set();
  return repliedAmong(await readQuoteReplies(db), quotes);
}
