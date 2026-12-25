/**
 * BOUNDARY (Needs Approval): which invoice and customer each payment reminder on the page belongs to, read once for all of them.
 * Inputs: the signed-in person's Supabase client, their company, the reminders (draft id and the record it was drafted for).
 * Outputs: for each draft its invoice number, customer and customer id; null when that can't be said for certain.
 * Must not change: reads only, and both reads name the company. A customer is only taken when exactly one record has the invoice's
 * name (trimmed, any case), because "Pause chasing for this customer" is saved on that record: none, several, a list that was cut or a
 * read that failed is null, never a guess. What may be sent is decided by the server (lib/email/chase/approve.ts), not here.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { fetchAll } from "@/lib/fetch-all";

export type ChaseDraftRef = { id: string; related: string };
export type ChaseContext = { customerId: string; customerName: string; invoiceNumber: string };
/** By draft id. A draft that isn't in it is still being looked up. */
export type ChaseContexts = ReadonlyMap<string, ChaseContext | null>;

type Client = Pick<SupabaseClient, "from">;
type InvoiceRow = { id: string; customer: string | null; invoice_ref: string };
type CustomerRow = { id: string; name: string | null };

/** The ids go in the address of the request, which has a length limit, so a long list goes in parts. */
const PART = 100;
const nameOf = (name: string | null) => (name ?? "").trim().toLowerCase();

async function readInvoices(client: Client, org: string, ids: string[]): Promise<InvoiceRow[]> {
  const { data, error } = await client.from("invoices").select("id, customer, invoice_ref").eq("organization_id", org).in("id", ids);
  return error ? [] : (data ?? []) as InvoiceRow[];
}

export async function readChaseContexts(client: Client, org: string, drafts: readonly ChaseDraftRef[]): Promise<ChaseContexts> {
  const ids = [...new Set(drafts.map((draft) => draft.related).filter(Boolean))];
  const parts: string[][] = [];
  for (let at = 0; at < ids.length; at += PART) parts.push(ids.slice(at, at + PART));
  const [invoiceParts, customers] = await Promise.all([
    Promise.all(parts.map((part) => readInvoices(client, org, part).catch(() => []))),
    fetchAll<CustomerRow>((from, to) => client.from("customers").select("id, name").eq("organization_id", org).order("id").range(from, to)).catch(() => null),
  ]);
  const invoices = new Map(invoiceParts.flat().map((invoice) => [String(invoice.id), invoice]));
  const idsByName = new Map<string, string[]>();
  if (customers && !customers.truncated) for (const customer of customers.rows) idsByName.set(nameOf(customer.name), [...(idsByName.get(nameOf(customer.name)) ?? []), customer.id]);
  return new Map(drafts.map(({ id, related }) => {
    const invoice = invoices.get(related);
    const matches = invoice?.customer ? idsByName.get(nameOf(invoice.customer)) ?? [] : [];
    return [id, invoice?.customer && matches.length === 1 ? { customerId: matches[0], customerName: invoice.customer, invoiceNumber: invoice.invoice_ref } : null];
  }));
}
