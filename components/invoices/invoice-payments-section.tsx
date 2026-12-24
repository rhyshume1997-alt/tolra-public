"use client";

/**
 * Inputs: currently viewed non-draft invoice, loaded invoices list, payment rows, member name map, and payment/reversal callbacks.
 * Outputs: the Payments section rendered inside the Invoice Details dialog. A paid invoice offers "Record extra payment" once the database can keep it (p207).
 * Must not change: `data-testid="payment-row"`, admin-only Reverse button on non-reversed recorded payments, and remittance suggestion mount.
 */
import { useEffect, useState } from "react";

import { InvoiceRemittanceSuggestion } from "@/components/invoices/invoice-remittance-suggestion";
import { Button } from "@/components/ui/button";
import { fmtDate } from "@/lib/dates";
import { databaseHas207 } from "@/lib/db-features";
import { type InvoiceRow, formatInvoiceCurrency as currency } from "@/lib/invoices/invoice-model";
import { takesExtra } from "@/lib/invoices/record-payment";
import { type InvoicePayment, netPaid, paymentsEmptyText } from "@/lib/payments";

export function InvoicePaymentsSection({
  invoice,
  invoices,
  payments,
  paymentsLoaded,
  paymentsError,
  memberNames,
  isAdmin,
  saving,
  onOpenPayment,
  onReverse,
}: {
  invoice: InvoiceRow;
  invoices: InvoiceRow[];
  payments: InvoicePayment[];
  paymentsLoaded: boolean;
  paymentsError: string | null;
  memberNames: Map<string, string>;
  isAdmin: boolean;
  saving: boolean;
  onOpenPayment: (invoice: InvoiceRow) => void;
  onReverse: (payment: InvoicePayment) => void;
}) {
  const paidUp = takesExtra(invoice);
  const [canTakeExtra, setCanTakeExtra] = useState(false);
  useEffect(() => {
    if (!paidUp) return;
    let active = true;
    void databaseHas207().then((yes) => { if (active) setCanTakeExtra(yes); });
    return () => { active = false; };
  }, [paidUp]);
  return (
    <section aria-label="Payments" className="space-y-2">
      <InvoiceRemittanceSuggestion invoice={invoice} invoices={invoices} onRecord={onOpenPayment} disabled={saving} />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-slate-950">Payments</h3>
        {invoice.status === "overdue" || invoice.status === "outstanding" ? <Button size="sm" className="bg-green-600 text-white hover:bg-green-700" disabled={saving} onClick={() => onOpenPayment(invoice)}>Record payment</Button> : null}
        {paidUp && canTakeExtra ? <Button size="sm" variant="outline" disabled={saving} onClick={() => onOpenPayment(invoice)}>Record extra payment</Button> : null}
      </div>
      {paymentsError ? <p role="alert" className="text-sm text-red-700">{paymentsError}</p> : null}
      {payments.filter((payment) => !payment.reversesPaymentId).length ? (
        <ul className="divide-y rounded-lg border text-sm" aria-label="Payment history">
          {payments.filter((payment) => !payment.reversesPaymentId).map((payment) => {
            const reversal = payments.find((other) => other.reversesPaymentId === payment.id);
            const who = payment.createdBy ? memberNames.get(payment.createdBy) : "";
            return (
              <li key={payment.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 p-3" data-testid="payment-row">
                <span className={`flex flex-wrap items-center gap-x-4 gap-y-1 ${reversal ? "text-slate-400 line-through" : "text-slate-950"}`}>
                  <span className="w-24">{payment.paidOn ? fmtDate(payment.paidOn) : "Date not recorded"}</span>
                  <span className="w-24 font-semibold">{currency(payment.amount)}</span>
                  <span>{payment.method || (payment.source === "legacy" ? "Carried over" : "")}</span>
                  <span>{payment.reference}</span>
                  {who ? <span>{who}</span> : null}
                </span>
                {reversal ? <span className="text-xs text-red-700">Reversed {fmtDate(reversal.paidOn)}: {reversal.voidReason}</span> : null}
                {isAdmin && !reversal && payment.source === "recorded" ? <Button variant="outline" size="sm" className="ml-auto" disabled={saving} onClick={() => onReverse(payment)}>Reverse</Button> : null}
              </li>
            );
          })}
        </ul>
      ) : paymentsError ? null : <p className="text-sm text-slate-500">{paymentsEmptyText({ loaded: paymentsLoaded, status: invoice.status, amountPaid: invoice.amountPaid })}</p>}
      {invoice.credited > 0 ? <p className="text-sm text-slate-600">Credits applied {currency(invoice.credited)}, balance due {currency(invoice.balance)}.</p> : null}
      {payments.length ? <p className="text-sm text-slate-600">Received so far {currency(netPaid(payments))}{invoice.balance > 0 ? `, balance due ${currency(invoice.balance)}` : ""}.</p> : null}
    </section>
  );
}
