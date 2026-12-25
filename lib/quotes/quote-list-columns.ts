/**
 * BOUNDARY (module 3, Quotes): the columns the Quotes list reads for each quote.
 * Inputs: the list's own paged read, given the columns to ask for. Outputs: that read's answer.
 * Must not change:
 * - every column the list's row mapper uses is named here. The issuer and customer details a quote was issued with are left out: they are large
 *   and only needed for one quote at a time (lib/quotes/quote-snapshots.ts reads them when it is opened, printed or sent);
 * - a database that doesn't have one of the columns yet is asked for whole rows instead, so the list still loads. Any other error is thrown.
 * lib/quote-list-load.ts has a copy of both (it may import nothing new); tests/unit/quoteListLoad.test.ts keeps the two the same.
 */
import { missingDbObject } from "@/lib/db-missing";

export const QUOTE_LIST_COLUMNS = "id, quote_ref, customer, total_value, status, description, updated_at, valid_until, internal_notes, customer_notes, terms, created_at, sent_at, vat_enabled, version, previous_version_id, customer_po";

export async function withQuoteListColumns<T>(read: (columns: "*") => Promise<T>): Promise<T> {
  try {
    return await read(QUOTE_LIST_COLUMNS as "*"); // typed as whole rows: the client then gives plain records
  } catch (error) {
    if (!missingDbObject(error as { code?: string; message?: string } | null)) throw error;
    return read("*");
  }
}
