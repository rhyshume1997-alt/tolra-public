/**
 * Track D (plan PR 15): loads what lib/remittance-match needs for ONE invoice and returns its remittance suggestions.
 *
 * INPUT: the signed-in user's Supabase client (row level security keeps every read to their own company), the invoice being viewed,
 * and the invoices the Invoices page has already loaded (number, customer, status, balance due) so other invoices in the same
 * remittance get their own line. OUTPUT: the suggestions, newest first; [] when there are none or anything fails.
 *
 * READ ONLY. It never writes, links or records anything: no insert, update, delete or rpc (pinned by "loadInvoiceRemittances reads
 * only" in tests/unit/remittance-match.test.ts).
 * Money is recorded only by the person, in today's Record payment box (record_invoice_payment).
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { isInboxKind } from "@/lib/integrations/microsoft/inbox-kinds";
import { emailList } from "@/lib/po-capture";
import { type RecordedPayment, type RemittanceEmail, type RemittanceInvoice, type RemittanceSuggestion, remittancesFor } from "@/lib/remittance-match";

type Row = Record<string, unknown>;
const text = (v: unknown) => (v == null ? "" : String(v));

/** At most this many recent e-mails are read for one invoice. */
export const REMITTANCE_EMAIL_LIMIT = 30;

/** The invoice number as typed in e-mails, safe inside a filter ("INV-0001"), or null. */
export function invoiceSearchRef(ref: string): string | null {
  const trimmed = ref.trim();
  return /^[A-Za-z]{2,5}-?\d{2,}$/.test(trimmed) ? trimmed : null;
}

/** The ways customers write one invoice number: INV-0002, INV0002 and INV 0002 (each safe inside a filter), or [] when it isn't one. */
export function invoiceSearchSpellings(ref: string): string[] {
  const search = invoiceSearchRef(ref);
  const parts = search?.match(/^([A-Za-z]{2,5})-?(\d{2,})$/);
  if (!parts) return [];
  return [...new Set([search!, `${parts[1]}-${parts[2]}`, `${parts[1]}${parts[2]}`, `${parts[1]} ${parts[2]}`])];
}

/** The PostgREST or() filter finding any spelling in the subject or text (values quoted: one holds a space). */
export function invoiceSearchFilter(ref: string): string | null {
  const spellings = invoiceSearchSpellings(ref);
  if (!spellings.length) return null;
  return spellings.flatMap((s) => [`subject.ilike."*${s}*"`, `body_text.ilike."*${s}*"`]).join(",");
}

/**
 * Payments already on these invoices (invoice_payments, migration 032), net of reversals: a payment that was later reversed, and the
 * reversal itself, are left out. Newest first, so the latest 500 are the ones read and the banner names the latest payment (a
 * reversal is always newer than the payment it reverses, so both are read together). Read only. null when the read fails, so the
 * banner can say it couldn't check (never "no payments").
 */
export async function loadRecordedPayments(db: SupabaseClient, invoiceIds: readonly string[]): Promise<RecordedPayment[] | null> {
  const ids = [...new Set(invoiceIds.filter(Boolean))].slice(0, 50);
  if (!ids.length) return [];
  try {
    const { data, error } = await db.from("invoice_payments").select("id, invoice_id, amount, paid_on, created_at, reverses_payment_id").in("invoice_id", ids).order("created_at", { ascending: false }).limit(500);
    if (error || !data) return null;
    const rows = data as Row[];
    const reversed = new Set(rows.map((r) => text(r.reverses_payment_id)).filter(Boolean));
    return rows
      .filter((r) => !r.reverses_payment_id && !reversed.has(text(r.id)) && Number(r.amount) > 0)
      .map((r) => ({ invoiceId: text(r.invoice_id), amount: Number(r.amount), paidOn: text(r.paid_on).slice(0, 10), createdAt: text(r.created_at) }));
  } catch {
    return null;
  }
}

export async function loadInvoiceRemittances(
  db: SupabaseClient,
  invoice: { id: string; ref: string; issuedOn?: string | null },
  invoices: ReadonlyArray<Omit<RemittanceInvoice, "customerEmails">>,
): Promise<RemittanceSuggestion[]> {
  try {
    const filter = invoiceSearchFilter(invoice.ref);
    if (!filter) return [];
    // With Track A's label (inbound_emails.kind, p184); before p184 that read fails and is made again without it.
    const read = (columns: string) => {
      let q = db.from("inbound_emails").select(columns).or(filter);
      if (invoice.issuedOn) q = q.gte("received_at", invoice.issuedOn);
      return q.order("received_at", { ascending: false }).limit(REMITTANCE_EMAIL_LIMIT);
    };
    const base = "id, from_address, subject, received_at, body_text";
    let result = await read(`${base}, kind`);
    if (result.error) result = await read(base);
    const { data, error } = result;
    if (error || !data?.length) return [];
    const emails: RemittanceEmail[] = (data as unknown as Row[]).map((r) => ({
      id: text(r.id), fromAddress: text(r.from_address) || null, subject: text(r.subject) || null, bodyText: text(r.body_text) || null, receivedAt: text(r.received_at) || null,
      kind: isInboxKind(r.kind) ? r.kind : null,
    }));

    // Only the invoices these e-mails name (this one and the others in the same remittance), and only their customers' addresses.
    const key = (ref: string) => ref.toUpperCase().replace(/[\s-]/g, "");
    const named = new Set(emails.flatMap((e) => [...`${e.subject ?? ""}\n${e.bodyText ?? ""}`.matchAll(/\bINV-?\s?\d{2,}\b/gi)].map((m) => key(m[0]))));
    const mentioned = invoices.filter((i) => named.has(key(i.ref)));
    const names = [...new Set(mentioned.map((i) => i.customer.trim()).filter(Boolean))].slice(0, 50);
    const byName = new Map<string, string[]>();
    if (names.length) {
      const { data: customers } = await db.from("customers").select("name, email").in("name", names);
      for (const c of (customers ?? []) as Row[]) {
        const key = text(c.name).trim().toLowerCase();
        byName.set(key, [...(byName.get(key) ?? []), ...emailList(text(c.email))]);
      }
    }
    const withEmails: RemittanceInvoice[] = mentioned.map((i) => ({ ...i, customerEmails: byName.get(i.customer.trim().toLowerCase()) ?? [] }));
    return remittancesFor(invoice.id, emails, withEmails);
  } catch {
    return [];
  }
}
