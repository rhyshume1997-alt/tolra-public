/**
 * Track D (plan PR 7): loads what lib/acceptance-match needs for ONE quote and returns its acceptance suggestions.
 *
 * INPUT: the signed-in user's Supabase client (row level security keeps every read to their own company) and a quote id.
 * OUTPUT: the quote's suggestion (at most one: the customer's newest e-mail about it decides) and the e-mails linked to it that name
 * another quote; empty when there are none or anything fails (the quote screen just shows nothing).
 *
 * Reads the quote's e-mails (its number, its RFQ thread, linked to it) and, for each of the quote's PO numbers, the customer's e-mails
 * naming that PO (as written, without spaces or hyphens, and its digits), so a newer e-mail by PO number alone still counts. When
 * the main read or that PO read fails, or the PO read (the customer's addresses only) comes back full, `unchecked` says so and the banner shows "Couldn't check…" (never treated as "no newer e-mail").
 * READ ONLY. It never writes, links, accepts or records anything: no insert, update, delete or rpc. Keep it that way (pinned by
 * "loadQuoteAcceptanceSuggestions reads only" in tests/unit/acceptance-match.test.ts). Works without 125 (no link columns), without
 * 123 (no quotes.customer_po) and without p184 (no inbound_emails.kind).
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { type AcceptanceEmail, type AcceptanceQuote, type AcceptanceSuggestion, type LinkedElsewhere, acceptancePoNumbers, acceptanceSuggestions, linkedButNamesOther } from "@/lib/acceptance-match";
import { isInboxKind } from "@/lib/integrations/microsoft/inbox-kinds";
import { emailList } from "@/lib/po-capture";

type Row = Record<string, unknown>;
const text = (v: unknown) => (v == null ? "" : String(v));

/** At most this many recent e-mails are read for one quote. */
export const ACCEPTANCE_EMAIL_LIMIT = 50;
const EMAIL_COLUMNS = "id, rfq_id, from_address, subject, received_at, body_text";
/** With Track A's label (inbound_emails.kind, p184). Before p184 the read with it fails and is made again without it. */
const WITH_KIND = `${EMAIL_COLUMNS}, kind`;

/** A customer PO safe inside a quoted filter value (letters, digits, space, / . _ -), or null: used to find a newer "PO … cancelled". */
export function poSearchValue(po: string): string | null {
  const trimmed = po.trim();
  return /^[A-Za-z0-9][A-Za-z0-9 /._-]{1,39}$/.test(trimmed) ? trimmed : null;
}

/**
 * The ways a customer may write one PO, for the search: as written ("AB-45821"), without spaces, hyphens and the like ("AB45821"),
 * and its longest run of digits when that has at least 5 ("45821"). A digits-only term shorter than 5 or that looks like a year
 * ("2026" from "2026-041") is left out: it would fill the read with unrelated mail. The matcher compares them normalised.
 */
export function poSearchValues(po: string): string[] {
  const asWritten = poSearchValue(po);
  if (!asWritten) return [];
  const compact = asWritten.replace(/[\s/._-]/g, "");
  const digits = [...asWritten.matchAll(/\d+/g)].map((m) => m[0]).sort((a, b) => b.length - a.length)[0] ?? "";
  const searchable = (v: string) => v.length >= 2 && (!/^\d+$/.test(v) || (v.length >= 5 && !/^(?:19|20)\d\d$/.test(v)));
  return [...new Set([asWritten, compact, digits].filter(searchable))];
}

/** At most this many e-mails naming the quote's POs are read; a full read may have missed a newer one. */
export const PO_EMAIL_LIMIT = 20;

