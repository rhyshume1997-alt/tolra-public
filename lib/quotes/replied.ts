// Quotes the customer has answered by e-mail: an inbound e-mail linked to the quote (a person linked it; suggestions never count) that
// arrived after the quote was sent. The Quote Generator's "Follow up" strip leaves these out, so a quote the customer has replied to is
// never chased. Read only. Before the Business Inbox columns exist, or on any error, it finds none (the strip then behaves as before).
import type { SupabaseClient } from "@supabase/supabase-js";

export async function repliedQuoteIds(db: SupabaseClient, quotes: ReadonlyArray<{ id?: string; sentAt?: string }>): Promise<Set<string>> {
  const out = new Set<string>();
  const sent = new Map<string, number>();
  for (const q of quotes) if (q.id && q.sentAt && Number.isFinite(Date.parse(q.sentAt))) sent.set(q.id, Date.parse(q.sentAt));
  if (!sent.size) return out;
  try {
    const { data, error } = await db.from("inbound_emails").select("linked_quote_id, received_at, kind").not("linked_quote_id", "is", null).order("received_at", { ascending: false }).limit(2000);
    if (error) return out;
    for (const m of (data ?? []) as Array<{ linked_quote_id: string | null; received_at: string | null; kind: string | null }>) {
      const at = m.received_at ? Date.parse(m.received_at) : NaN;
      const when = m.linked_quote_id ? sent.get(m.linked_quote_id) : undefined;
      if (when !== undefined && Number.isFinite(at) && at > when && m.kind !== "bounce") out.add(m.linked_quote_id as string);
    }
  } catch { /* none found */ }
  return out;
}
