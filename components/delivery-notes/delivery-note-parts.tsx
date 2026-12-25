"use client";

/**
 * BOUNDARY (module 4, Delivery notes): the panels of a note's View box and the "from an order or job" form of New delivery note, loaded when a box
 * opens (or before, when the page is idle). Inputs and outputs: each part's own. Must not change: the parts themselves are not altered here.
 */
import { panelOnDemand } from "@/components/ui/on-demand";

const load = {
  despatch: () => import("@/components/despatch-from-order").then((m) => m.DespatchFromOrder),
  certs: () => import("@/components/cert-pack").then((m) => m.CertPack),
  files: () => import("@/components/document-attachments").then((m) => m.DocumentAttachments),
  invoice: () => import("@/components/delivery-note-invoice-link").then((m) => m.DeliveryNoteInvoiceLink),
  activity: () => import("@/components/activity-panel").then((m) => m.ActivityPanel),
};

export const DespatchFromOrder = panelOnDemand(load.despatch, { askTwice: true });
export const CertPack = panelOnDemand(load.certs, { askTwice: true });
export const DocumentAttachments = panelOnDemand(load.files, { askTwice: true });
export const DeliveryNoteInvoiceLink = panelOnDemand(load.invoice, { askTwice: true });
export const ActivityPanel = panelOnDemand(load.activity, { askTwice: true });

/** For warmWhenIdle: fetched before the first tap. */
export const NOTE_PARTS = [DespatchFromOrder, CertPack, DocumentAttachments, DeliveryNoteInvoiceLink, ActivityPanel];
