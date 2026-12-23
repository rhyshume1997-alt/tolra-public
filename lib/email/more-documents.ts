/**
 * BOUNDARY (module 6, e-mail): several documents of ONE customer (or supplier) in one e-mail: which kinds may, and the rules for the documents that go
 * with the first. Shared by POST /api/email/send (which decides) and the browser's send box and review queue (which only follow the same rules).
 * Inputs: the kind, the first document's row, the ids of the others and the caller's own session client. Outputs: the others' rows, in the order
 * asked for, or why nothing may go. It only reads.
 * Must not change: every extra document is read again through the caller's session, must be the caller's company's, must be one that may be e-mailed
 * on its own and must be for the same party as the first; when they are matched on a linked record, each must be made out to that record (sameCustomerName, the rule the import links by); one bad document refuses the lot; a more_* field is used only with its own kind.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { isVoid } from "@/lib/invoice-void";
import { sameCustomerName } from "@/lib/customer-name";
import { nameKey } from "@/lib/list-lookup";
import { canEmailPurchaseOrder } from "@/lib/purchase-order-update";

/** The kinds that may share an e-mail, each with the field of POST /api/email/send that carries its extra documents. */
export const MORE_FIELDS = {
  invoice: "more_invoices",
  quote: "more_quotes",
  delivery_note: "more_delivery_notes",
  purchase_order: "more_purchase_orders",
  sales_order: "more_sales_orders",
} as const;
export type MoreKind = keyof typeof MORE_FIELDS;
export type MoreField = (typeof MORE_FIELDS)[MoreKind];

export const canShareEmail = (kind: string): kind is MoreKind => Object.hasOwn(MORE_FIELDS, kind);

type Row = Record<string, unknown>;

/** `numbers`: the columns that may hold the document's own number, the one shown first. */
const RULES: Record<MoreKind, { many: string; party: "customer" | "supplier"; numbers: readonly string[]; blocked: (row: Row, name: string) => string | null }> = {
  invoice: {
    many: "invoices", party: "customer", numbers: ["invoice_ref"],
    blocked: (row, name) => {
      const status = String(row.status ?? "").toLowerCase();
      if (status === "draft") return `${name} is still a draft, so nothing was sent. Issue it first.`;
      return isVoid(status) ? `${name} was voided, so nothing was sent. Untick it and try again.` : null;
    },
  },
  quote: {
    many: "quotes", party: "customer", numbers: ["quote_ref"],
    blocked: (row, name) => {
      const status = String(row.status ?? "").toLowerCase();
      if (status === "rejected") return `${name} was rejected by the customer, so nothing was sent. Untick it and try again.`;
      return status === "superseded" ? `${name} has been replaced by a newer version, so nothing was sent. Untick it and send the newer one.` : null;
    },
  },
  // A delivery note can be e-mailed at every status it can have.
  delivery_note: { many: "delivery notes", party: "customer", numbers: ["dn_number"], blocked: () => null },
  purchase_order: {
    many: "purchase orders", party: "supplier", numbers: ["po_ref", "po_number"],
    blocked: (row, name) => {
      const status = String(row.status ?? "");
      if (canEmailPurchaseOrder(status)) return null;
      return status.trim().toLowerCase() === "draft" ? `${name} is still a draft, so nothing was sent. Issue it first.` : `${name} was cancelled, so nothing was sent. Untick it and try again.`;
    },
  },
  // Every status can be acknowledged, but only under our own number (the customer's PO is never shown as ours).
  sales_order: {
    many: "sales orders", party: "customer", numbers: ["so_number"],
    blocked: (row) => (String(row.so_number ?? "").trim() ? null : "One of these sales orders has no number yet, so nothing was sent. Give it a number first."),
  },
};

/** What several documents of this kind are called: "delivery notes". */
export const manyWords = (kind: MoreKind): string => RULES[kind].many;

/**
 * Who a document is for: the linked customer record when the document holds one (the route looks the address up by it), else the name whatever its
 * capitals or end spaces. Two documents may share an e-mail only when this is the same for both, so a linked one and one known by name only don't.
 */
export function partyKeyOf(name: unknown, id?: unknown): string {
  return id ? `id:${String(id).toLowerCase()}` : nameKey(name);
}

/** How to put it right. An order that became a job and a note that was sent out can't be edited, so it says what to do then too. */
export const CORRECT_THE_CUSTOMER = "Correct the customer first: press Edit, pick the right one and save. If it can't be edited any more, download its PDF and send it from your own mailbox.";

/** "made out to X but linked to Y" when the document's own name isn't the linked record's by the rule the import links by (sameCustomerName), or null. */
export const namedElsewhere = (name: unknown, linkedName: string): string | null =>
  (sameCustomerName(name, linkedName) ? null : `made out to ${String(name ?? "").trim() || "nobody"} but linked to ${linkedName.trim()}`);

