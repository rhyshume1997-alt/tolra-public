/**
 * BOUNDARY (shared by Sales Orders, module 3, and Delivery notes, module 4): the link from a sales order or delivery note to its customer record.
 * Inputs: the document's own customer name, link and (a note's) own address, and the company's customer records (read through the person's own session).
 * Outputs: why it can't be e-mailed on its own because of that link, and what its link and address become when it is saved again from Edit.
 * Must not change: what counts as another customer is madeOutToAnother (lib/email/more-documents.ts), the server's own; a document with no link stays
 * without one; a link is left alone while the document is still made out to its record, else it is set only to the one record with that name, and is
 * cleared when there is none or there are two; a note never keeps an address of a customer it is no longer for; nothing is saved here.
 */
import { madeOutTo, sameCustomerName } from "@/lib/customer-name";
import { type CustomerRecord, fetchCustomers } from "@/lib/customers";
import { exactNamesakes, madeOutToAnother, ownAddressOnly } from "@/lib/email/more-documents";
import { nameKey } from "@/lib/list-lookup";
import { supabase } from "@/lib/supabase";
import { ValidationError } from "@/lib/validation/schemas";

type Customers = ReadonlyArray<Pick<CustomerRecord, "id" | "name">>;

/**
 * Why this document would go to another customer than it is made out to, or null. `own`: the address the document itself holds, which it may still go to
 * unless it is the linked record's too. Throws when the linked record, or another with exactly the document's name, can't be read.
 */
export async function linkedToAnother(document: { ref: string; customer: string; customerId?: string }, own = ""): Promise<string | null> {
  if (!document.customerId || !supabase) return null;
  const { data, error } = await supabase.from("customers").select("id, name, email, organization_id").eq("id", document.customerId).limit(1);
  const linked = ((data ?? []) as Array<{ id: string; name: string; email?: string | null; organization_id: string }>)[0];
  if (!error && !linked) return null;
  const namesakes = error ? null : await exactNamesakes(supabase, { table: "customers", organizationId: linked.organization_id, linkedName: linked.name, names: [document.customer] });
  if (!namesakes) throw new ValidationError("The customer couldn't be checked, so nothing was opened. Try again.");
  const reason = madeOutToAnother(document.customer, document.customerId, [linked, ...namesakes]);
  return reason && !ownAddressOnly(own, linked.email) ? `${document.ref}: ${reason}` : null;
}

/**
 * The link a document gets with this name: undefined to leave it as it is, null to clear it. `before`: the name it had. Pure.
 * The exact name goes first, so picking one of two records the import's rule calls the same ("Acme Ltd" and "Acme Limited") moves the link to that one,
 * and so does saving a document that has the one's exact name but is linked to the other, with its name untouched.
 */
export function linkForName(name: string, customerId: string | undefined, customers: Customers, before?: string): string | null | undefined {
  if (!customerId) return undefined;
  const linked = customers.find((customer) => customer.id === customerId);
  if (linked && before !== undefined && nameKey(before) === nameKey(name) && madeOutTo(name, linked.name, customers)) return undefined;
  const exact = customers.filter((customer) => nameKey(customer.name) === nameKey(name));
  const same = exact.length ? exact : customers.filter((customer) => sameCustomerName(customer.name, name));
  if (linked && same.includes(linked)) return undefined;
  return same.length === 1 ? same[0].id ?? null : null;
}

type LinkChange = { columns: { customer_id?: string | null }; patch: { customerId?: string } };
const linkChange = (link: string | null | undefined): LinkChange =>
  (link === undefined ? { columns: {}, patch: {} } : { columns: { customer_id: link }, patch: { customerId: link ?? undefined } });

/** What Edit saves besides the name, for the database and for the row on screen. Throws, so nothing is saved, when the customers can't be read. */
export async function linkAfterEdit(name: string, customerId: string | undefined, before?: string): Promise<LinkChange> {
  return linkChange(customerId ? linkForName(name, customerId, await fetchCustomers(), before) : undefined);
}

/**
 * The same for a delivery note, which can also hold an address of its own (one made from a job holds a copy of its customer's). Edit has no box for that
 * address, so it is cleared when the note is moved to another customer (linked or not). When the name stays and only a wrong link comes off or moves, it
 * is kept only as a separate site address: the record left has an address and this isn't it. With no address there to compare it can't be told whose it
 * is, and the link and the name disagreed, so it is cleared.
 */
export async function noteAfterEdit(name: string, note: { customer: string; customerId?: string; email: string }): Promise<{
  columns: LinkChange["columns"] & { customer_email?: null }; patch: LinkChange["patch"] & { email?: string };
}> {
  const renamed = nameKey(note.customer) !== nameKey(name);
  const alike = sameCustomerName(note.customer, name);
  const customers = note.customerId || (renamed && alike) ? await fetchCustomers() : [];
  const link = linkForName(name, note.customerId, customers, note.customer);
  const { columns, patch } = linkChange(link);
  const left = link === undefined ? undefined : customers.find((customer) => customer.id === note.customerId);
  // With no link, "Acme Ltd" to "Acme Limited" is another customer only when the record it was made out to isn't the one it is made out to now.
  const otherRecord = () => customers.some((customer) => madeOutTo(note.customer, customer.name, customers) && !madeOutTo(name, customer.name, customers));
  const moved = renamed && (!alike || link !== undefined || (!note.customerId && otherRecord()));
  const separate = !note.email || Boolean(left?.email?.trim() && ownAddressOnly(note.email, left.email));
  if (!moved && (link === undefined || separate)) return { columns, patch };
  return { columns: { ...columns, customer_email: null }, patch: { ...patch, email: "" } };
}
