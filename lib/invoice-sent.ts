// Records an invoice send timestamp and requires acknowledgement of that invoice.
// Existing invoice permissions and lifecycle rules govern the update.
import type { SupabaseClient } from "@supabase/supabase-js";
import { ValidationError } from "@/lib/validation/schemas";

export async function recordInvoiceSent(client: Pick<SupabaseClient, "from">, id: string, sentAt: string): Promise<void> {
  const { data, error } = await client.from("invoices").update({ sent_date: sentAt }).eq("id", id).select("id");
  if (error) throw error;
  if (!data?.some((row) => row.id === id)) {
    throw new ValidationError("The invoice's sent date could not be confirmed. Refresh the invoice and check whether the email was sent before sending it again.");
  }
}

/** How many invoices one update names: their ids go in the address of the request, which has a length limit. */
const SENT_CHUNK = 100;

/**
 * Several invoices recorded as sent at the same time (one e-mail to one customer, or marked as sent in the list). `confirmed`: the ids the
 * database says it changed; the caller names the ones that are missing. `error`: why it stopped, if it did.
 */
export async function recordInvoicesSent(client: Pick<SupabaseClient, "from">, ids: string[], sentAt: string): Promise<{ confirmed: string[]; error: unknown }> {
  const confirmed: string[] = [];
  for (let at = 0; at < ids.length; at += SENT_CHUNK) {
    const chunk = ids.slice(at, at + SENT_CHUNK);
    const { data, error } = await client.from("invoices").update({ sent_date: sentAt }).in("id", chunk).select("id");
    if (error) return { confirmed, error };
    const changed = new Set((data ?? []).map((row) => String(row.id)));
    confirmed.push(...chunk.filter((id) => changed.has(id)));
  }
  return { confirmed, error: null };
}