/**
 * Why a document linked to one record but made out to another can't be e-mailed, on its own or with others, or null. Its address is looked up by the link, so it would go to the
 * wrong one. The screens refuse it or leave it out by name with this; the server (the route for one, readMoreDocuments for several) by the same comparison. A link to no known record says nothing here.
 */
export function madeOutToAnother(name: unknown, id: string | null | undefined, records: ReadonlyArray<{ id?: string; name: string }>): string | null {
  const linked = id ? records.find((record) => record.id?.toLowerCase() === id.toLowerCase()) : undefined;
  const words = linked && namedElsewhere(name, linked.name);
  return words ? `It is ${words}. ${CORRECT_THE_CUSTOMER}` : null;
}

/**
 * The address a document made out to one customer but linked to another may still go to: its own, unless it is the linked record's too (a note made from
 * a job copies that one). "" when there is none.
 */
export function ownAddressOnly(own: unknown, linkedEmail: unknown): string {
  const [mine, theirs] = [own, linkedEmail].map((value) => String(value ?? "").trim().toLowerCase());
  return mine === theirs ? "" : mine;
}

/** Every more_* field that was sent, checked against the kind: undefined when there is none, "invalid" when one belongs to another kind. */
export function moreEntries<E>(kind: string, input: Partial<Record<MoreField, E[]>>): E[] | undefined | "invalid" {
  const own = canShareEmail(kind) ? MORE_FIELDS[kind] : null;
  const used = Object.values(MORE_FIELDS).filter((field) => input[field] !== undefined);
  if (!used.length) return undefined;
  return own && used.length === 1 && used[0] === own ? input[own] : "invalid";
}

export type MoreDocuments = { ok: true; rows: Row[] } | { ok: false; error: string; status: 400 | 404 | 409 };

/** Reads and checks the documents that go with the first. `first`: its row, already read and known to be the company's. */
export async function readMoreDocuments(db: Pick<SupabaseClient, "from">, input: {
  kind: MoreKind; table: string; columns: string; organizationId: string; firstId: string; first: Row; ids: string[];
}): Promise<MoreDocuments> {
  const rule = RULES[input.kind];
  const ids = input.ids.map((id) => id.toLowerCase());
  if (new Set([input.firstId.toLowerCase(), ...ids]).size !== ids.length + 1) return { ok: false, error: "Invalid request", status: 400 };
  const nameOf = (row: Row) => String(rule.numbers.map((column) => row[column]).find((value) => value != null && value !== "") ?? `One of these ${rule.many}`);
  const linkColumn = `${rule.party}_id`;
  const partyOf = (row: Row) => partyKeyOf(row[rule.party], row[linkColumn]);
  const linkedId = input.kind === "invoice" ? null : input.first[linkColumn];
  const firstBlocked = rule.blocked(input.first, nameOf(input.first));
  if (firstBlocked) return { ok: false, error: firstBlocked, status: 409 };
  const { data, error } = await db.from(input.table).select(input.columns).in("id", ids);
  const found = new Map(((data ?? []) as unknown as Row[]).map((row) => [String(row.id).toLowerCase(), row]));
  const rows: Row[] = [];
  for (const id of ids) {
    const row = found.get(id);
    if (error || !row || row.organization_id !== input.organizationId) return { ok: false, error: `One of these ${rule.many} couldn't be found, so nothing was sent. Close this box and try again.`, status: 404 };
    const blocked = rule.blocked(row, nameOf(row));
    if (blocked) return { ok: false, error: blocked, status: 409 };
    if (partyOf(row) !== partyOf(input.first)) return { ok: false, error: `${nameOf(row)} is for a different ${rule.party}, so nothing was sent. One e-mail goes to one ${rule.party}.`, status: 409 };
    // No name and no link: two of them aren't known to be for the same party. (Invoices keep their rule as it was.)
    if (input.kind !== "invoice" && !partyOf(row)) return { ok: false, error: `${nameOf(row)} has no ${rule.party} name, so nothing was sent.`, status: 409 };
    rows.push(row);
  }
  // Matched on a linked record, whatever their names say: the address comes from that record, so each must be made out to it.
  if (linkedId) {
    const linked = await db.from(`${rule.party}s`).select("id, name").eq("organization_id", input.organizationId).eq("id", String(linkedId)).limit(1);
    const record = ((linked.data ?? []) as Array<{ name?: unknown }>)[0];
    if (linked.error || !record) return { ok: false, error: `The ${rule.party} these ${rule.many} are linked to couldn't be checked, so nothing was sent. Close this box and try again.`, status: 409 };
    for (const row of [input.first, ...rows]) {
      const words = namedElsewhere(row[rule.party], String(record.name ?? ""));
      if (words) return { ok: false, error: `${nameOf(row)} is ${words}, so nothing was sent. ${CORRECT_THE_CUSTOMER}`, status: 409 };
    }
  }
  return { ok: true, rows };
}
