/**
 * BOUNDARY (module 4, Delivery notes): what to ask before deleting one delivery note that has not gone out, and deleting it.
 * Inputs: the signed-in person's own client and the note. Outputs: the note as it is now, with the last time it was e-mailed; and once deleted, what
 * was left behind and the drafts that went with it (the page logs them, as Needs Approval does). Throws, with nothing deleted, when it can't be deleted; a ValidationError or the database's own refusal says why in plain words.
 * Must not change: the database decides who may delete what (admin and office, not once it has gone out, not on a live invoice), and no answer
 * back is a failure, never a success; a note with an e-mail possibly on its way is kept; its draft e-mails go only after the note has, as
 * they would be about nothing; the file list is read before the note goes, as it goes with it; a file or a draft that can't be removed never
 * makes the delete look failed. Sends nothing.
 * Known gap: an e-mail with several notes is recorded on the first only. For the others it is found by their number in its words, so it is missed
 * when the person took that number out before sending.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import type { ThrownAwayDraft } from "@/lib/approval-queue";
import { NOT_GONE_OUT } from "@/lib/delivery-note-update";
import { type DeliveryNoteRow, toDeliveryNoteRow } from "@/lib/delivery-notes/delivery-note-row";
import { DOCUMENT_ATTACHMENTS_BUCKET } from "@/lib/document-attachments";
import { ValidationError } from "@/lib/validation/schemas";

/** Whether to offer it. The workshop isn't: the database would delete nothing and say nothing. */
export function canDeleteDeliveryNote(note: Pick<DeliveryNoteRow, "status" | "demo">, role: string | null | undefined): boolean {
  return (role === "admin" || role === "office") && !note.demo && NOT_GONE_OUT.includes(note.status);
}

type NoteRef = Pick<DeliveryNoteRow, "id" | "ref">;
type NoteEmail = { id: string; status: string; related_to_id: string | null; subject: string | null; body: string | null; sent_at: string | null; drafted_at: string | null };

const wasNotDeleted = (ref: string) => new ValidationError(`${ref} wasn't deleted. It may have gone out already, or your access may have changed. Refresh and check.`);

/** DLN-12 is not named by DLN-120. */
function names(text: string, ref: string): boolean {
  return new RegExp(`(?<![a-z0-9])${ref.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![a-z0-9])`, "i").test(text);
}

/** The e-mails recorded on the note, and those recorded on another note that name this one. Refuses while one of them may be on its way. */
async function settledEmails(client: Pick<SupabaseClient, "from">, note: NoteRef): Promise<NoteEmail[]> {
  // Someone who sees neither Email nor Needs Approval gets no rows here. The server refuses to send a draft whose note has gone.
  const pattern = `"%${note.ref.replace(/["\\]/g, "\\$&")}%"`;
  const { data, error } = await client.from("email_history").select("id, status, related_to_id, subject, body, sent_at, drafted_at").eq("related_to_type", "delivery_note")
    .in("status", ["drafted", "sending", "unknown", "sent_via_system", "sent_manually"]).or(`related_to_id.eq.${note.id},subject.ilike.${pattern},body.ilike.${pattern}`);
  if (error) throw error;
  const emails = ((data ?? []) as NoteEmail[]).filter((email) => email.related_to_id === note.id || names(`${email.subject}\n${email.body}`, note.ref));
  if (emails.some((email) => email.status === "sending" || email.status === "unknown")) throw new ValidationError(`An email about ${note.ref} may have been sent. Check it in Needs Approval first, then delete the note.`);
  return emails;
}

/** The note to ask about, read now: the list may be old, and only some ways of sending write the note's own e-mailed time. */
export async function noteToDelete(client: Pick<SupabaseClient, "from">, note: NoteRef): Promise<DeliveryNoteRow> {
  const { data, error } = await client.from("delivery_notes").select("*").eq("id", note.id).in("status", NOT_GONE_OUT);
  if (error) throw error;
  if (!data?.length) throw wasNotDeleted(note.ref);
  const now = toDeliveryNoteRow(data[0]);
  const sent = (await settledEmails(client, now)).filter((email) => email.status !== "drafted").map((email) => email.sent_at ?? email.drafted_at ?? "");
  const latest = [now.emailed_at, ...sent].filter(Boolean).sort((a, b) => Date.parse(b) - Date.parse(a))[0];
  return { ...now, emailed_at: latest ?? "" };
}

export async function deleteDeliveryNote(client: Pick<SupabaseClient, "from" | "storage">, note: NoteRef): Promise<{ filesLeft: boolean; draftsLeft: boolean; draftsGone: ThrownAwayDraft[] }> {
  const drafts = (await settledEmails(client, note)).filter((email) => email.status === "drafted" && email.related_to_id === note.id);

  const files = await client.from("document_attachments").select("storage_path").eq("delivery_note_id", note.id);
  if (files.error) throw files.error;

  const { data, error } = await client.from("delivery_notes").delete().eq("id", note.id).in("status", NOT_GONE_OUT).select("id");
  if (error) throw error;
  if (!data?.length) throw wasNotDeleted(note.ref);

  const [filesLeft, draftsGone] = await Promise.all([removeFiles(client, (files.data ?? []).map((file) => String(file.storage_path))), removeDrafts(client, note.id, drafts)]);
  return { filesLeft, draftsLeft: draftsGone.length < drafts.length, draftsGone };
}

/** Whether any was left behind. */
async function removeFiles(client: Pick<SupabaseClient, "storage">, paths: string[]): Promise<boolean> {
  if (!paths.length) return false;
  try {
    const removed = await client.storage.from(DOCUMENT_ATTACHMENTS_BUCKET).remove(paths);
    return Boolean(removed.error) || (removed.data?.length ?? 0) < paths.length;
  } catch {
    return true;
  }
}

/** Only what is still a draft: one being sent, or already sent, is left alone. The ones the database says went. */
async function removeDrafts(client: Pick<SupabaseClient, "from">, noteId: string, drafts: NoteEmail[]): Promise<ThrownAwayDraft[]> {
  if (!drafts.length) return [];
  try {
    const { data, error } = await client.from("email_history").delete().eq("related_to_type", "delivery_note").eq("related_to_id", noteId).eq("status", "drafted").in("id", drafts.map((draft) => draft.id)).select("id");
    const went = new Set(error ? [] : (data ?? []).map((row) => String(row.id)));
    return drafts.filter((draft) => went.has(draft.id)).map(({ id, subject }) => ({ id, subject, related_to_type: "delivery_note", related_to_id: noteId }));
  } catch {
    return [];
  }
}
