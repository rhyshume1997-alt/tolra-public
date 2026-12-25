"use client";

/**
 * BOUNDARY (module 4, Purchase orders): the button in an order's View box that takes it back (Delete draft, Cancel order, Reopen order, or Not
 * received: put back) and the question it asks first. A part received order has no button; it says why instead.
 * Inputs: the open order, whether the page is busy, the Goods in switch and the page's archive. Outputs: the change through
 * lib/purchase-orders/purchase-order-undo, a message, and `onDone` after every attempt that may have changed something, so the page reads the list again.
 * Must not change: nothing is saved before the question is answered; what is saved is checked against the order as it was when the question opened;
 * no e-mail is sent or drafted.
 */
import { useEffect, useState } from "react";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { ArchiveChoice, ManualState } from "@/lib/archive";
import { linkLabel } from "@/lib/purchase-order-link";
import type { PurchaseOrderRow } from "@/lib/purchase-orders/purchase-order-row";
import { cancelOrder, deleteDraft, liveReceipt, putBackOrder, REASON_MAX, reasonIsValid, reopenOrder, type UndoKind, undoFor } from "@/lib/purchase-orders/purchase-order-undo";
import { supabase } from "@/lib/supabase";
import type { Db } from "@/lib/supplier-side/db";
import { useSaving } from "@/lib/use-saving";
import { userMessage } from "@/lib/validation/schemas";

/** What happened to the order; "unsure": nothing was confirmed (someone else changed it, or the save failed). */
export type UndoOutcome = UndoKind | "unsure";

const BUTTON: Record<UndoKind, string> = { delete: "Delete draft", cancel: "Cancel order", reopen: "Reopen order", put_back: "Not received: put back" };
const CHANGED_TEXT = "This order was changed by someone else, so nothing was done. The list is refreshed.";

function question(kind: UndoKind, po: PurchaseOrderRow): { title: string; text: string; keep: string; confirm: string } {
  const label = po.link ? linkLabel(po.link) : null;
  if (kind === "delete") {
    return {
      title: `Delete draft ${po.ref}?`, keep: "Keep draft", confirm: "Delete draft",
      text: `It was never issued. Deleting it removes it for good and it can't be brought back. Its number won't be used again.${label ? ` It also comes off the cost of ${label}.` : ""}`,
    };
  }
  if (kind === "cancel") {
    const job = po.link?.kind === "job" ? "that job" : "its job";
    return {
      title: `Cancel ${po.ref}?`, keep: "Keep order", confirm: "Cancel order",
      text: `The order stays in Tolra, marked cancelled. It stops counting as open or late. Tolra does not tell the supplier: ring or e-mail them yourself.${label ? ` Its cost comes off ${label}. If ${job} is already finished and has a saved cost record, re-work that record on the job afterwards.` : ""}`,
    };
  }
  if (kind === "reopen") {
    return {
      title: `Reopen ${po.ref}?`, keep: "Leave cancelled", confirm: "Reopen order",
      text: `It goes back to being an open order. It counts ${label ? `in the cost of ${label} again, and ` : ""}as late if its expected date has passed.`,
    };
  }
  return {
    title: `Put ${po.ref} back to not received?`, keep: "Leave as received", confirm: "Put back",
    text: "Use this if it was marked received by mistake. The received date is cleared and the order is open again. It will show as late if its expected date has passed. The history keeps both changes.",
  };
}

/** Why a part received order can't be cancelled. It only says to void a goods receipt when there is one. */
function PartReceivedNote({ po, goodsIn }: { po: PurchaseOrderRow; goodsIn: boolean }) {
  // Null until it has been read. Read again when the list is, because a receipt may have been booked or voided.
  const [receipt, setReceipt] = useState<Awaited<ReturnType<typeof liveReceipt>> | null>(null);
  useEffect(() => {
    let current = true;
    void (async () => {
      const found = supabase ? await liveReceipt(supabase as unknown as Db, po.id) : "unknown";
      if (current) setReceipt(found);
    })();
    return () => { current = false; };
  }, [po]);
  const text = receipt === "yes"
    ? `Part of this order has been booked in, so it can't be cancelled. If that was a mistake, ${goodsIn ? "void its goods receipt under Goods in first." : "an admin can switch Goods in on in Settings, then void its goods receipt there first."}`
    : receipt === "no" ? "This order is marked part received but has no goods receipt in Tolra, so it can't be cancelled here."
    : `This order is part received, so it can't be cancelled.${receipt === "unknown" ? " Couldn't check for its goods receipt; close this and open it again." : ""}`;
  return <p data-testid="po-undo-part-received" className="basis-full text-sm text-slate-600">{text}</p>;
}

