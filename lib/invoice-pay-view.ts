/**
 * BOUNDARY (Module: Invoices; Track D follow-up to #758): after a payment leaves an invoice fully paid, may the invoices page close
 * the invoice being viewed and switch the list to Paid?
 * Inputs: the invoice open on the page (or none) and the invoice just paid. Output: true when nothing is open or the open one is the
 * one just paid (today's behaviour), false when the person paid ANOTHER invoice from the open one (the remittance banner's "Record
 * payment on INV-0001?" while viewing INV-0003), so several can be recorded without leaving the invoice.
 * Also the words of the "payment saved" message (moved from the page unchanged, to keep it under its size ceiling).
 * Pure: no database, no state. Must not change: it only decides the view and the words; the payment itself is recorded exactly as
 * before.
 */
import { gbp } from "@/lib/money";

type Ref = { id?: string | null; reference: string };

/**
 * The message after a payment is saved: "INV-0001 paid in full - £350.00 received", "£100.00 recorded on INV-0001. Part paid: £250.00
 * still to pay.", or, when the save was found after an uncertain answer (`recovered`), that it had been saved.
 */
export function paymentSavedMessage(reference: string, r: { paid: boolean; recovered: boolean; amount: number; balance: number }): string {
  if (r.paid) return `${reference} paid in full${r.recovered ? "" : ` - ${gbp(r.amount, 2)} received`}`;
  return r.recovered
    ? `The payment on ${reference} had been saved. Part paid: ${gbp(r.balance, 2)} still to pay.`
    : `${gbp(r.amount, 2)} recorded on ${reference}. Part paid: ${gbp(r.balance, 2)} still to pay.`;
}

export function paidLeavesView(viewing: Ref | null | undefined, paid: Ref): boolean {
  if (!viewing) return true;
  return viewing.id && paid.id ? viewing.id === paid.id : viewing.reference === paid.reference;
}
