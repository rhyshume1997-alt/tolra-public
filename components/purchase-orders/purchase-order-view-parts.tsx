"use client";

/**
 * BOUNDARY (module 4, Purchase orders): the panels of an order's View and Issue boxes, loaded when a box opens (or before, when the page is idle).
 * Inputs and outputs: each panel's own. Must not change: the panels themselves are not altered here; the button that takes an order back
 * (PurchaseOrderUndo) and the supplier notice in the Issue box stay part of the page.
 */
import { panelOnDemand } from "@/components/ui/on-demand";

const load = {
  goodsIn: () => import("@/components/goods-in/goods-in-panel").then((m) => m.GoodsInPanel),
  certs: () => import("@/components/material-certs/material-certs-panel").then((m) => m.MaterialCertsPanel),
  emails: () => import("@/components/po-linked-emails").then((m) => m.PoLinkedEmails),
  bills: () => import("@/components/supplier-bills/po-bills-link").then((m) => m.PoBillsLink),
  files: () => import("@/components/document-attachments").then((m) => m.DocumentAttachments),
  activity: () => import("@/components/activity-panel").then((m) => m.ActivityPanel),
  check: () => import("@/components/ai-finance-check-panel").then((m) => m.AiFinanceCheckPanel),
};

export const GoodsInPanel = panelOnDemand(load.goodsIn, { askTwice: true });
export const MaterialCertsPanel = panelOnDemand(load.certs, { askTwice: true });
export const PoLinkedEmails = panelOnDemand(load.emails, { askTwice: true });
export const PoBillsLink = panelOnDemand(load.bills, { askTwice: true });
export const DocumentAttachments = panelOnDemand(load.files, { askTwice: true });
export const ActivityPanel = panelOnDemand(load.activity, { askTwice: true });
export const AiFinanceCheckPanel = panelOnDemand(load.check, { askTwice: true });

/** For warmWhenIdle: fetched before the first tap. */
export const VIEW_PARTS = [GoodsInPanel, MaterialCertsPanel, PoLinkedEmails, PoBillsLink, DocumentAttachments, ActivityPanel, AiFinanceCheckPanel];
