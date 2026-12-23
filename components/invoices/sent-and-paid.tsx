/**
 * BOUNDARY (module 4, Invoices): the small dates under an invoice's status in the lists: when it was sent and, once it is paid, when the money came in.
 * Inputs: the invoice's own fields. Output: text only. Must not change: a date that isn't recorded is left out, never guessed.
 */
import { fmtDate } from "@/lib/dates";

export function SentAndPaid({ invoice }: { invoice: { status: string; sentAt?: string; paidAt?: string } }) {
  return (
    <>
      {invoice.sentAt ? <span className="block text-xs text-slate-500">Sent {fmtDate(invoice.sentAt)}</span> : null}
      {invoice.status === "paid" && invoice.paidAt ? <span className="block text-xs text-slate-500">Paid {fmtDate(invoice.paidAt)}</span> : null}
    </>
  );
}
