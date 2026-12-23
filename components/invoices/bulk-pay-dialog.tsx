"use client";

/**
 * BOUNDARY (module 4, Invoices): records the ticked invoices as paid in full, in two steps so that nothing is marked paid by accident: first the
 * invoices, what each owes and the date the money came in; then "Are you sure?" with how many, how much and that date.
 * Inputs: the invoices to pay, today (YYYY-MM-DD) and whether a save is running. Output: `onConfirm` with their references and the date received, only
 * after the second step.
 * Must not change: it saves nothing itself (the page records one payment on each); the date can't be in the future; the second step opens on "Go back",
 * and the second click of a double click never answers it or closes the box.
 */
import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { fmtDate } from "@/lib/dates";
import { type InvoiceRow, formatInvoiceCurrency as currency } from "@/lib/invoices/invoice-model";
import { fromPence, toPence } from "@/lib/money";
import { paymentDateProblem } from "@/lib/payments";
import { balanceDue } from "@/lib/receivables";

type Props = {
  invoices: InvoiceRow[];
  today: string;
  saving: boolean;
  onClose: () => void;
  onConfirm: (references: string[], paidOn: string) => void;
};

const owed = (invoice: InvoiceRow) => balanceDue(invoice.amount, invoice.amountPaid, invoice.credited, invoice.refunded);
const count = (invoices: InvoiceRow[]) => `${invoices.length} invoice${invoices.length === 1 ? "" : "s"}`;

export function BulkPayInFullDialog({ invoices, onClose, ...rest }: Omit<Props, "invoices"> & { invoices: InvoiceRow[] | null }) {
  return (
    <Dialog open={Boolean(invoices)} onOpenChange={(open) => !open && onClose()}>
      {/* A click beside the box never closes it: the second step is smaller, so the second click of a double click on Confirm falls outside it. */}
      <DialogContent onInteractOutside={(event) => event.preventDefault()}>{invoices ? <PayInFullSteps invoices={invoices} onClose={onClose} {...rest} /> : null}</DialogContent>
    </Dialog>
  );
}

/** Starts again at the first step, with today's date, every time the box is opened. */
function PayInFullSteps({ invoices, today, saving, onClose, onConfirm }: Props) {
  const [paidOn, setPaidOn] = useState(today);
  const [asking, setAsking] = useState(false);
  const [tried, setTried] = useState(false);
  const goBack = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (asking) goBack.current?.focus(); }, [asking]);

  const total = currency(fromPence(invoices.reduce((sum, invoice) => sum + toPence(owed(invoice)), 0)));
  const problem = paymentDateProblem(paidOn, today);

  if (asking) {
    return (
      <>
        <DialogHeader>
          <DialogTitle>Are you sure?</DialogTitle>
          <DialogDescription>
            This marks <strong className="text-ink">{count(invoices)}</strong> as paid: <strong className="text-ink">{total}</strong>, received on <strong className="text-ink">{fmtDate(paidOn)}</strong>. Nothing is saved until you press Yes.
          </DialogDescription>
        </DialogHeader>
        <div className="flex justify-end gap-2">
          <Button ref={goBack} variant="outline" onClick={(event) => { if (event.detail < 2) setAsking(false); }}>Go back</Button>
          <Button className="bg-green-600 text-white hover:bg-green-700" disabled={saving} onClick={(event) => { if (event.detail < 2) onConfirm(invoices.map((invoice) => invoice.reference), paidOn); }}>
            {`Yes, mark ${invoices.length} as paid`}
          </Button>
        </div>
      </>
    );
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>Record {count(invoices)} as paid in full?</DialogTitle>
        <DialogDescription>Records one payment on each, for all that is still owed: {total} received in total. For a part payment, use Record payment on that invoice.</DialogDescription>
      </DialogHeader>
      <ul className="max-h-48 overflow-y-auto text-sm" aria-label="Invoices to pay in full">
        {invoices.map((invoice) => (
          <li key={invoice.reference} className="grid grid-cols-[minmax(5rem,auto)_minmax(0,1fr)_auto] gap-3 py-0.5">
            <span className="font-mono">{invoice.reference}</span>
            <span className="truncate">{invoice.customer}</span>
            <span className="tabular-nums">{currency(owed(invoice))}</span>
          </li>
        ))}
      </ul>
      <label className="grid w-fit gap-1 text-xs text-slate-500">
        Date the money came in
        <Input name="bulk_payment_date" type="date" required max={today} value={paidOn} onChange={(event) => setPaidOn(event.target.value)} aria-invalid={tried && problem ? true : undefined} />
      </label>
      {tried && problem ? <p role="alert" className="text-sm text-red-700">{problem}</p> : null}
      <div className="flex justify-end gap-2">
        <Button variant="outline" onClick={onClose}>Cancel</Button>
        <Button className="bg-green-600 text-white hover:bg-green-700" disabled={saving} onClick={() => (problem ? setTried(true) : setAsking(true))}>
          {`Confirm ${invoices.length} Paid in Full`}
        </Button>
      </div>
    </>
  );
}
