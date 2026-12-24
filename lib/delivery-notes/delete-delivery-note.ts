/**
 * BOUNDARY (module 4, Delivery notes): deletes one delivery note that has not gone out.
 * Inputs: the signed-in person's own client and the note. Output: whether its stored files went too. Throws, with nothing deleted, when it
 * can't be deleted; a ValidationError or the database's own refusal says why in plain words.
 * Must not change: the database decides who may delete what (admin and office, not once it has gone out, not on a live invoice), and no answer
 * back is a failure, never a success; a note with an e-mail waiting or possibly on its way is kept, because that e-mail would outlive it; the
 * file list is read before the note goes, as it goes with it; a file that can't be removed never makes the delete look failed. Sends nothing.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { fmtDate } from "@/lib/dates";
import { NOT_GONE_OUT } from "@/lib/delivery-note-update";
import type { DeliveryNoteRow } from "@/lib/delivery-notes/delivery-note-row";
import { DOCUMENT_ATTACHMENTS_BUCKET } from "@/lib/document-attachments";
import { ValidationError } from "@/lib/validation/schemas";

/** Whether to offer it. The workshop isn't: the database would delete nothing and say nothing. */
export function canDeleteDeliveryNote(note: Pick<DeliveryNoteRow, "status" | "demo">, role: string | null | undefined): boolean {
  return (role === "admin" || role === "office") && !note.demo && NOT_GONE_OUT.includes(note.status);
}

type WaitingEmail = { status: string; skipped_until: string | null };

/** Why an e-mail about the note keeps it from being deleted. */
function waitingEmailText(ref: string, emails: WaitingEmail[], now: Date): string {
  if (emails.some((email) => email.status !== "drafted")) return `An email about ${ref} may have been sent. Check it in Needs Approval first, then delete the note.`;
  // A skipped draft is not on the Needs Approval page until its day comes.
  const skipped = emails.find((email) => email.skipped_until && new Date(email.skipped_until) > now);
  if (skipped && emails.length === 1) return `An email about ${ref} was skipped and comes back to Needs Approval on ${fmtDate(skipped.skipped_until!)}. Send it or throw it away then, or edit the note instead of deleting it.`;
  return `An email about ${ref} is waiting. Send it or throw it away in Needs Approval, then delete the note.`;
}

export async function deleteDeliveryNote(client: Pick<SupabaseClient, "from" | "storage">, note: Pick<DeliveryNoteRow, "id" | "ref">, now: Date = new Date()): Promise<{ filesLeft: boolean }> {
  // Someone who sees neither Email nor Needs Approval gets no rows here. The server refuses to send a draft whose note has gone.
  const emails = await client.from("email_history").select("status, skipped_until").eq("related_to_type", "delivery_note").eq("related_to_id", note.id).in("status", ["drafted", "sending", "unknown"]);
  if (emails.error) throw emails.error;
  if (emails.data?.length) throw new ValidationError(waitingEmailText(note.ref, emails.data as WaitingEmail[], now));

  const files = await client.from("document_attachments").select("storage_path").eq("delivery_note_id", note.id);
  if (files.error) throw files.error;

  const { data, error } = await client.from("delivery_notes").delete().eq("id", note.id).in("status", NOT_GONE_OUT).select("id");
  if (error) throw error;
  if (!data?.length) throw new ValidationError(`${note.ref} wasn't deleted. It may have gone out already, or your access may have changed. Refresh and check.`);

  const paths = (files.data ?? []).map((file) => String(file.storage_path));
  if (!paths.length) return { filesLeft: false };
  try {
    const removed = await client.storage.from(DOCUMENT_ATTACHMENTS_BUCKET).remove(paths);
    return { filesLeft: Boolean(removed.error) || (removed.data?.length ?? 0) < paths.length };
  } catch {
    return { filesLeft: true };
  }
}