export function PurchaseOrderUndo({ po, disabled, goodsIn, archive, onDone }: {
  po: PurchaseOrderRow;
  disabled: boolean;
  goodsIn: boolean;
  archive: { manual: ReadonlyMap<string, ManualState>; setState: (id: string, state: ArchiveChoice) => Promise<void> };
  onDone: (id: string, outcome: UndoOutcome) => Promise<void> | void;
}) {
  // The order as it was when the question opened: the save is refused if it has moved on since.
  const [asked, setAsked] = useState<{ kind: UndoKind; po: PurchaseOrderRow } | null>(null);
  const [reason, setReason] = useState("");
  const [refusal, setRefusal] = useState<string | null>(null);
  const { saving, run } = useSaving();
  const kind = undoFor(po);

  function ask(next: UndoKind) {
    setReason("");
    setRefusal(null);
    setAsked({ kind: next, po });
  }

  /** An order open again must not stay hidden under Archived. False when it still is. */
  async function outOfArchive(id: string): Promise<boolean> {
    if (archive.manual.get(id) !== "archived") return true;
    try {
      await archive.setState(id, "auto");
      return true;
    } catch (err) {
      console.error(err);
      return false;
    }
  }

  async function confirm() {
    if (!asked) return;
    const { kind: what, po: order } = asked;
    await run(async () => {
      setRefusal(null);
      let outcome: UndoOutcome = "unsure";
      try {
        if (!supabase) throw new Error("Supabase is not configured.");
        const db = supabase as unknown as Db;
        const result = what === "delete" ? await deleteDraft(db, order)
          : what === "cancel" ? await cancelOrder(db, order, reason)
          : what === "reopen" ? await reopenOrder(db, order)
          : await putBackOrder(db, order, goodsIn);
        if (result.status === "refused") {
          setRefusal(result.message);
          return;
        }
        if (result.status === "changed") toast.error(CHANGED_TEXT);
        else {
          outcome = what;
          if (what === "delete") toast.success(`Draft ${order.ref} deleted`);
          else if (what === "cancel") toast.success(`${order.ref} cancelled. Tell the supplier if they already have it.`);
          else if (await outOfArchive(order.id)) toast.success(`${order.ref} is open again`);
          else toast.warning(`${order.ref} is open again, but it is still under Archived.`);
        }
      } catch (err) {
        toast.error(userMessage(err, "Could not update the purchase order"));
      }
      setAsked(null);
      await onDone(order.id, outcome);
    });
  }

  // The linked quote's or job's number can arrive after the question has opened; only the words follow it, never what is saved.
  const words = asked ? question(asked.kind, po.id === asked.po.id ? { ...asked.po, link: po.link } : asked.po) : null;
  return (
    <>
      {kind ? <Button variant={kind === "delete" || kind === "cancel" ? "destructive" : "outline"} disabled={disabled || saving} onClick={() => ask(kind)}>{BUTTON[kind]}</Button> : null}
      {po.status === "partial_received" && !po.demo ? <PartReceivedNote key={po.id} po={po} goodsIn={goodsIn} /> : null}
      <ConfirmDialog
        open={Boolean(asked)}
        title={words?.title ?? ""}
        description={words?.text ?? ""}
        confirmLabel={words?.confirm ?? ""}
        cancelLabel={words?.keep}
        destructive={asked?.kind === "delete" || asked?.kind === "cancel"}
        busy={saving}
        confirmDisabled={disabled || (asked?.kind === "cancel" && !reasonIsValid(reason))}
        onConfirm={() => void confirm()}
        onCancel={() => { if (!saving) setAsked(null); }}
      >
        {asked?.kind === "cancel" ? (
          <label className="grid gap-1 text-sm text-slate-600">
            Why? (kept in the order&apos;s notes, which print on the order)
            <Textarea value={reason} maxLength={REASON_MAX} onChange={(event) => setReason(event.target.value)} />
          </label>
        ) : null}
        {refusal ? <p role="alert" className="text-sm font-medium text-red-700 dark:text-red-300">{refusal}</p> : null}
      </ConfirmDialog>
    </>
  );
}
