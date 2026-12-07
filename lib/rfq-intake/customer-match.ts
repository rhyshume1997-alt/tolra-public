/**
 * Which saved customer an RFQ is from (plan "email to invoice", PR 3). Pure: no database, no network.
 * INPUTS: the company's saved customers (archived ones already left out) and the RFQ's sender e-mail and name.
 * OUTPUTS: one of
 *   - "email": exactly one customer holds that address: used as the quote's customer, shown "(matched by email)";
 *   - "name": no address match, but exactly one customer has the RFQ's name (what the quote builder already used);
 *   - "suggest": a SUGGESTION only, never used until a person clicks Use: several customers hold the address, several customers have
 *     the RFQ's name, or customers hold an address at the sender's own company domain (never a shared mail domain such as gmail.com);
 *   - "none": no match: the screen offers Create customer.
 * MUST NOT CHANGE: a domain match is never used without a click; shared mail domains never suggest anyone; nothing is written here.
 */
import { type CustomerRecord } from "@/lib/customers";
import { emailList, senderMatches } from "@/lib/po-capture";

export const MAX_SUGGESTIONS = 3;

export type CustomerMatch =
  | { kind: "email"; customer: CustomerRecord }
  | { kind: "name"; customer: CustomerRecord }
  | { kind: "suggest"; reason: "email" | "name" | "domain"; domain: string; customers: CustomerRecord[] }
  | { kind: "none" };

const byName = (a: CustomerRecord, b: CustomerRecord) => a.name.localeCompare(b.name, "en-GB", { sensitivity: "base" });

/**
 * The address and shared-mail-domain rules are lib/po-capture's (senderMatches, emailList: the same ones the customer PO suggestions use),
 * so the two never disagree about who an e-mail is from.
 */
export function matchRfqCustomer(customers: CustomerRecord[], rfq: { email: string; customer: string }): CustomerMatch {
  const sender = emailList(rfq.email)[0] ?? "";
  const domain = sender.split("@")[1] ?? "";
  const how = (customer: CustomerRecord) => (sender ? senderMatches(sender, [customer.email]) : null);
  const exact = customers.filter((customer) => how(customer) === "address").sort(byName);
  if (exact.length === 1) return { kind: "email", customer: exact[0] };
  if (exact.length > 1) return { kind: "suggest", reason: "email", domain, customers: exact.slice(0, MAX_SUGGESTIONS) };
  // The same fold as lib/customers findCustomer; two customers with one name are a choice, never the first one (Codex #768).
  const wanted = rfq.customer.trim().toLowerCase();
  const named = wanted ? customers.filter((customer) => customer.name.trim().toLowerCase() === wanted) : [];
  if (named.length === 1) return { kind: "name", customer: named[0] };
  if (named.length > 1) return { kind: "suggest", reason: "name", domain, customers: named.slice(0, MAX_SUGGESTIONS) };
  const sameCompany = customers.filter((customer) => how(customer) === "domain").sort(byName);
  if (sameCompany.length) return { kind: "suggest", reason: "domain", domain, customers: sameCompany.slice(0, MAX_SUGGESTIONS) };
  return { kind: "none" };
}

/** What tells two customers of one name apart: their e-mail, else a postcode, else the first line of their address. */
export function customerDetail(customer: CustomerRecord): string {
  const email = customer.email.trim();
  if (email) return email;
  const address = (customer.address ?? "").trim();
  const postcode = /\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b/i.exec(address)?.[0];
  return postcode ?? address.split(/\r?\n|,\s*/)[0]?.trim() ?? "";
}

export type SuggestionChoice = { key: string; name: string; detail: string; pick: boolean };

/**
 * The suggestions as the card shows them. The quote holds its customer as a NAME, so a customer whose name another suggestion shares can't
 * be chosen by a click (it would pass the same name): those are listed with their e-mail or postcode and picked in the quote instead
 * (review of #768).
 */
export function suggestionChoices(customers: CustomerRecord[]): SuggestionChoice[] {
  const fold = (name: string) => name.trim().toLowerCase();
  const counts = new Map<string, number>();
  for (const customer of customers) counts.set(fold(customer.name), (counts.get(fold(customer.name)) ?? 0) + 1);
  return customers.map((customer, i) => ({ key: customer.id ?? `${customer.name}-${i}`, name: customer.name, detail: customerDetail(customer), pick: counts.get(fold(customer.name)) === 1 }));
}

/** The customer the quote opens with: one a person chose, else a used match's name, else the RFQ's own customer name (today's behaviour). */
export function quoteCustomerName(match: CustomerMatch, chosen: string | null | undefined, rfqCustomer: string): string {
  if (chosen) return chosen;
  return match.kind === "email" || match.kind === "name" ? match.customer.name : rfqCustomer;
}

/** RFQ page > Quote: /quotes?rfq=<id>, with &customer=<name> when the quote should open with a different customer than the RFQ's name. */
export function rfqQuoteHref(rfqId: string, customerName: string | null, rfqCustomer: string): string {
  const base = `/quotes?rfq=${encodeURIComponent(rfqId)}`;
  return customerName && customerName.trim() && customerName.trim() !== rfqCustomer.trim() ? `${base}&customer=${encodeURIComponent(customerName.trim())}` : base;
}
