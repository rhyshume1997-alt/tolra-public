"use client";

/**
 * BOUNDARY (Module 4 — Delivery Notes): extracted CoC PDF and 1-click Delivery Cert Pack (.zip) action buttons
 * mounted inside the Delivery Note View dialog.
 * Inputs: delivery note summary, async item loader, and existing DeliveryNotePDF builder callback.
 * Outputs: lazy-loaded Certificate of Conformity PDF download and fail-closed Delivery Cert Pack (.zip) download.
 * Must not change: NEVER statically import @react-pdf/renderer or components/pdf/* (lazy-load guardrail);
 * strictly read-only; fails closed if any attached job certificate cannot be downloaded from Storage.
 */
import type { ReactElement } from "react";
import { useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { auditEvent } from "@/lib/audit";
import { requireCompanyProfile } from "@/lib/company";
import { resolveCustomerAddress } from "@/lib/customers";
import { fmtDate } from "@/lib/dates";
import {
  type CocReadClient,
  type DeliveryCocContext,
  type StorageDownloadClient,
  buildCocData,
  cocIssueBlock,
  downloadCertBlobs,
  loadDeliveryCocContext,
  zipDeliveryCertPack,
} from "@/lib/delivery-cert-pack";
import { downloadPdf, pdfBlob } from "@/lib/download-pdf";
import { friendlyError } from "@/lib/friendly-error";
import { supabase } from "@/lib/supabase";
import { ValidationError } from "@/lib/validation/schemas";

type Props = {
  note: {
    id: string;
    ref: string;
    customer: string;
    job: string;
    date: string;
    shipDate?: string;
    salesOrderId?: string;
    demo?: boolean;
  };
  fetchItems: () => Promise<Array<{ description: string; quantity: number }>>;
  buildDeliveryNotePdf: () => Promise<ReactElement>;
};

export function DeliveryCertPackActions({ note, fetchItems, buildDeliveryNotePdf }: Props) {
  const [busy, setBusy] = useState(false);

  async function buildCocPdf(preloaded?: DeliveryCocContext): Promise<ReactElement> {
    const profile = await requireCompanyProfile();
    const items = await fetchItems();
    if (!items.length) throw new ValidationError("This delivery note has no items, so there is nothing to certify.");
    const [billTo, context] = await Promise.all([
      resolveCustomerAddress(note.customer),
      preloaded
        ? Promise.resolve(preloaded)
        : supabase && !note.demo
          ? loadDeliveryCocContext(supabase as unknown as CocReadClient, { jobNo: note.job, salesOrderId: note.salesOrderId })
          : Promise.resolve({ job: null, customerPo: null, inspectionLine: null, certs: [] }),
    ]);
    const blocked = cocIssueBlock(context);
    if (blocked) throw new ValidationError(blocked);
    const shipDate = fmtDate(note.shipDate || note.date);
    // Loaded only on button press, never statically imported with the page.
    const { CertificateOfConformityPDF } = await import("@/components/pdf/CertificateOfConformityPDF");
    return (
      <CertificateOfConformityPDF
        data={buildCocData({
          deliveryRef: note.ref,
          shipDate,
          billTo,
          items,
          context,
          company: profile,
        })}
      />
    );
  }

  async function handleDownloadCoc() {
    await downloadPdf(() => buildCocPdf(), `certificate-of-conformity-${note.ref}.pdf`, {
      entityTable: "delivery_notes",
      entityId: note.ref,
    });
  }

  async function handleDownloadPack() {
    if (note.demo || !supabase) return void toast.error("Cert pack download isn't available in demo mode.");
    setBusy(true);
    try {
      const context = await loadDeliveryCocContext(supabase as unknown as CocReadClient, {
        jobNo: note.job,
        salesOrderId: note.salesOrderId,
      });
      const blocked = cocIssueBlock(context);
      if (blocked) throw new ValidationError(blocked);
      const [dnElement, cocElement, certBlobs] = await Promise.all([
        buildDeliveryNotePdf(),
        buildCocPdf(context),
        downloadCertBlobs(supabase as unknown as StorageDownloadClient, context.certs),
      ]);
      const [dnBlob, cocBlob] = await Promise.all([pdfBlob(dnElement), pdfBlob(cocElement)]);
      const [deliveryNoteBytes, cocBytes] = await Promise.all([
        dnBlob.arrayBuffer().then((buf) => new Uint8Array(buf)),
        cocBlob.arrayBuffer().then((buf) => new Uint8Array(buf)),
      ]);
      const pack = await zipDeliveryCertPack({
        deliveryRef: note.ref,
        deliveryNoteBytes,
        cocBytes,
        certBlobs,
      });
      const blob = new Blob([pack.bytes.buffer as ArrayBuffer], { type: "application/zip" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = pack.filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      void auditEvent({
        action: "EXPORT",
        entityTable: "delivery_notes",
        entityId: note.ref,
        metadata: { filename: pack.filename, files: pack.fileNames },
      });
      toast.success(`Cert pack downloaded (${pack.fileNames.length} files)`);
    } catch (err) {
      toast.error(friendlyError(err, "Couldn't build the cert pack."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Button variant="outline" disabled={busy} onClick={() => void handleDownloadCoc()}>
        Download CoC PDF
      </Button>
      {note.demo ? null : (
        <Button variant="outline" disabled={busy} onClick={() => void handleDownloadPack()}>
          {busy ? "Building pack…" : "Download Cert Pack (.zip)"}
        </Button>
      )}
    </>
  );
}
