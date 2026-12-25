/**
 * BOUNDARY (module 3, Quotes): the company and customer details a quote was issued with (migration 019), read for one quote.
 * Input: the quote's id. Output: its two snapshots, each undefined when the quote has none (quotes from before 019).
 * Must not change: a failed read, or a quote that isn't there, throws. It is never answered as "no snapshot": the document would then be made
 * with today's company details, which isn't what the customer was given. A quote without an id (demo data, never saved) has none.
 */
import { supabase } from "@/lib/supabase";
import { ValidationError } from "@/lib/validation/schemas";

export type QuoteSnapshots = { issuer?: unknown; customer?: unknown };

export const SNAPSHOTS_UNREAD = "Couldn't read the company and customer details saved with this quote, so nothing was made. Check your connection and try again.";

export async function readQuoteSnapshots(quoteId: string | undefined): Promise<QuoteSnapshots> {
  if (!quoteId) return {};
  if (!supabase) throw new ValidationError(SNAPSHOTS_UNREAD);
  const { data, error } = await supabase.from("quotes").select("issuer_snapshot, customer_snapshot").eq("id", quoteId).maybeSingle();
  if (error) {
    console.error(error);
    throw new ValidationError(SNAPSHOTS_UNREAD);
  }
  if (!data) throw new ValidationError(SNAPSHOTS_UNREAD);
  return { issuer: data.issuer_snapshot ?? undefined, customer: data.customer_snapshot ?? undefined };
}
