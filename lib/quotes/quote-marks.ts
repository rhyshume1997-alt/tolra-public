/**
 * BOUNDARY (module 3, Quotes): the two marks the e-mail records put on a quote: its latest e-mail wasn't delivered (p184), and the customer has
 * answered it. They decide which quotes count as open and which are chased, so the page shows no such figure until they are in.
 * Inputs: the database (read only), then the quotes. Outputs: what was read, and the same quotes with their marks.
 * Must not change: readQuoteMarks never throws; before p184, or when a read fails, it finds no mark of that kind. The latest e-mail Tolra sent for
 * a quote decides notDelivered. Nothing else on a quote is changed, and a quote without a mark is the same object as before.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import type { QuoteRow } from "@/lib/quotes/quote-model";
import { type QuoteReply, readQuoteReplies, repliedAmong } from "@/lib/quotes/replied";

export type QuoteMarks = { notDelivered: ReadonlySet<string>; replies: readonly QuoteReply[] };

async function readNotDelivered(db: SupabaseClient): Promise<Set<string>> {
  const found = new Set<string>();
  try {
    const { data, error } = await db.from("email_history").select("related_to_id, delivery_status, drafted_at").eq("related_to_type", "quote").eq("status", "sent_via_system").order("drafted_at", { ascending: false }).limit(1000);
    if (error) return found;
    const latest = new Map<string, string | null>();
    for (const m of (data ?? []) as Array<{ related_to_id: string | null; delivery_status: string | null }>) if (m.related_to_id && !latest.has(m.related_to_id)) latest.set(m.related_to_id, m.delivery_status);
    for (const [id, status] of latest) if (status === "not_delivered") found.add(id);
  } catch {
    return new Set();
  }
  return found;
}

export async function readQuoteMarks(db: SupabaseClient): Promise<QuoteMarks> {
  const [notDelivered, replies] = await Promise.all([readNotDelivered(db), readQuoteReplies(db)]);
  return { notDelivered, replies };
}

/** `quotes` are the rows on screen; `asRead` are the ones the marks were read with, whose sent time decides what counts as an answer. */
export function markQuotes(quotes: readonly QuoteRow[], marks: QuoteMarks, asRead: readonly QuoteRow[] = quotes): QuoteRow[] {
  const replied = repliedAmong(marks.replies, asRead);
  return quotes.map((quote) => {
    if (!quote.id) return quote;
    const notDelivered = marks.notDelivered.has(quote.id);
    const answered = replied.has(quote.id);
    return notDelivered || answered ? { ...quote, ...(notDelivered ? { notDelivered } : {}), ...(answered ? { replied: true } : {}) } : quote;
  });
}
