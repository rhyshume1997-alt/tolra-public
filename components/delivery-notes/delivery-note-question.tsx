"use client";

/**
 * BOUNDARY (module 4, Delivery notes): the "are you sure?" step before a delivery note is marked as despatched.
 * Inputs: the question being asked (which note, about what), whether a save is running, and what to do on yes and on no.
 * Outputs: one of those two calls. Nothing is read or saved here.
 * Must not change: nothing happens until the named button is pressed; the text promises no invoice (some notes make none) and says no e-mail goes.
 */
import { ConfirmDialog } from "@/components/confirm-dialog";
import type { DeliveryNoteRow } from "@/lib/delivery-notes/delivery-note-row";

export type DeliveryNoteQuestion = { about: "despatch"; note: DeliveryNoteRow };

export function DeliveryNoteQuestionDialog({ question, saving, onDespatch, onClose }: {
  question: DeliveryNoteQuestion | null;
  saving: boolean;
  onDespatch: (note: DeliveryNoteRow) => void;
  onClose: () => void;
}) {
  if (!question) return null;
  const { note } = question;
  // Closing while it saves would look like a no.
  const close = () => { if (!saving) onClose(); };
  return (
    <ConfirmDialog open title={`Mark ${note.ref} as despatched?`} confirmLabel={saving ? "Saving…" : "Mark despatched"} cancelLabel="Not yet" busy={saving} onConfirm={() => onDespatch(note)} onCancel={close}
      description="Do this when the goods have gone. After this the note can't be edited, deleted or put back. A draft invoice may be made for someone to check. Nothing is emailed to the customer." />
  );
}
