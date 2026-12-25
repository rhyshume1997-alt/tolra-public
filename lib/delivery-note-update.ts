// Writes delivery-note fields and returns only acknowledged IDs. Existing database rules govern the write.
// With `onlyFrom`, a note is changed only while it still has one of those statuses, so a list read earlier can't act on a note someone else has moved on.
import type { SupabaseClient } from "@supabase/supabase-js";
import { ValidationError } from "@/lib/validation/schemas";

/** A note that has not gone out yet: it can still be marked as despatched, or deleted. */
export const NOT_GONE_OUT: readonly string[] = ["pending", "awaiting"];

/** Nothing was changed: the row rules or `onlyFrom` left every note out. The list on screen is out of date. */
export class NoDeliveryNotesUpdated extends ValidationError {}

/** How many notes one update names: their ids go in the address of the request, which has a length limit. */
const UPDATE_CHUNK = 100;

/**
 * Changes the notes 100 at a time, one group after another. It stops at the first group that fails: the groups before it are changed and
 * returned, so the caller names the rest as not changed. Throws when nothing was changed.
 */
export async function updateDeliveryNotes(
  client: Pick<SupabaseClient, "from">,
  ids: readonly string[],
  columns: Record<string, unknown>,
  onlyFrom?: readonly string[],
): Promise<string[]> {
  const acknowledged = new Set<string>();
  for (let at = 0; at < ids.length; at += UPDATE_CHUNK) {
    const update = client.from("delivery_notes").update(columns).in("id", ids.slice(at, at + UPDATE_CHUNK));
    const { data, error } = await (onlyFrom ? update.in("status", onlyFrom) : update).select("id");
    if (error) {
      if (!acknowledged.size) throw error;
      console.error(error);
      break;
    }
    for (const row of data ?? []) acknowledged.add(row.id);
  }

  const updated = ids.filter((id) => acknowledged.has(id));
  if (!updated.length) {
    throw new NoDeliveryNotesUpdated("No delivery notes were updated. Refresh the list and try again.");
  }
  return updated;
}
