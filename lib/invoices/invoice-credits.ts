/**
 * BOUNDARY (module 4, Invoices): what the credit notes panel of one issued invoice reads.
 * Inputs: the signed-in person's client and the invoice's id. Output: its credit notes (rows as stored), its lines, and how much of each line has been
 * credited; `lines` is null when either of those two couldn't be read. Throws when the credit notes couldn't be.
 * Must not change: it reads only; the notes and the lines don't need each other, so they are asked for together; not known is never "nothing credited
 * yet", which would offer the full quantity to credit again.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { readByIds } from "@/lib/read-by-ids";

type Row = Record<string, unknown>;
export type InvoiceCredits = { notes: Row[]; lines: Array<Row & { credited: number }> | null };

export async function readInvoiceCredits(db: Pick<SupabaseClient, "from">, invoiceId: string): Promise<InvoiceCredits> {
  const [notes, lines] = await Promise.all([
    db.from("credit_notes").select("*").eq("invoice_id", invoiceId).order("created_at").order("id"),
    db.from("invoice_line_items").select("id, description, quantity, unit_price, vat_pct, vat_exempt").eq("invoice_id", invoiceId).order("position"),
  ]);
  if (notes.error) throw notes.error;
  const rows = (lines.data ?? []) as Row[];
  const credited = lines.error ? null : await readByIds(rows.map((row) => String(row.id)), (ids) => db.from("credit_note_lines").select("invoice_line_id, quantity").in("invoice_line_id", ids));
  if (!credited || credited.error) {
    console.error(lines.error ?? credited?.error);
    return { notes: notes.data ?? [], lines: null };
  }
  return { notes: notes.data ?? [], lines: rows.map((row) => ({ ...row, credited: credited.data.filter((c) => c.invoice_line_id === row.id).reduce((sum, c) => sum + Number(c.quantity), 0) })) };
}
