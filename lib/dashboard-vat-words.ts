/**
 * BOUNDARY (module 7, Dashboard): the words that say whether an invoice amount on the Dashboard has VAT in it. Words only.
 * Inputs: whether the company is VAT registered (lib/vat companyVat), or one invoice's own stored vat and vat_enabled.
 * Outputs: a few plain words to put after the amount, or "" when there is nothing to say.
 * Must not change: no reads, no sums, no figure is altered here; a company that is not VAT registered is never told a total includes VAT.
 *
 * invoices.total is lines + carriage + VAT, so what is owed (total less paid and credited) and what is received have VAT in them. An
 * invoice with "Add VAT" off, or only exempt or 0% lines, adds none, and a total can mix both kinds: hence "where charged".
 */
import { toPence } from "@/lib/money";

/** After a total of what is owed or received over many invoices. */
export const VAT_IN_TOTAL = "inc VAT where charged";

export function totalVatWords(vatRegistered: boolean): string {
  return vatRegistered ? VAT_IN_TOTAL : "";
}

/**
 * After one invoice's amount, from that invoice's own VAT. "no VAT recorded": VAT is switched on but the stored VAT is nothing (0% or
 * exempt lines, or an import that gave only a total), so whether the amount has VAT in it can't be claimed either way.
 */
export function invoiceVatWords(invoice: { vat?: unknown; vat_enabled?: unknown }): "inc VAT" | "no VAT" | "no VAT recorded" {
  if (toPence(Number(invoice.vat) || 0) > 0) return "inc VAT";
  return invoice.vat_enabled === false ? "no VAT" : "no VAT recorded";
}
