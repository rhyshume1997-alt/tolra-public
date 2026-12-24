/**
 * BOUNDARY (module 3, Quotes): whether a copy of a quote stays linked to the RFQ the original came from.
 * Inputs: the quote being copied, read afresh, and what the quote builder holds. Outputs: the link to offer, and the RFQ id to save (or null).
 * Must not change: only a copy is linked this way, only for the same customer, and only while the person keeps the box ticked. Reads only.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

export type CopyRfqLink = {
  rfqId: string;
  /** For the tick box's words; blank when this person can't read the RFQ. */
  rfqCustomer: string;
  rfqDescription: string;
  /** The copied quote's customer: the link holds only while the copy is for them. */
  copiedCustomer: string;
  keep: boolean;
};

const nameOf = (customer: string) => customer.trim().toLowerCase();

export const sameCopyCustomer = (link: Pick<CopyRfqLink, "copiedCustomer">, customer: string) => nameOf(customer) !== "" && nameOf(link.copiedCustomer) === nameOf(customer);

/** The RFQ id a new quote is saved with because it is a copy, or null. */
export function copyRfqId({ mode, rfqId, keep, copiedCustomer, customer }: { mode: "edit" | "copy" | undefined; rfqId: string | null | undefined; keep: boolean; copiedCustomer: string; customer: string }): string | null {
  return mode === "copy" && rfqId && keep && sameCopyCustomer({ copiedCustomer }, customer) ? rfqId : null;
}

/** The copied quote's RFQ, ticked to be kept; null when it has none. Throws when it can't be read. */
export async function readCopyRfqLink(client: Pick<SupabaseClient, "from">, quoteId: string, copiedCustomer: string): Promise<CopyRfqLink | null> {
  const { data, error } = await client.from("quotes").select("rfq_id, rfqs(customer, description)").eq("id", quoteId).single();
  if (error) throw error;
  const row = data as unknown as { rfq_id: string | null; rfqs: { customer: string | null; description: string | null } | null };
  if (!row.rfq_id) return null;
  return { rfqId: row.rfq_id, rfqCustomer: row.rfqs?.customer?.trim() ?? "", rfqDescription: row.rfqs?.description?.trim() ?? "", copiedCustomer, keep: true };
}
