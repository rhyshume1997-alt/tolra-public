/**
 * BOUNDARY (module 3, Sales Orders): saving what a person changed in a sales order's Edit box.
 * Inputs: the signed-in person's own client, the order as the list showed it when Edit was opened, the columns to save, and the box's date and notes.
 * Outputs: the order date and notes to save (only the ones changed), and a save that either changed that one order or throws.
 * Must not change: an order that is no longer what the box was opened on (its printed values, its notes or its job) is refused, so nobody's change is
 * overwritten and notes nobody saw are never wiped; empty notes are saved as none; notes are for staff and never go into a PDF, an email or an export.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { editBlockedReason } from "@/lib/sales-order-convert";
import { sameAsListed } from "@/lib/sales-orders/ack-bundle";
import { type SalesOrder, toSalesOrder } from "@/lib/sales-orders/sales-order-row";
import { ValidationError } from "@/lib/validation/schemas";

const NOTES_MAX = 2000;
const NOT_SAVED = "This order wasn't saved. It may have been changed since you opened it. Close this, refresh and open Edit again.";

/** The order date and notes, only where the box differs from the order. An untouched one is not sent at all. */
export function dateAndNotesChange(order: Pick<SalesOrder, "date" | "notes">, date: string, typedNotes: string): { columns: { order_date?: string; notes?: string | null }; patch: { date?: string; notes?: string } } {
  const notes = typedNotes.trim();
  const newNotes = notes !== (order.notes ?? "").trim();
  if (newNotes && notes.length > NOTES_MAX) throw new ValidationError(`Notes are limited to ${NOTES_MAX} characters`);
  const newDate = date !== order.date;
  return {
    columns: { ...(newDate ? { order_date: date } : {}), ...(newNotes ? { notes: notes || null } : {}) },
    patch: { ...(newDate ? { date } : {}), ...(newNotes ? { notes } : {}) },
  };
}

export async function saveOrderEdit(client: Pick<SupabaseClient, "from">, order: SalesOrder & { id: string }, columns: Record<string, unknown>): Promise<void> {
  const { data: row, error: readError } = await client.from("sales_orders").select("*").eq("id", order.id).maybeSingle();
  if (readError) throw readError;
  if (!row) throw new ValidationError(NOT_SAVED);
  const saved = toSalesOrder(row as Record<string, unknown>);
  const blocked = editBlockedReason(saved);
  if (blocked) throw new ValidationError(blocked);
  if (!sameAsListed(order, row as Record<string, unknown>) || (saved.notes ?? "") !== (order.notes ?? "")) throw new ValidationError(NOT_SAVED);
  // updated_at moves with every change, so one made after the read above changes no row here.
  const { data, error } = await client.from("sales_orders").update(columns).eq("id", order.id).eq("updated_at", (row as { updated_at?: string }).updated_at).select("id");
  if (error) throw error;
  if (!data?.length) throw new ValidationError(NOT_SAVED);
}
