"use client";

/**
 * BOUNDARY (module 4, Delivery notes): the "are you sure?" step before a delivery note is marked as despatched or deleted.
 * Inputs: the question being asked (which note, about what; for a delete, the note as noteToDelete just read it), whether a save is running, and what to do on yes and on no.
 * Outputs: one of those calls. Nothing is read or saved here.
 * Must not change: nothing happens until the named button is pressed; the despatch text promises no invoice (some notes make none); both say
 * that no e-mail goes, the delete one when the customer already has a copy.
 */
import { ConfirmDialog } from "@/components/confirm-dialog";
import { fmtDate } from "@/lib/dates";
import type { DeliveryNoteRow } from "@/lib/delivery-notes/delivery-note-row";

export type DeliveryNoteQuestion = { about: "despatch" | "delete"; note: DeliveryNoteRow };

export function DeliveryNoteQuestionDialog({ question, saving, onDespatch, onDelete, onClose }: {
  question: DeliveryNoteQuestion | null;
  saving: boolean;
  onDespatch: (note: DeliveryNoteRow) => void;
  onDelete: (note: DeliveryNoteRow) => void;
  onClose: () => void;
}) {
  if (!question) return null;
  const { about, note } = question;
  // Closing while it saves would look like a no.
  const close = () => { if (!saving) onClose(); };
  if (about === "delete") {
    return (
      <ConfirmDialog open destructive title={`Delete ${note.ref}?`} confirmLabel={saving ? "Deleting…" : "Delete delivery note"} cancelLabel="Keep it" busy={saving} onConfirm={() => onDelete(note)} onCancel={close}
        description={<div className="space-y-2">
          <p>It has not gone out.{note.salesOrderId ? " Deleting it puts its quantities back on the order, so you can make a correct one." : ""} Any files attached to it are deleted too, and so is any draft email about it. Its number is not used again. This can&apos;t be undone.</p>
          {note.emailed_at ? <p className="font-medium text-amber-800">It was emailed on {fmtDate(note.emailed_at)}. The customer may still have that copy, so let them know. Nothing is sent for you.</p> : null}
          <p>An admin can see who deleted it in Activity.</p>
        </div>} />
    );
  }
  return (
    <ConfirmDialog open title={`Mark ${note.ref} as despatched?`} confirmLabel={saving ? "Saving…" : "Mark despatched"} cancelLabel="Not yet" busy={saving} onConfirm={() => onDespatch(note)} onCancel={close}
      description="Do this when the goods have gone. After this the note can't be edited, deleted or put back. A draft invoice may be made for someone to check. Nothing is emailed to the customer." />
  );
}
