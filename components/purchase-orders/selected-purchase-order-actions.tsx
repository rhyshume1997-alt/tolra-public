"use client";

/**
 * BOUNDARY (module 4, Purchase orders): "Email selected", "Download PDFs (.zip)" and "Print selected PDFs" for the ticked purchase orders.
 * Inputs: the ticked orders that are still in the filtered list, and the page's own PDF builder and one-order send. Outputs: which orders went, and
 * which were marked as sent now.
 * Must not change: nothing is sent before a person presses Send in the box that opens; one ticked order goes the way "Email to supplier" goes; an
 * e-mail holds one supplier's orders only.
 */
import type { ReactElement } from "react";

import { SelectedDocumentsEmail } from "@/components/invoices/selected-documents-email";
import { PdfBatchActions } from "@/components/pdf-batch-actions";
import { purchaseOrderEmailRequest } from "@/components/purchase-orders/purchase-order-email-queue";
import { type CompanyProfile, requireCompanyProfile } from "@/lib/company";
import type { PurchaseOrderRow } from "@/lib/purchase-orders/purchase-order-row";

const ORDERS = { one: "purchase order", many: "purchase orders" };
const pdfDetails = ({ ref }: PurchaseOrderRow) => ({ label: ref, filename: `purchase-order-${ref}.pdf`, entityTable: "purchase_orders" as const, entityId: ref });

export function SelectedPurchaseOrderActions({ ticked, disabled, run, sendOne, buildPdf, onSent, onTrouble }: {
  ticked: PurchaseOrderRow[];
  disabled: boolean;
  run: <T>(work: () => Promise<T>) => Promise<T | undefined>;
  sendOne: (po: PurchaseOrderRow) => Promise<void>;
  buildPdf: (po: PurchaseOrderRow, profile: CompanyProfile) => Promise<ReactElement>;
  onSent: (ids: string[], marked: string[], sentAt: string) => void;
  onTrouble: () => void;
}) {
  const idle = disabled || !ticked.length;
  return (
    <>
      <SelectedDocumentsEmail rows={ticked} noun={ORDERS} disabled={idle} run={run} sendOne={sendOne} onTrouble={onTrouble}
        prepare={async (rows) => purchaseOrderEmailRequest({ ticked: rows, profile: await requireCompanyProfile(), buildPdf, onSent, onTrouble })} />
      <PdfBatchActions items={ticked} describe={pdfDetails} build={buildPdf} noun={ORDERS} zipName="Purchase orders" disabled={idle} />
    </>
  );
}
