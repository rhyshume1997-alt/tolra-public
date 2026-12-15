"use client";

/**
 * Inputs: active quote dialog states (revise confirmation, customer PO editor, accept/reject decision) and callbacks.
 * Outputs: modal dialog components and shared dialog state types for Quotes workflow actions.
 * Must not change: human confirmation wording, `data-testid="accept-lines"`, `accept-lines-total`, `accept-lines-block`, and `CUSTOMER_PO_LABEL`.
 */
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { SelectBox } from "@/components/ui/select-box";
import { CUSTOMER_PO_LABEL } from "@/lib/customer-po";
import { documentTotals } from "@/lib/money";
import type { ExpiredQuoteAction, ExpiredQuoteCheck } from "@/lib/quote-expiry";
import { lineReference } from "@/lib/quote-versions";
import { type QuoteItem, type QuoteRow, formatQuoteCurrency as currency } from "@/lib/quotes/quote-model";

export type SendQuoteAskState = { quote: QuoteRow; email: string | null; validUntil: string | null };
export type ExpiredQuoteAskState = { quote: QuoteRow; action: ExpiredQuoteAction; check: ExpiredQuoteCheck; po?: string | null };
export type QuoteDecisionState = { quote: QuoteRow; outcome: "accepted" | "rejected" };