/** A customer address safe inside a quoted filter value, or null. */
const searchAddress = (address: string) => (/^[A-Za-z0-9._%+'-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(address) ? address : null);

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

export type QuoteAcceptanceFound = {
  quoteRef: string;
  suggestions: AcceptanceSuggestion[];
  linkedElsewhere: LinkedElsewhere[];
  /** The read of the quote's e-mails, or of those naming its PO numbers, failed: a newer one may have been missed. */
  unchecked?: boolean;
};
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
    // 125: an e-mail a person linked to this quote. Without 125 the column is missing and this read just fails: ignored.
    // Read with its label too (p184), so a linked remittance or auto-reply is still excluded by its kind. Read before anything else
    // can stop, so the "names another quote" note shows even when we hold no address for the customer.
    const readLinked = (columns: string) => db.from("inbound_emails").select(columns).eq("linked_quote_id", quoteId).order("received_at", { ascending: false }).limit(20);
    let linked = await readLinked(WITH_KIND);
    if (linked.error) linked = await readLinked(EMAIL_COLUMNS);
    const linkedEmails = linked.error ? [] : ((linked.data ?? []) as unknown as Row[]).map((r) => toEmail(r, quoteId));
    const linkedElsewhere = linkedButNamesOther(linkedEmails, { id: quoteId, ref });
    if (!customerEmails.length) return { ...NOTHING, quoteRef: ref, linkedElsewhere };

    const search = quoteSearchRef(ref);
    // The number as written (QUO-0012), compact (QUO0012) and spaced (QUO 0012), in the subject or the text. Values are quoted:
    // one holds a space.
    const spellings = search ? [...new Set([search, search.replace(/-/g, ""), search.replace(/^([A-Za-z]+)-?/, "$1 ")])] : [];
    const ties = [rfqId ? `rfq_id.eq.${rfqId}` : "", ...spellings.flatMap((sp) => [`subject.ilike."*${sp}*"`, `body_text.ilike."*${sp}*"`])].filter(Boolean);
    // The quote's recent inbound e-mails matching an or() filter, with the label when p184 is applied and without it before.
    const readEmails = async (filter: string, limit: number, from: string | null = null) => {
      const read = (columns: string) => {
        let q = db.from("inbound_emails").select(columns).or(filter);
        if (from) q = q.or(from);
        if (createdAt) q = q.gte("received_at", createdAt);
        return q.order("received_at", { ascending: false }).limit(limit);
      };
      let result = await read(WITH_KIND);
      if (result.error) result = await read(EMAIL_COLUMNS);
      return result.error ? null : ((result.data ?? []) as unknown as Row[]).map((r) => toEmail(r));
    };
    const emails: AcceptanceEmail[] = [...linkedEmails];
    let unchecked = false;
    if (ties.length) {
      const tied = await readEmails(ties.join(","), ACCEPTANCE_EMAIL_LIMIT);
      if (tied) emails.push(...tied);
      else unchecked = true;
    }

    const quote: AcceptanceQuote = { id: quoteId, ref, status: "sent", rfqId, customerEmails, createdAt, customerPo: text(quoteRow.customer_po) || null };
    // Customers often write about a PO in a fresh e-mail that names neither the quote nor the thread: read the e-mails naming each of
    // the quote's POs too, so a newer "PO 45821 has been cancelled" stops an earlier yes being offered on its own.
    // Only the customer's own addresses: a PO number alone also turns up in unrelated mail, and a full read means one may be missed.
    const pos = [...new Set(acceptancePoNumbers(emails, quote).slice(0, 3).flatMap(poSearchValues))];
    if (pos.length) {
      const senders = [...new Set(customerEmails.map(searchAddress).filter((a): a is string => a !== null))];
      const byPo = senders.length
        ? await readEmails(pos.flatMap((po) => [`subject.ilike."*${po}*"`, `body_text.ilike."*${po}*"`]).join(","), PO_EMAIL_LIMIT, senders.map((a) => `from_address.ilike."*${a}*"`).join(","))
        : null;
      if (byPo) emails.push(...byPo);
      if (!byPo || byPo.length >= PO_EMAIL_LIMIT) unchecked = true;
    }
    return { quoteRef: ref, suggestions: acceptanceSuggestions(emails, quote), linkedElsewhere, unchecked };
  } catch {
    return NOTHING;
  }
}
