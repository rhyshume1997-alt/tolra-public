"use client";

/**
 * BOUNDARY (module 3, Sales Orders): the question asked before sales orders are marked as despatched, or one is put back to open.
 * Inputs: the orders as they were when the question was opened (ticks changed behind it don't matter), and how many ticked ones were left out.
 * Output: onConfirm, once a person presses the named button. Nothing is saved here (lib/sales-orders/despatch-status.ts does that).
 * Must not change: the question says what the press does and doesn't do; Cancel does nothing.
 */
import { ConfirmDialog } from "@/components/confirm-dialog";
import { despatchTitle, refsWords } from "@/lib/sales-orders/despatch-status";
import type { SalesOrder } from "@/lib/sales-orders/sales-order-row";

export type OrderStatusAsk = { to: "despatched" | "open"; orders: SalesOrder[]; leftOut: number };

export function OrderStatusQuestion({ ask, saving, onConfirm, onCancel }: { ask: OrderStatusAsk | null; saving: boolean; onConfirm: (ask: OrderStatusAsk) => void; onCancel: () => void }) {
  if (!ask) return null;
  const refs = ask.orders.map((order) => order.ref);
  const back = ask.to === "open";
  return (
    <ConfirmDialog
      open
      title={back ? `Put ${refs[0]} back to open?` : despatchTitle(refs)}
      description={back
        ? "The order goes back to the Open list and can have a delivery note made from it again. Any delivery notes and invoices already made stay as they are."
        : (
          <div className="space-y-2">
            {refs.length > 1 ? <p>{refsWords(refs)}</p> : null}
            {ask.leftOut ? <p>Left out: {ask.leftOut} already converted, despatched or closed.</p> : null}
            <p>This only changes the order&apos;s status. It doesn&apos;t make a delivery note, a job or an invoice, and nothing is emailed. You can put it back to open afterwards.</p>
          </div>
        )}
      confirmLabel={back ? "Put back to open" : "Mark despatched"}
      busy={saving}
      onConfirm={() => onConfirm(ask)}
      onCancel={onCancel}
    />
  );
}
