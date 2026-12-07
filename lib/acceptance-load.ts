/**
 * Track D (plan PR 7): loads what lib/acceptance-match needs for ONE quote and returns its acceptance suggestions.
 *
 * INPUT: the signed-in user's Supabase client (row level security keeps every read to their own company) and a quote id.
 * OUTPUT: the quote's suggestions, best first, and the e-mails linked to it that name another quote; empty when there are none or
 * anything fails (the quote screen just shows nothing).
 *
 * READ ONLY. It never writes, links, accepts or records anything: no insert, update, delete or rpc. Keep it that way (pinned by
 * "loadQuoteAcceptanceSuggestions reads only" in tests/unit/acceptance-match.test.ts). Works without 125 (no link columns), without
 * 123 (no quotes.customer_po) and without p184 (no inbound_emails.kind).
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { type AcceptanceEmail, type AcceptanceQuote, type AcceptanceSuggestion, type LinkedElsewhere, acceptanceSuggestions, linkedButNamesOther } from "@/lib/acceptance-match";
import { isInboxKind } from "@/lib/integrations/microsoft/inbox-kinds";
import { emailList } from "@/lib/po-capture";

type Row = Record<string, unknown>;
const text = (v: unknown) => (v == null ? "" : String(v));

/** At most this many recent e-mails are read for one quote. */
export const ACCEPTANCE_EMAIL_LIMIT = 50;
const EMAIL_COLUMNS = "id, rfq_id, from_address, subject, received_at, body_text";
/** With Track A's label (inbound_emails.kind, p184). Before p184 the read with it fails and is made again without it. */
const WITH_KIND = `${EMAIL_COLUMNS}, kind`;

/** The quote number as typed in e-mails, for a search: base number only ("QUO-0012" from "QUO-0012 v2"), safe in a filter. */
export function quoteSearchRef(ref: string): string | null {
  const base = ref.trim().replace(/\s*v\d+$/i, "");
  return /^[A-Za-z]{2,5}-?\d{2,}$/.test(base) ? base : null;
}

const toEmail = (row: Row, linkedQuoteId: string | null = null): AcceptanceEmail => ({
  id: text(row.id),
  fromAddress: text(row.from_address) || null,
  subject: text(row.subject) || null,
  bodyText: text(row.body_text) || null,
  receivedAt: text(row.received_at) || null,
  rfqId: text(row.rfq_id) || null,
  linkedQuoteId,
  kind: isInboxKind(row.kind) ? row.kind : null,
});

export type QuoteAcceptanceFound = { quoteRef: string; suggestions: AcceptanceSuggestion[]; linkedElsewhere: LinkedElsewhere[] };
const NOTHING: QuoteAcceptanceFound = { quoteRef: "", suggestions: [], linkedElsewhere: [] };

export async function loadQuoteAcceptanceSuggestions(db: SupabaseClient, quoteId: string): Promise<AcceptanceSuggestion[]> {
  return (await loadQuoteAcceptance(db, quoteId)).suggestions;
}

/** The suggestions, and the e-mails a person linked to this quote that name another quote instead (shown as a note, never offered). */
export async function loadQuoteAcceptance(db: SupabaseClient, quoteId: string): Promise<QuoteAcceptanceFound> {
  try {
    let quoteRow: Row | null = null;
    const withPo = await db.from("quotes").select("id, quote_ref, status, rfq_id, created_at, customer, customer_po").eq("id", quoteId).maybeSingle();
    if (withPo.error) {
      const without = await db.from("quotes").select("id, quote_ref, status, rfq_id, created_at, customer").eq("id", quoteId).maybeSingle();
      if (without.error) return NOTHING;
      quoteRow = without.data as Row | null;
    } else quoteRow = withPo.data as Row | null;
    if (!quoteRow || text(quoteRow.status) !== "sent") return NOTHING;

    const ref = text(quoteRow.quote_ref);
    const rfqId = text(quoteRow.rfq_id) || null;
    const createdAt = text(quoteRow.created_at) || null;
    const customerEmails: string[] = [];
    const customer = text(quoteRow.customer).trim();
    if (customer) {
      const { data } = await db.from("customers").select("email").eq("name", customer).limit(20);
      for (const r of (data ?? []) as Row[]) customerEmails.push(...emailList(text(r.email)));
    }
    if (rfqId) {
      const { data } = await db.from("rfqs").select("email").eq("id", rfqId).maybeSingle();
      customerEmails.push(...emailList(text((data as Row | null)?.email)));
    }
    if (!customerEmails.length) return NOTHING;

    const search = quoteSearchRef(ref);
    const ties = [rfqId ? `rfq_id.eq.${rfqId}` : "", search ? `subject.ilike.*${search}*` : "", search ? `body_text.ilike.*${search}*` : ""].filter(Boolean);
    const emails: AcceptanceEmail[] = [];
    if (ties.length) {
      const read = (columns: string) => {
        let q = db.from("inbound_emails").select(columns).or(ties.join(","));
        if (createdAt) q = q.gte("received_at", createdAt);
        return q.order("received_at", { ascending: false }).limit(ACCEPTANCE_EMAIL_LIMIT);
      };
      let result = await read(WITH_KIND);
      if (result.error) result = await read(EMAIL_COLUMNS);
      if (!result.error) emails.push(...((result.data ?? []) as unknown as Row[]).map((r) => toEmail(r)));
    }
    // 125: an e-mail a person linked to this quote. Without 125 the column is missing and this read just fails: ignored.
    // Read with its label too (p184), so a linked remittance or auto-reply is still excluded by its kind.
    const readLinked = (columns: string) => db.from("inbound_emails").select(columns).eq("linked_quote_id", quoteId).order("received_at", { ascending: false }).limit(20);
    let linked = await readLinked(WITH_KIND);
    if (linked.error) linked = await readLinked(EMAIL_COLUMNS);
    if (!linked.error) emails.unshift(...((linked.data ?? []) as unknown as Row[]).map((r) => toEmail(r, quoteId)));

    const quote: AcceptanceQuote = { id: quoteId, ref, status: "sent", rfqId, customerEmails, createdAt, customerPo: text(quoteRow.customer_po) || null };
    return { quoteRef: ref, suggestions: acceptanceSuggestions(emails, quote), linkedElsewhere: linkedButNamesOther(emails, quote) };
  } catch {
    return NOTHING;
  }
}
