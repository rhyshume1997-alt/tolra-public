/**
 * BOUNDARY (module 4, Delivery notes): the list's own read, begun by the page, by the tap or refresh that opens it, or ahead (lib/list-read.ts).
 * Inputs: the signed-in person's own database connection (row rules decide what it answers). Outputs: every note as the page's row, newest first,
 * and whether the list was cut; `earlyRead` for lib/early-read-pages.ts; `deliveryNotesForVisit` for the page's own load.
 * Must not change: it asks only for the columns toDeliveryNoteRow uses (all of them where the database lacks one); a failed read throws, it is never
 * an empty list; what is read ahead goes only where the page keeps last visit's notes.
 */
import { missingDbObject } from "@/lib/db-missing";
import { type DeliveryNoteRow, toDeliveryNoteRow } from "@/lib/delivery-notes/delivery-note-row";
import { countIfUnsure, fetchAll } from "@/lib/fetch-all";
import { module4Changes, readModule4Cache, writeModule4Cache } from "@/lib/invoices/invoice-cache";
import { AHEAD_ROWS, type ListClient, listRead, sinceCount } from "@/lib/list-read";

type Raw = Record<string, unknown>;

export const DELIVERY_NOTE_COLUMNS = [
  "id", "dn_number", "customer", "customer_id", "customer_email", "job_ref", "delivery_date", "ship_date", "tax_date", "ship_via", "status", "signed_by_name", "signed_at",
  "signature_notes", "emailed_at", "invoice_ref", "invoice_id", "sales_order_id", "created_at", "updated_at",
].join(", ");

export async function readDeliveryNotes(client: ListClient, maxRows?: number): Promise<{ rows: DeliveryNoteRow[]; truncated: boolean }> {
  // Every row, page by page (lib/fetch-all): the API returns at most 1,000 per request.
  const read = (columns: string) => fetchAll<Raw>((from, to) => client.from("delivery_notes").select(columns, countIfUnsure(from)).order("delivery_date", { ascending: false }).order("id")
    .range(from, to) as unknown as PromiseLike<{ data: Raw[] | null; error: unknown }>, { maxRows });
  const { rows, truncated } = await read(DELIVERY_NOTE_COLUMNS).catch((error) => {
    if (!missingDbObject(error as { code?: string; message?: string })) throw error;
    return read("*");
  });
  return { rows: rows.map(toDeliveryNoteRow), truncated };
}

const SCOPE = "delivery_notes";

export const { earlyRead, forVisit: deliveryNotesForVisit } = listRead({
  path: "/delivery-notes", question: "every delivery note", begin: sinceCount(module4Changes), read: (client) => readDeliveryNotes(client),
  ahead: {
    has: (orgId) => readModule4Cache(orgId, SCOPE) !== null,
    read: async (client) => { const { rows, truncated } = await readDeliveryNotes(client, AHEAD_ROWS); return truncated ? null : rows; },
    keep: (orgId, rows) => writeModule4Cache(orgId, SCOPE, rows),
  },
});
