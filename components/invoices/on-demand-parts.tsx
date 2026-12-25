"use client";

/**
 * BOUNDARY (module 4, Invoices): the dialogs and panels of the Invoices page that show only after a tap. Their code is fetched when the list is in
 * and the browser is idle, or on the tap itself, never with the page.
 * Inputs and outputs: each part's own props. Must not change: recording, reversing and confirming a payment, and issuing, are part of the page
 * itself (invoice-action-dialogs). A dialog that can't be fetched says so and closes, and the next tap tries again; a panel that can't be
 * fetched says so in its own place with "Try again". Neither takes the page, or a form open on it, down.
 */
import { dialogOnDemand, panelOnDemand } from "@/components/ui/on-demand";
import type { InvoiceRow } from "@/lib/invoices/invoice-model";

export const SendEmailDialog = dialogOnDemand(() => import("@/components/email/send-email-button").then((m) => m.SendEmailDialog), (props) => props.request !== null);
export const BulkSendQueueDialog = dialogOnDemand(() => import("@/components/email/bulk-send-queue-dialog").then((m) => m.BulkSendQueueDialog<InvoiceRow>), (props) => props.request !== null);
export const BulkPayInFullDialog = dialogOnDemand(() => import("@/components/invoices/bulk-pay-dialog").then((m) => m.BulkPayInFullDialog), (props) => props.invoices !== null);
export const InvoiceFromDeliveryNotes = dialogOnDemand(() => import("@/components/invoice-from-delivery-notes").then((m) => m.InvoiceFromDeliveryNotes), (props) => props.open);
export const DraftInvoiceEditor = dialogOnDemand(() => import("@/components/draft-invoice-editor").then((m) => m.DraftInvoiceEditor), (props) => props.open);
export const VoidInvoiceDialog = dialogOnDemand(() => import("@/components/void-invoice-dialog").then((m) => m.VoidInvoiceDialog), (props) => props.open);
export const WriteOffInvoiceDialog = dialogOnDemand(() => import("@/components/write-off-invoice-dialog").then((m) => m.WriteOffInvoiceDialog), (props) => props.open);

export const CustomerProgress = panelOnDemand(() => import("@/components/progress/customer-progress").then((m) => m.CustomerProgress));
export const RecordCorrespondence = panelOnDemand(() => import("@/components/record-correspondence").then((m) => m.RecordCorrespondence));
export const InvoiceDeliveryNotes = panelOnDemand(() => import("@/components/invoice-delivery-notes").then((m) => m.InvoiceDeliveryNotes));
export const InvoiceDeliveryNoteFiles = panelOnDemand(() => import("@/components/document-attachments").then((m) => m.InvoiceDeliveryNoteFiles));
export const CreditNotesPanel = panelOnDemand(() => import("@/components/credit-notes-panel").then((m) => m.CreditNotesPanel), { height: "h-24" });
export const CustomerCreditPanel = panelOnDemand(() => import("@/components/customer-credit-panel").then((m) => m.CustomerCreditPanel), { height: "h-24" });
export const ActivityPanel = panelOnDemand(() => import("@/components/activity-panel").then((m) => m.ActivityPanel), { height: "h-10" });

/** For useWarm (components/ui/on-demand): what the first tap on an invoice needs comes first. */
export const INVOICE_PARTS: ReadonlyArray<{ warm: () => Promise<void> }> = [
  CustomerProgress, RecordCorrespondence, InvoiceDeliveryNotes, InvoiceDeliveryNoteFiles, CreditNotesPanel, ActivityPanel, CustomerCreditPanel,
  SendEmailDialog, DraftInvoiceEditor, BulkPayInFullDialog, BulkSendQueueDialog, InvoiceFromDeliveryNotes, VoidInvoiceDialog, WriteOffInvoiceDialog,
];
