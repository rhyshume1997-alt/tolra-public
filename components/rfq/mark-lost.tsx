"use client";

/**
 * BOUNDARY (module 3, RFQ): the Mark as lost and Put back buttons on an RFQ card, and the confirmation.
 * Inputs: the RFQ, its linked quote (if any), and what the page does once a change is saved or refused.
 * Outputs: one guarded write (lib/rfq-lost moveRfq) and what happened, said in plain words.
 * Must not change: nothing is marked as lost without the confirmation, Cancel writes nothing, no e-mail is sent, and an RFQ with a
 * quote has neither button. The dialog sits at page level, so a list refresh behind it doesn't close it.
 */
import { useState } from "react";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import { friendlyError } from "@/lib/friendly-error";
import { type RfqLostDb, type RfqMove, type SeenRfq, canMarkLost, canPutBack, moveRfq, rfqMoveWords } from "@/lib/rfq-lost";
import type { LinkedQuote } from "@/lib/rfq-stage";
import { supabase } from "@/lib/supabase";
import { useSaving } from "@/lib/use-saving";

type LostRfq = SeenRfq & { customer: string; description: string };

export type RfqLost = { ask: (rfq: LostRfq) => void; putBack: (rfq: LostRfq) => void; saving: boolean; dialog: React.ReactNode };

/** `onMoved`: saved, with the row's new status. `onRefused`: nothing was saved because the row isn't as shown, so read the list again. */
export function useRfqLost({ onMoved, onRefused }: { onMoved: (id: string, status: RfqMove, updatedAt?: string) => void; onRefused: () => void }): RfqLost {
  const { saving, run } = useSaving();
  // Kept after closing, so the words don't change while the dialog fades out.
  const [asking, setAsking] = useState<LostRfq | null>(null);
  const [open, setOpen] = useState(false);

  const move = (rfq: LostRfq, to: RfqMove) => run(async () => {
    try {
      if (!supabase) throw new Error("Supabase is not configured.");
      const result = await moveRfq(supabase as unknown as RfqLostDb, rfq, to);
      setOpen(false);
      if (result.saved) {
        onMoved(rfq.id, result.status, result.updatedAt);
        toast.success(rfqMoveWords(result, to, rfq.customer));
      } else {
        onRefused();
        toast.error(rfqMoveWords(result, to, rfq.customer));
      }
    } catch (err) {
      toast.error(friendlyError(err, to === "lost" ? "Couldn't mark the RFQ as lost. Try again." : "Couldn't put the RFQ back. Try again."));
    }
  });

  return {
    ask: (rfq) => { setAsking(rfq); setOpen(true); },
    putBack: (rfq) => void move(rfq, "new"),
    saving,
    dialog: (
      <ConfirmDialog
        open={open}
        title="Mark this RFQ as lost?"
        description={(
          <div className="space-y-2">
            <p data-testid="lost-customer" className="break-words font-semibold text-slate-950">{asking?.customer.trim() || "No customer name"}</p>
            {asking?.description.trim() ? <p data-testid="lost-description" className="line-clamp-4 break-words text-slate-700">{asking.description}</p> : null}
            <p>It moves from Outstanding to Lost. No e-mail is sent. You can put it back later, and it comes back as New.</p>
          </div>
        )}
        confirmLabel={saving ? "Saving..." : "Mark as lost"}
        destructive
        busy={saving}
        onConfirm={() => { if (asking) void move(asking, "lost"); }}
        onCancel={() => { if (!saving) setOpen(false); }}
      />
    ),
  };
}

export function RfqLostButton({ rfq, quote, lost }: { rfq: LostRfq; quote: LinkedQuote | undefined; lost: RfqLost }) {
  if (canMarkLost(rfq, quote)) return <Button variant="outline" disabled={lost.saving} onClick={() => lost.ask(rfq)}>Mark as lost</Button>;
  if (canPutBack(rfq, quote)) return <Button variant="outline" disabled={lost.saving} onClick={() => lost.putBack(rfq)}>Put back</Button>;
  return null;
}
