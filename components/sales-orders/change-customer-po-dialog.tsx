"use client";

/**
 * BOUNDARY (module 3, Sales Orders): the box that corrects a customer PO already saved on an order.
 * Inputs: the order (its present number fills the field) and whether a save is running. Output: onSave with the typed number, once a person presses Save.
 * Must not change: an empty or unchanged number can't be saved; it says where the old number stays. Nothing is saved here
 * (lib/sales-orders/change-customer-po.ts does that).
 */
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { linesHoldNumber } from "@/lib/sales-orders/change-customer-po";
import type { SalesOrder } from "@/lib/sales-orders/sales-order-row";
import { supabase } from "@/lib/supabase";

type Props = { saving: boolean; onSave: (order: SalesOrder, po: string) => void; onClose: () => void };

export function ChangeCustomerPoDialog({ order, ...rest }: Props & { order: SalesOrder | null }) {
  return order ? <ChangeBox key={order.id} order={order} {...rest} /> : null;
}

function ChangeBox({ order, saving, onSave, onClose }: Props & { order: SalesOrder }) {
  const old = order.customerPo ?? "";
  const [po, setPo] = useState(old);
  const [inLines, setInLines] = useState(false);
  const hasJob = Boolean(order.convertedJob);
  useEffect(() => {
    if (hasJob || !supabase || !order.id) return;
    let open = true;
    // When the lines can't be read, the warning is shown: better one too many than a wrong number missed.
    linesHoldNumber(supabase, order.id, old).catch(() => true).then((found) => { if (open) setInLines(found); });
    return () => { open = false; };
  }, [hasJob, old, order.id]);
  const typed = po.trim();
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Change customer PO on {order.ref}</DialogTitle>
          <DialogDescription>
            The order gets the new number{order.quoteId ? ", and so does its quote" : ""}. If its job isn&apos;t finished, the job gets it too, and so do draft invoices. Invoices already issued keep the old number.
          </DialogDescription>
        </DialogHeader>
        <form className="grid gap-3" onSubmit={(event) => { event.preventDefault(); if (typed && typed !== old) onSave(order, typed); }}>
          <label className="grid gap-1 text-xs text-slate-500">The customer&apos;s order number
            <Input maxLength={100} required value={po} onChange={(event) => setPo(event.target.value)} />
          </label>
          {hasJob || inLines ? (
            <p data-testid="old-po-in-text" className="text-sm text-amber-700">The old number may still show in the job&apos;s specification and in lines already on delivery notes or invoices. Change those by hand.</p>
          ) : null}
          <Button type="submit" disabled={saving || !typed || typed === old.trim()} className="bg-brand text-brand-ink">{saving ? "Saving…" : "Save customer PO"}</Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
