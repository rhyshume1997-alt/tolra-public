"use client";

/**
 * BOUNDARY (module 4, Delivery notes): what a group e-mail (components/invoices/selected-documents-email) needs for ticked delivery notes.
 * Inputs: the ticked notes, the page's own PDF builder and item reader, and what to tell the page. Output: the request, one e-mail for each customer.
 * Must not change: NOTHING IS SENT here; no more notes than one review holds, said before anything is read; every note is read again as the box
 * opens, and its PDF and wording are made from that; just before an e-mail goes, each of its notes and their items are read again, and one that has
 * changed stops that e-mail; an address is saved on a customer only from the person's press; a note shows as emailed only once the database confirmed it.
 */
import type { ReactElement } from "react";

import { sameItems } from "@/components/delivery-notes/delivery-note-send";
import type { BulkSendRequest } from "@/components/email/bulk-send-queue-dialog";
import { auditEvent } from "@/lib/audit";
import type { CompanyProfile } from "@/lib/company";
import { type CustomerRecord, fetchCustomers, saveCustomer } from "@/lib/customers";
import { fmtDate } from "@/lib/dates";
import { updateDeliveryNotes } from "@/lib/delivery-note-update";
import { type DeliveryNoteRow, deliveryNoteEmailVars, toDeliveryNoteRow } from "@/lib/delivery-notes/delivery-note-row";
import { deliveryNoteLeftOut, deliveryNotesEmailText } from "@/lib/delivery-notes/delivery-notes-email";
import { pdfBlob } from "@/lib/download-pdf";
import { queueSizeProblem } from "@/lib/email/bulk-send-queue";
import { unchangedSince } from "@/lib/email/document-send";
import { renderTemplate } from "@/lib/email/templates/defaults";
import { loadTemplateOverride } from "@/lib/email/templates/store";
import { supabase } from "@/lib/supabase";
import { ValidationError } from "@/lib/validation/schemas";

type Items = Array<{ description: string; quantity: number }>;

export async function deliveryNoteEmailRequest({ ticked, profile, buildPdf, fetchItems, onSent, onTrouble }: {
  ticked: readonly DeliveryNoteRow[];
  profile: CompanyProfile;
  buildPdf: (note: DeliveryNoteRow, profile: CompanyProfile) => Promise<ReactElement>;
  /** The note's items as the database holds them now, never the page's copy. */
  fetchItems: (note: DeliveryNoteRow) => Promise<Items>;
  /** Recorded as emailed: show it and untick them. */
  onSent: (ids: string[], sentAt: string) => void;
  /** Something wasn't recorded: read the list again. */
  onTrouble: () => void;
}): Promise<BulkSendRequest<DeliveryNoteRow>> {
  const client = supabase;
  if (!client) throw new Error("Supabase is not configured.");
  const tooMany = queueSizeProblem(ticked.length, "delivery notes");
  if (tooMany) throw new ValidationError(tooMany);
  const [override, customers, read] = await Promise.all([
    loadTemplateOverride(client, "delivery_note"), fetchCustomers(), client.from("delivery_notes").select("*").in("id", ticked.map((note) => note.id)),
  ]);
  if (read.error) throw new ValidationError("The delivery notes couldn't be checked. Try again.");
  const now = new Map(((read.data ?? []) as Record<string, unknown>[]).map((row) => [String(row.id), toDeliveryNoteRow(row)]));
  return {
    kind: "delivery_note",
    party: "customer",
    documents: ticked.map((listed) => {
      const note = now.get(listed.id) ?? listed;
      const sinceOpening = unchangedSince("delivery_notes", note.id, note.updatedAt);
      let printed: Items = [];
      return {
        id: note.id, reference: note.ref, partyName: note.customer, partyId: note.customerId ?? null, documentEmail: note.email, date: note.date, record: note,
        leftOut: now.has(listed.id) ? deliveryNoteLeftOut(note, customers) : "It couldn't be read. Refresh the page and try again.",
        sentBefore: note.emailed_at ? fmtDate(note.emailed_at) : null,
        unchanged: async () => {
          const [same, items] = await Promise.all([sinceOpening?.() ?? true, fetchItems(note)]);
          if (!same || !sameItems(printed, items)) throw new ValidationError(`${note.ref} was changed after you opened this box, so this email was not sent. Close the box and start again.`);
          return true;
        },
        pdf: {
          filename: `delivery-note-${note.ref}.pdf`,
          build: async () => {
            printed = await fetchItems(note);
            return pdfBlob(await buildPdf({ ...note, items: printed }, profile));
          },
        },
      };
    }),
    loadParties: async () => customers,
    compose: (notes) => {
      if (notes.length > 1) return deliveryNotesEmailText(notes, profile.name);
      const { subject, text } = renderTemplate("delivery_note", deliveryNoteEmailVars(notes[0], profile.name), override);
      return { subject, body: text };
    },
    saveEmail: (party, email) => saveCustomer({ ...(party as CustomerRecord), email }),
    recordSent: async (ids, sentAt) => {
      const confirmed = await updateDeliveryNotes(client, ids, { emailed_at: sentAt }).catch((error: unknown) => { console.error(error); return [] as string[]; });
      if (confirmed.length < ids.length) onTrouble();
      return { confirmed };
    },
    onRecorded: (ids, sentAt) => {
      onSent(ids, sentAt);
      for (const id of ids) void auditEvent({ action: "SEND", entityTable: "delivery_notes", entityId: id, newData: { emailed_at: sentAt } });
    },
  };
}
