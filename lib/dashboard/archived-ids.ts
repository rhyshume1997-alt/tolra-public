/**
 * BOUNDARY (module 7, Dashboard): the ids of the quotes or invoices archived by hand (record_archive_state).
 * Inputs: the signed-in person's own client, which kind of record. Outputs: the ids, or null when the read failed or was cut short.
 * Must not change: read only; a failed read is null, so no figure that leaves archived records out is shown with them still in it.
 */
import { type DashboardClient, qAll } from "@/lib/dashboard/queries";

export async function loadArchivedIds(client: DashboardClient, recordTable: "quotes" | "invoices"): Promise<ReadonlySet<string> | null> {
  const { data } = await qAll((from, to) => client.from("record_archive_state").select("record_id").eq("record_table", recordTable).eq("state", "archived").order("record_id").range(from, to));
  return data ? new Set(data.map((row) => String(row.record_id))) : null;
}
