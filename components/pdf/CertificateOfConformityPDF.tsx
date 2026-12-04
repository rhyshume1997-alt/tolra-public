/**
 * BOUNDARY (Module 4 — Delivery Notes): Certificate of Conformity (CoC) PDF rendered via BaseDocumentPDF.
 * Inputs: CocPdfData built by lib/delivery-cert-pack.ts.
 * Outputs: React-PDF Document element. Loaded ONLY via dynamic import() on button press (never statically imported by pages).
 * Must not change: never prints internal inspection criteria, measurements, or independence flags (081 boundary).
 */
import { BaseDocumentPDF, type PdfKeyValue } from "@/components/pdf/BaseDocumentPDF";
import type { CocPdfData } from "@/lib/delivery-cert-pack";

export function CertificateOfConformityPDF({ data }: { data: CocPdfData }) {
  const keyValues: PdfKeyValue[] = [
    { label: "Certificate No.", value: data.certificateNumber },
    { label: "Delivery Note", value: data.deliveryNumber },
    { label: "Date", value: data.shipDate },
    ...(data.jobNo ? [{ label: "Job Ref", value: data.jobNo }] : []),
    ...(data.customerPo ? [{ label: "Customer PO", value: data.customerPo }] : []),
    ...(data.drawingRef ? [{ label: "Drawing / Rev", value: data.drawingRef }] : []),
  ];

  const messageLines: string[] = [
    ...data.traceabilityLines,
    ...(data.inspectionLine ? [data.inspectionLine] : []),
    ...(data.attachedCertLabels.length ? [`Attached certificates: ${data.attachedCertLabels.join(", ")}`] : []),
    data.declaration,
  ];

  return (
    <BaseDocumentPDF
      data={{
        title: "Certificate of Conformity",
        documentNumber: data.certificateNumber,
        keyValues,
        billToLabel: "Customer:",
        billTo: data.billTo,
        deliverTo: data.deliverTo ?? data.billTo,
        columns: "qtyOnly",
        lineItems: data.items,
        customerMessageTitle: "Traceability & Declaration",
        customerMessage: messageLines,
        closingLines: data.closingLines,
        company: data.company,
        logoSrc: data.logoSrc,
      }}
    />
  );
}
