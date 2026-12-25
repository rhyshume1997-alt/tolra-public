/**
 * BOUNDARY (module 4, Purchase orders): the list's own read, and the names of the quotes and jobs its orders are linked to.
 * Inputs: the signed-in person's own database connection (row rules decide what it answers). Outputs: every order as the page's row, whether
 * the database keeps the links (migration 124), whether the list was cut at the most rows shown, and the linked records' numbers.
 * Must not change: an order with a link always comes back with that link's kind and id, before its number is known, so a save can never clear it
 * and it never reads as "no link"; `link` is undefined (not null) when the database doesn't keep links; a failed read throws, it is never an empty list.
 */
import { missingDbObject } from "@/lib/db-missing";
import { countIfUnsure, fetchAll } from "@/lib/fetch-all";
import type { LinkTarget } from "@/lib/purchase-order-link";
import { PO_COLUMNS, type PurchaseOrderRow, toPurchaseOrderRow } from "@/lib/purchase-orders/purchase-order-row";
import type { DrawnLabel, LabelAnswer } from "@/lib/purchase-orders/use-drawn-labels";
import type { supabase } from "@/lib/supabase";

type Client = NonNullable<typeof supabase>;
type Raw = Record<string, unknown>;

const LINK_COLUMNS = ", quote_id, job_id, linked_net";

/** The link as the order's row has it: its number and customer are read afterwards (readLinkLabels). */
function linkOf(row: Raw): LinkTarget | null {
  if (row.quote_id) return { kind: "quote", id: String(row.quote_id), ref: "", customer: "" };
  if (row.job_id) return { kind: "job", id: String(row.job_id), ref: "", customer: "" };
  return null;
}

const readRows = (client: Client, columns: string, maxRows?: number) =>
  fetchAll<Raw>((from, to) => client.from("purchase_orders").select(columns as typeof PO_COLUMNS, countIfUnsure(from))
    .order("created_at", { ascending: false }).order("id").range(from, to) as unknown as PromiseLike<{ data: Raw[] | null; error: unknown }>, { maxRows });

/** Every purchase order (or the newest `maxRows`), newest first. Throws when they couldn't be read. */
export async function readPurchaseOrders(client: Client, maxRows?: number): Promise<{ rows: PurchaseOrderRow[]; linked: boolean; truncated: boolean }> {
  let linked = true;
  let read: Awaited<ReturnType<typeof readRows>>;
  try {
    read = await readRows(client, PO_COLUMNS + LINK_COLUMNS, maxRows);
  } catch (error) {
    if (!missingDbObject(error as { code?: string; message?: string })) throw error;
    linked = false;
    read = await readRows(client, PO_COLUMNS, maxRows);
  }
  const linkedNetOf = (row: Raw) => (row.linked_net === null || row.linked_net === undefined ? null : Number(row.linked_net));
  // Trust the database, including an empty result.
  const rows = read.rows.map((row): PurchaseOrderRow => ({ ...toPurchaseOrderRow(row), link: linked ? linkOf(row) : undefined, linkedNet: linked ? linkedNetOf(row) : undefined }));
  return { rows, linked, truncated: read.truncated };
}

/** The numbers and customers of linked quotes and jobs, by linkKey ("quote:<id>" or "job:<id>"). One table failing leaves the other's answers. */
export async function readLinkLabels(client: Client, keys: string[]): Promise<LabelAnswer<LinkTarget>> {
  const idsOf = (kind: string) => keys.filter((key) => key.startsWith(`${kind}:`)).map((key) => key.slice(kind.length + 1));
  const quoteIds = idsOf("quote");
  const jobIds = idsOf("job");
  const nothing = Promise.resolve({ data: [] as Raw[], error: null as unknown });
  const [quotes, jobs] = await Promise.all([
    quoteIds.length ? client.from("quotes").select("id, quote_ref, customer").in("id", quoteIds) : nothing,
    jobIds.length ? client.from("jobs").select("id, job_no, customer").in("id", jobIds) : nothing,
  ]);
  const found = new Map<string, LinkTarget>();
  for (const q of (quotes.data ?? []) as Raw[]) found.set(`quote:${q.id}`, { kind: "quote", id: String(q.id), ref: String(q.quote_ref ?? ""), customer: String(q.customer ?? "") });
  for (const j of (jobs.data ?? []) as Raw[]) found.set(`job:${j.id}`, { kind: "job", id: String(j.id), ref: String(j.job_no ?? ""), customer: String(j.customer ?? "") });
  return { found, failed: new Set([...(quotes.error ? quoteIds.map((id) => `quote:${id}`) : []), ...(jobs.error ? jobIds.map((id) => `job:${id}`) : [])]) };
}

/** The link as a person sees it. One just picked on a form has its number already; one that couldn't be read is still a link, without its number. */
export function namedLink(link: LinkTarget, label: DrawnLabel<LinkTarget>): LinkTarget {
  if (link.ref) return link;
  if (label.state === "found") return label.value;
  return { ...link, ref: label.state === "loading" ? "(loading…)" : link.kind === "quote" ? "(quote)" : "(job)" };
}
