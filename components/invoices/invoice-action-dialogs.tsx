"use client";

/**
 * Inputs: active dialog invoice/payment targets, form field state, and action callbacks.
 * Outputs: modal dialogs for issuing invoices, recording single/bulk payments, confirming payments complete, and reversing payments.
 * Must not change: human confirmation wording, AiFinanceCheckPanel mount on issue, and required reversal/confirmation note validation.
 */
import { AiFinanceCheckPanel } from "@/components/ai-finance-check-panel";
import { RemittanceAmountHint } from "@/components/invoices/invoice-remittance-suggestion";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { fmtDate, nowIso } from "@/lib/dates";
import { type InvoiceRow, formatInvoiceCurrency as currency } from "@/lib/invoices/invoice-model";
import { fromPence, toPence } from "@/lib/money";
import { type InvoicePayment, PAYMENT_METHODS } from "@/lib/payments";
import { balanceDue } from "@/lib/receivables";

export function IssueInvoiceDialog({
  invoice,
  thenSend,
  providerConnected,
  saving,
  onClose,
  onConfirm,
}: {
  invoice: InvoiceRow | null;
  thenSend: boolean;
  providerConnected: boolean | null;
  saving: boolean;
  onClose: () => void;
  onConfirm: (invoice: InvoiceRow, thenSend: boolean) => void;
}) {
  return (
    <Dialog open={Boolean(invoice)} onOpenChange={(nextOpen) => !nextOpen && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Issue this invoice to {invoice?.customer}?</DialogTitle>
          <DialogDescription>
            It gets the next invoice number and its contents are fixed. From then on it counts as money owed, whether or not it has been e-mailed. This can&apos;t be undone.
            {thenSend ? (providerConnected ? " The send box opens straight after with the PDF attached: nothing goes until you click Send." : " The e-mail and PDF open straight after; you then confirm it has gone.") : ""}
          </DialogDescription>
        </DialogHeader>
        <AiFinanceCheckPanel kind="invoice" id={invoice?.id} />
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button className="bg-brand text-brand-ink hover:bg-brand-hover" disabled={saving} onClick={() => invoice && onConfirm(invoice, thenSend)}>
            {saving ? "Issuing\u2026" : thenSend ? "Issue & send" : "Issue Invoice"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function RecordPaymentDialog({
  invoice,
  today,
  payAmount,
  payDate,
  payMethod,
  payReference,
  payError,
  payUncertain,
  saving,
  onClose,
  onAmountChange,
  onDateChange,
  onMethodChange,
  onReferenceChange,
  onPayFullBalance,
  onSubmit,
}: {
  invoice: InvoiceRow | null;
  today: string;
  payAmount: string;
  payDate: string;
  payMethod: string;
  payReference: string;
  payError: string | null;
  payUncertain: boolean;
  saving: boolean;
  onClose: () => void;
  onAmountChange: (value: string) => void;
  onDateChange: (value: string) => void;
  onMethodChange: (value: string) => void;
  onReferenceChange: (value: string) => void;
  onPayFullBalance: (fullAmount: string) => void;
  onSubmit: () => void;
}) {
  return (
    <Dialog open={Boolean(invoice)} onOpenChange={(nextOpen) => !nextOpen && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Record a payment on {invoice?.reference}</DialogTitle>
          <DialogDescription>
            {invoice ? `Invoice total ${currency(invoice.amount)}${invoice.amountPaid > 0 ? `, ${currency(invoice.amountPaid)} already received` : ""}. Balance due ${currency(balanceDue(invoice.amount, invoice.amountPaid, invoice.credited, invoice.refunded))}. The amount starts as the full balance: change it for a part payment.` : ""}
          </DialogDescription>
        </DialogHeader>
        <form className="grid gap-3" onSubmit={(event) => { event.preventDefault(); onSubmit(); }}>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="grid gap-1 text-xs text-slate-500">Amount received (£)<Input name="payment_amount" type="number" step="0.01" min="0.01" inputMode="decimal" required value={payAmount} onChange={(event) => onAmountChange(event.target.value)} /></label>
            <label className="grid gap-1 text-xs text-slate-500">Date received<Input name="payment_date" type="date" required max={today} value={payDate} onChange={(event) => onDateChange(event.target.value)} /></label>
            <label className="grid gap-1 text-xs text-slate-500">Method<select name="payment_method" value={payMethod} onChange={(event) => onMethodChange(event.target.value)} className="h-9 rounded-lg border border-slate-300 px-3 text-sm text-slate-950">{PAYMENT_METHODS.map((method) => <option key={method} value={method}>{method === "BACS" ? "BACS" : method[0].toUpperCase() + method.slice(1)}</option>)}</select></label>
            <label className="grid gap-1 text-xs text-slate-500">Reference (optional)<Input name="payment_reference" maxLength={100} placeholder="Cheque no. or bank reference" value={payReference} onChange={(event) => onReferenceChange(event.target.value)} /></label>
          </div>
          <RemittanceAmountHint invoiceId={invoice?.id} />
          {payError ? <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{payError}</p> : null}
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="button" variant="outline" onClick={() => { if (!invoice) return; onPayFullBalance(balanceDue(invoice.amount, invoice.amountPaid, invoice.credited, invoice.refunded).toFixed(2)); }}>Pay balance in full</Button>
            <Button type="submit" className="bg-green-600 text-white hover:bg-green-700" disabled={saving}>{saving ? "Saving…" : payUncertain ? "Check and save" : "Save payment"}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function BulkPayInFullDialog({
  invoices,
  saving,
  onClose,
  onConfirm,
}: {
  invoices: InvoiceRow[] | null;
  saving: boolean;
  onClose: () => void;
  onConfirm: (refs: string[]) => void;
}) {
  return (
    <Dialog open={Boolean(invoices)} onOpenChange={(nextOpen) => !nextOpen && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Record {invoices?.length ?? 0} invoice{invoices?.length === 1 ? "" : "s"} as paid in full?</DialogTitle>
          <DialogDescription>
            Records one payment on each, for its whole balance, dated today ({fmtDate(nowIso())}): {currency(fromPence((invoices ?? []).reduce((sum, invoice) => sum + toPence(balanceDue(invoice.amount, invoice.amountPaid, invoice.credited, invoice.refunded)), 0)))} received in total. For a part payment, use Record payment on that invoice.
          </DialogDescription>
        </DialogHeader>
        <ul className="max-h-48 space-y-1 overflow-y-auto text-sm" aria-label="Invoices to pay in full">
          {(invoices ?? []).map((invoice) => <li key={invoice.reference} className="flex justify-between gap-3"><span className="font-mono">{invoice.reference}</span><span>{invoice.customer}</span><span>{currency(balanceDue(invoice.amount, invoice.amountPaid, invoice.credited, invoice.refunded))}</span></li>)}
        </ul>
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button className="bg-green-600 text-white hover:bg-green-700" disabled={saving} onClick={() => onConfirm((invoices ?? []).map((invoice) => invoice.reference))}>
            {saving ? "Saving…" : `Confirm ${invoices?.length ?? 0} Paid in Full`}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function ConfirmPaymentsCompleteDialog({
  invoice,
  note,
  saving,
  onNoteChange,
  onClose,
  onConfirm,
}: {
  invoice: InvoiceRow | null;
  note: string;
  saving: boolean;
  onNoteChange: (value: string) => void;
  onClose: () => void;
  onConfirm: () => void;
}) {
  return (
    <Dialog open={Boolean(invoice)} onOpenChange={(nextOpen) => !nextOpen && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Confirm payments complete on {invoice?.reference}?</DialogTitle>
          <DialogDescription>
            {invoice ? `You are saying the payments recorded on this invoice (${currency(invoice.amountPaid)} so far) are all that has been received, so ${currency(balanceDue(invoice.amount, invoice.amountPaid, invoice.credited, invoice.refunded))} is still owed. It then counts as money owed and can be chased. This is recorded in the audit log with your note.` : ""}
          </DialogDescription>
        </DialogHeader>
        <label className="grid gap-1 text-xs text-slate-500">Note (required)<Textarea name="confirm_note" rows={3} maxLength={500} value={note} onChange={(event) => onNoteChange(event.target.value)} placeholder="For example: checked against the bank statement" /></label>
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button className="bg-brand text-brand-ink hover:bg-brand-hover" disabled={saving || !note.trim()} onClick={onConfirm}>{saving ? "Saving…" : "Confirm payments complete"}</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function ReversePaymentDialog({
  payment,
  reason,
  tried,
  saving,
  onReasonChange,
  onClose,
  onConfirm,
}: {
  payment: InvoicePayment | null;
  reason: string;
  tried: boolean;
  saving: boolean;
  onReasonChange: (value: string) => void;
  onClose: () => void;
  onConfirm: () => void;
}) {
  return (
    <Dialog open={Boolean(payment)} onOpenChange={(nextOpen) => !nextOpen && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Reverse this payment?</DialogTitle>
          <DialogDescription>
            {payment ? `${currency(payment.amount)} received ${fmtDate(payment.paidOn)}${payment.method ? ` by ${payment.method}` : ""}. The payment stays in the history, struck through with your reason, and the invoice balance goes back up. This can't be undone; if it was a mistake, record the payment again.` : ""}
          </DialogDescription>
        </DialogHeader>
        <label className="grid gap-1 text-xs text-slate-500">Reason (required)<Textarea name="reverse_reason" rows={3} maxLength={500} value={reason} onChange={(event) => onReasonChange(event.target.value)} placeholder="For example: cheque bounced" aria-invalid={tried && !reason.trim()} /></label>
        {tried && !reason.trim() ? <p role="alert" className="text-sm text-red-700">Give a reason (at least 1 character).</p> : null}
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button className="bg-red-600 text-white hover:bg-red-700" disabled={saving} onClick={onConfirm}>{saving ? "Saving…" : "Reverse payment"}</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
