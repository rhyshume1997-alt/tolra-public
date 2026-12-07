"use client";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";

/**
 * "Has QUO-0012 gone to the customer?": asked after the mail-app way (no mail provider connected), because opening a mail draft or
 * downloading the PDF doesn't prove it went. Inputs: the document number (null: closed), the description, whether a save is running,
 * and the two answers. Output: nothing of its own; "I've sent it" calls onSent, which records it. Used by the invoices and quotes pages.
 * Must not change: it never records anything by itself.
 */
export function SentConfirmDialog({ reference, description, saving, onNotYet, onSent }: { reference: string | null; description: string; saving: boolean; onNotYet: () => void; onSent: () => void }) {
  return (
    <Dialog open={reference !== null} onOpenChange={(open) => !open && onNotYet()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Has {reference} gone to the customer?</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onNotYet}>Not yet</Button>
          <Button className="bg-brand text-brand-ink hover:bg-brand-hover" disabled={saving} onClick={onSent}>
            {saving ? "Saving\u2026" : "I\u2019ve sent it"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