export function ReviseQuoteConfirmDialog({
  quote,
  saving,
  onClose,
  onConfirm,
}: {
  quote: QuoteRow | null;
  saving: boolean;
  onClose: () => void;
  onConfirm: (quote: QuoteRow) => void;
}) {
  return (
    <Dialog open={Boolean(quote)} onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{quote ? `Revise ${quote.ref} as v${quote.version + 1}?` : ""}</DialogTitle>
          <DialogDescription>
            A new draft is made from it with the same quote number and the next version. {quote?.ref} is kept as it was sent, read only,
            and can no longer be accepted: only the latest version can. Change the draft, then send it.
          </DialogDescription>
        </DialogHeader>
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button className="bg-brand text-brand-ink hover:bg-brand-hover" disabled={saving} onClick={() => quote && onConfirm(quote)}>
            {saving ? "Saving…" : "Revise"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function QuoteCustomerPoDialog({
  quote,
  poDraft,
  saving,
  onPoDraftChange,
  onClose,
  onSubmit,
}: {
  quote: QuoteRow | null;
  poDraft: string;
  saving: boolean;
  onPoDraftChange: (value: string) => void;
  onClose: () => void;
  onSubmit: () => void;
}) {
  return (
    <Dialog open={Boolean(quote)} onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{quote?.customerPo ? "Change" : "Add"} the customer PO on {quote?.ref}</DialogTitle>
          <DialogDescription>The customer&apos;s order number, shown beside the quote number. If the quote is accepted, its job (until it is finished) and its draft invoice get it too; an invoice already issued keeps the PO it was issued with.</DialogDescription>
        </DialogHeader>
        <form className="grid gap-3" onSubmit={(event) => { event.preventDefault(); onSubmit(); }}>
          <Input aria-label={CUSTOMER_PO_LABEL} placeholder="Customer order number (their PO)" maxLength={100} value={poDraft} onChange={(event) => onPoDraftChange(event.target.value)} />
          <Button type="submit" disabled={saving || (!poDraft.trim() && quote?.rawStatus !== "draft")} className="bg-brand text-brand-ink hover:bg-brand-hover">{saving ? "Saving…" : "Save customer PO"}</Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function QuoteDecisionDialog({
  decision,
  decisionPo,
  decisionDue,
  decisionUnticked,
  viewItems,
  has068,
  salesOrdersOn,
  acceptedLinesBlock,
  saving,
  onPoChange,
  onDueChange,
  onToggleLine,
  onClose,
  onConfirm,
}: {
  decision: QuoteDecisionState | null;
  decisionPo: string;
  decisionDue: string;
  decisionUnticked: Set<string>;
  viewItems: QuoteItem[];
  has068: boolean;
  salesOrdersOn: boolean;
  acceptedLinesBlock: string | null;
  saving: boolean;
  onPoChange: (value: string) => void;
  onDueChange: (value: string) => void;
  onToggleLine: (lineId: string, checked: boolean) => void;
  onClose: () => void;
  onConfirm: (quote: QuoteRow, outcome: "accepted" | "rejected") => void;
}) {
  return (
    <Dialog open={Boolean(decision)} onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Mark {decision?.quote.ref} as {decision?.outcome}?</DialogTitle>
          <DialogDescription>
            {decision?.outcome === "accepted"
              ? "Record that the customer accepted this quote. Its job is made now if your company makes jobs automatically. This can't be undone."
              : "Record that the customer turned this quote down. This can't be undone."}
          </DialogDescription>
        </DialogHeader>
        {decision?.outcome === "accepted" ? (
          <label className="grid gap-1 text-xs text-slate-500">Customer PO (optional)
            <Input value={decisionPo} maxLength={100} placeholder="Customer order number (their PO)" onChange={(event) => onPoChange(event.target.value)} />
            <span>Not received yet? Leave it empty and add it on the quote when it arrives: it reaches the job and its draft invoice too.</span>
          </label>
        ) : null}
        {decision?.outcome === "accepted" ? (
          <label className="grid gap-1 text-xs text-slate-500">Due date (optional)
            <Input type="date" aria-label="Due date" value={decisionDue} className="h-11" onChange={(event) => onDueChange(event.target.value)} />
            <span>When the customer wants it by. It becomes the job&apos;s due date.</span>
          </label>
        ) : null}
        {has068 && decision?.outcome === "accepted" && viewItems.filter((item) => item.id).length > 1 ? (
          <fieldset className="grid gap-2 text-sm" data-testid="accept-lines">
            <legend className="mb-1 text-xs text-slate-500">Lines the customer ordered. Untick any their PO doesn&apos;t cover: only ticked lines go on the {salesOrdersOn ? "sales order" : "order"}, job and invoice.</legend>
            {viewItems.map((item) => item.id ? (
              <label key={item.id} className="flex items-start gap-2 pointer-coarse:min-h-11">
                <SelectBox aria-label={`Ordered: ${item.description}`} checked={!decisionUnticked.has(item.id)} onChange={(event) => onToggleLine(item.id!, event.target.checked)} />
                <span className="min-w-0 flex-1"><span className="block truncate">{item.description}</span>{lineReference(item) ? <span className="block text-xs text-slate-500">{lineReference(item)}</span> : null}</span>
                <span className="tabular-nums">{currency(documentTotals([{ quantity: item.quantity, unitPrice: item.unitPrice, vatPct: 0 }]).subtotal)}</span>
              </label>
            ) : null)}
            <p className="text-right text-xs text-slate-600" data-testid="accept-lines-total">
              Ordered: {currency(documentTotals(viewItems.filter((item) => item.id && !decisionUnticked.has(item.id)).map((item) => ({ quantity: item.quantity, unitPrice: item.unitPrice, vatPct: 0 }))).subtotal)} ex VAT
              {decisionUnticked.size ? ` (${viewItems.filter((item) => item.id).length - decisionUnticked.size} of ${viewItems.filter((item) => item.id).length} lines)` : ""}
            </p>
          </fieldset>
        ) : null}
        {decision?.outcome === "accepted" && acceptedLinesBlock ? <p id="accept-lines-block" role="alert" className="text-sm text-red-700">{acceptedLinesBlock}</p> : null}
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button className="bg-brand text-brand-ink hover:bg-brand-hover" disabled={saving || Boolean(decision?.outcome === "accepted" && acceptedLinesBlock)} aria-describedby={decision?.outcome === "accepted" && acceptedLinesBlock ? "accept-lines-block" : undefined} onClick={() => decision && onConfirm(decision.quote, decision.outcome)}>
            {saving ? "Saving…" : decision?.outcome === "accepted" ? "Confirm Accepted" : "Confirm Rejected"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
