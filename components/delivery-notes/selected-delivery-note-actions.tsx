"use client";

/**
 * BOUNDARY (module 4, Delivery notes): "Email selected", "Download PDFs (.zip)" and "Print selected PDFs" for the ticked delivery notes.
 * Inputs: the ticked notes that are still in the filtered list, and the page's own PDF builder, item reader and one-note send. Outputs: which notes
 * were recorded as emailed, and when.
 * Must not change: only people who may e-mail (admin, office) are offered "Email selected"; nothing is sent before a person presses Send in the box
 * that opens; one ticked note goes the way "Email Customer" goes, cert pack included; several notes go without cert packs, and the person is told.
 */
import type { ReactElement } from "react";

import { deliveryNoteEmailRequest } from "@/components/delivery-notes/delivery-note-email-queue";
import { SelectedDocumentsEmail } from "@/components/invoices/selected-documents-email";
import { PdfBatchActions } from "@/components/pdf-batch-actions";
import { type CompanyProfile, requireCompanyProfile } from "@/lib/company";
import type { DeliveryNoteRow } from "@/lib/delivery-notes/delivery-note-row";

const NOTES = { one: "delivery note", many: "delivery notes" };
export const NO_PACKS_TEXT = "Cert packs don't go with several delivery notes. To send a note with its cert pack, tick only that one.";
const pdfDetails = ({ ref }: DeliveryNoteRow) => ({ label: ref, filename: `delivery-note-${ref}.pdf`, entityTable: "delivery_notes" as const, entityId: ref });

export function SelectedDeliveryNoteActions({ ticked, canEmail, disabled, run, sendOne, buildPdf, fetchItems, onSent, onTrouble }: {
  ticked: DeliveryNoteRow[];
  canEmail: boolean;
  disabled: boolean;
  run: <T>(work: () => Promise<T>) => Promise<T | undefined>;
  sendOne: (note: DeliveryNoteRow) => Promise<void>;
  buildPdf: (note: DeliveryNoteRow, profile: CompanyProfile) => Promise<ReactElement>;
  fetchItems: (note: DeliveryNoteRow) => Promise<Array<{ description: string; quantity: number }>>;
  onSent: (ids: string[], sentAt: string) => void;
  onTrouble: () => void;
}) {
  const idle = disabled || !ticked.length;
  return (
    <>
      {canEmail ? (
        <SelectedDocumentsEmail rows={ticked} noun={NOTES} disabled={idle} run={run} sendOne={sendOne} notice={NO_PACKS_TEXT} onTrouble={onTrouble}
          prepare={async (rows) => deliveryNoteEmailRequest({ ticked: rows, profile: await requireCompanyProfile(), buildPdf, fetchItems, onSent, onTrouble })} />
      ) : null}
      <PdfBatchActions items={ticked} describe={pdfDetails} build={buildPdf} noun={NOTES} zipName="Delivery notes" disabled={idle} />
    </>
  );
}
