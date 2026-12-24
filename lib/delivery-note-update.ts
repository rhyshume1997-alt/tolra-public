// Writes delivery-note fields and returns only acknowledged IDs. Existing database rules govern the write.
// With `onlyFrom`, a note is changed only while it still has one of those statuses, so a list read earlier can't act on a note someone else has moved on.
import type { SupabaseClient } from "@supabase/supabase-js";
import { ValidationError } from "@/lib/validation/schemas";

/** A note that has not gone out yet: it can still be marked as despatched, or deleted. */
export const NOT_GONE_OUT: readonly string[] = ["pending", "awaiting"];

/** Nothing was changed: the row rules or `onlyFrom` left every note out. The list on screen is out of date. */
export class NoDeliveryNotesUpdated extends ValidationError {}

export async function updateDeliveryNotes(
  client: Pick<SupabaseClient, "from">,
  ids: readonly string[],
  columns: Record<string, unknown>,
  onlyFrom?: readonly string[],
): Promise<string[]> {
  const update = client.from("delivery_notes").update(columns).in("id", ids);
  const { data, error } = await (onlyFrom ? update.in("status", onlyFrom) : update).select("id");
  if (error) throw error;

  const acknowledged = new Set(data?.map((row) => row.id));
  const updated = ids.filter((id) => acknowledged.has(id));
  if (!updated.length) {
    throw new NoDeliveryNotesUpdated("No delivery notes were updated. Refresh the list and try again.");
  }
  return updated;
}
