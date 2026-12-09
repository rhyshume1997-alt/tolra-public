// Quotes the customer has answered by e-mail: an inbound e-mail linked to the quote (a person linked it; suggestions never count) that
// arrived after the quote was sent. The Quote Generator's "Follow up" strip leaves these out, so a quote the customer has replied to is
// never chased. Read only. Before the Business Inbox columns exist, or on any error, it finds none (the strip then behaves as before).
import type { SupabaseClient } from "@supabase/supabase-js";

import { isAutomaticKind } from "@/lib/email/quote-followup/rules";

export async function repliedQuoteIds(db: SupabaseClient, quotes: ReadonlyArray<{ id?: string; sentAt?: string }>): Promise<Set<string>> {
  const out = new Set<string>();
  const sent = new Map<string, number>();
  for (const q of quotes) if (q.id && q.sentAt && Number.isFinite(Date.parse(q.sentAt))) sent.set(q.id, Date.parse(q.sentAt));
  if (!sent.size) return out;
  try {
    const byQuote = await db.from("inbound_emails").select("id, linked_quote_id, received_at, kind").not("linked_quote_id", "is", null).order("received_at", { ascending: false }).limit(2000);
    if (byQuote.error) return out;
    const rows: Array<{ quote: string; at: string | null; kind: string | null }> = [];
    for (const m of (byQuote.data ?? []) as Array<{ linked_quote_id: string; received_at: string | null; kind: string | null }>) rows.push({ quote: m.linked_quote_id, at: m.received_at, kind: m.kind });
    // A manual record link (p186) counts as much as the e-mail's own quote link. Before p186 the table is missing: only the first source is used.
    const links = await db.from("inbound_email_record_links").select("record_id, inbound_emails(received_at, kind)").eq("record_type", "quote").eq("link_status", "manual").limit(2000);
    if (!links.error) for (const l of (links.data ?? []) as unknown as Array<{ record_id: string; inbound_emails: { received_at: string | null; kind: string | null } | Array<{ received_at: string | null; kind: string | null }> | null }>) {
      const e = Array.isArray(l.inbound_emails) ? l.inbound_emails[0] : l.inbound_emails;
      if (e) rows.push({ quote: l.record_id, at: e.received_at, kind: e.kind });
    }
    for (const m of rows) {
      const at = m.at ? Date.parse(m.at) : NaN;
      const when = sent.get(m.quote);
      if (when !== undefined && Number.isFinite(at) && at > when && !isAutomaticKind(m.kind)) out.add(m.quote);
    }
  } catch { /* none found */ }
  return out;
}
