/**
 * BOUNDARY (shared by Sales Orders, module 3, and Delivery notes, module 4): the link from a sales order or delivery note to its customer record.
 * Inputs: the document's own customer name and link, and the company's customer records (read through the person's own session). Outputs: why it can't be
 * e-mailed on its own because of that link, and what its link becomes when its customer is saved again from Edit.
 * Must not change: the rule of what counts as another customer is madeOutToAnother (lib/email/more-documents.ts), the server's own; a document with no link
 * stays without one; a link is set only to the one record with that name, and is cleared when there is none or there are two; nothing is saved here.
 */
import { type CustomerRecord, fetchCustomers } from "@/lib/customers";
import { madeOutToAnother } from "@/lib/email/more-documents";
import { nameKey } from "@/lib/list-lookup";
import { supabase } from "@/lib/supabase";
import { ValidationError } from "@/lib/validation/schemas";

/** Why this document would go to another customer than it is made out to, or null. Throws when the linked record can't be read. */
export async function linkedToAnother(document: { ref: string; customer: string; customerId?: string }): Promise<string | null> {
  if (!document.customerId || !supabase) return null;
  const { data, error } = await supabase.from("customers").select("id, name").eq("id", document.customerId).limit(1);
  if (error) throw new ValidationError("The customer couldn't be checked, so nothing was opened. Try again.");
  const reason = madeOutToAnother(document.customer, document.customerId, (data ?? []) as Array<{ id: string; name: string }>);
  return reason && `${document.ref}: ${reason}`;
}

/** The link a document gets with this name: undefined to leave it as it is, null to clear it. Pure. */
export function linkForName(name: string, customerId: string | undefined, customers: ReadonlyArray<Pick<CustomerRecord, "id" | "name">>): string | null | undefined {
  if (!customerId) return undefined;
  const same = customers.filter((customer) => nameKey(customer.name) === nameKey(name));
  if (same.some((customer) => customer.id === customerId)) return undefined;
  return same.length === 1 ? same[0].id ?? null : null;
}

/** What Edit saves besides the name, for the database and for the row on screen. Throws, so nothing is saved, when the customers can't be read. */
export async function linkAfterEdit(name: string, customerId: string | undefined): Promise<{ columns: { customer_id?: string | null }; patch: { customerId?: string } }> {
  const link = customerId ? linkForName(name, customerId, await fetchCustomers()) : undefined;
  return link === undefined ? { columns: {}, patch: {} } : { columns: { customer_id: link }, patch: { customerId: link ?? undefined } };
}
