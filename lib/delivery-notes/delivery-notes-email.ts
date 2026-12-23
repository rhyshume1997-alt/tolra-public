/**
 * BOUNDARY (module 4, Delivery notes): the rules and the first wording of an e-mail with several delivery notes. Pure.
 * Inputs: the notes as the database holds them now, and the company's customer records. Outputs: why a note can't go with others, and the subject and
 * message, which the person can read before Send.
 * Must not change: a note can be e-mailed at every status it can have (as "Email Customer" does); a note linked to one customer but made out to
 * another is never sent with others, because the server sends to the linked one; the message names every note, and says who signed only for a signed
 * one; nothing here sends or records anything.
 */
import { fmtDate } from "@/lib/dates";
import type { DeliveryNoteRow } from "@/lib/delivery-notes/delivery-note-row";
import { listWords } from "@/lib/invoices/invoice-bundle";
import { nameKey } from "@/lib/list-lookup";

/** Why this note can't go through a group send, or null. */
export function deliveryNoteLeftOut(note: Pick<DeliveryNoteRow, "customer" | "customerId">, customers: ReadonlyArray<{ id?: string; name: string }>): string | null {
  const linked = note.customerId ? customers.find((customer) => customer.id === note.customerId) : undefined;
  if (!linked || nameKey(linked.name) === nameKey(note.customer)) return null;
  return `It is made out to ${note.customer.trim() || "nobody"} but linked to ${linked.name}. Check who it is for, then email it on its own.`;
}

function noteLine(note: DeliveryNoteRow): string {
  const signed = note.status.toLowerCase() === "signed" && note.signed_by_name
    ? `signed for by ${note.signed_by_name}${note.signed_at ? ` on ${fmtDate(note.signed_at)}` : ""}` : "";
  return `${note.ref}: ${[note.date ? `delivery date ${fmtDate(note.date)}` : "", note.job ? `job ${note.job}` : "", signed].filter(Boolean).join(", ") || note.status}`;
}

/** The first wording for several notes, in the style of the "Delivery note" template. */
export function deliveryNotesEmailText(notes: readonly DeliveryNoteRow[], companyName: string): { subject: string; body: string } {
  const named = `Delivery Notes ${listWords(notes.map((note) => note.ref))} from ${companyName}`;
  return {
    subject: named.length <= 120 ? named : `${notes.length} delivery notes from ${companyName}`.slice(0, 200),
    body: [
      "Hi Team,",
      `Please find attached ${notes.length} delivery notes from ${companyName}.`,
      `Customer: ${notes[0]?.customer.trim() ?? ""}`,
      notes.map(noteLine).join("\n"),
      `Best regards,\n${companyName}`,
    ].join("\n\n"),
  };
}
