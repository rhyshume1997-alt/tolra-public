/**
 * Unit tests for Module 4 Certificate of Conformity & 1-click Delivery Cert Pack (.zip) (lib/delivery-cert-pack.ts).
 */
import { unzipSync } from "fflate";
import { describe, expect, it } from "vitest";

import { JNR_PROFILE } from "@/lib/company";
import {
  COC_DECLARATION,
  COC_REQUIRES_INSPECTION_MESSAGE,
  COC_REQUIRES_JOB_MESSAGE,
  buildCertPackEntries,
  buildCocData,
  cocIssueBlock,
  downloadCertBlobs,
  formatDrawingRef,
  loadDeliveryCocContext,
  safeZipFileName,
  zipDeliveryCertPack,
  type CocReadClient,
  type StorageDownloadClient,
} from "@/lib/delivery-cert-pack";
import type { CertFile } from "@/lib/job-files";

function makeReadClient(replies: Record<string, { data: unknown; error: unknown }>): CocReadClient {
  return {
    from(table: string) {
      return {
        select() {
          return {
            eq() {
              const res = Promise.resolve(replies[table] ?? { data: null, error: null });
              return {
                maybeSingle: () => res,
                eq: () => ({
                  order: () => ({
                    order: () => res,
                    limit: () => res,
                  }),
                }),
                order: () => ({
                  limit: () => res,
                }),
              };
            },
          };
        },
      };
    },
  };
}

describe("formatDrawingRef, cocIssueBlock & buildCocData", () => {
  it("formats drawing number and revision cleanly", () => {
    expect(formatDrawingRef("D-5521", "B")).toBe("D-5521 rev B");
    expect(formatDrawingRef("D-5521", null)).toBe("D-5521");
    expect(formatDrawingRef(null, "C")).toBe("Rev C");
    expect(formatDrawingRef("  ", "")).toBeUndefined();
  });

  it("builds a complete Certificate of Conformity with traceability, inspection, and attached cert labels", () => {
    const certs: CertFile[] = [
      { id: "c1", ref: "3.1 Mill Cert 9941", file_name: "mill-9941.pdf", storage_path: "org/j/certs/mill.pdf", created_at: "2026-11-20T09:00:00Z" },
      { id: "c2", ref: "anodise.pdf", file_name: "anodise.pdf", storage_path: "org/j/certs/anodise.pdf", created_at: "2026-11-21T09:00:00Z" },
    ];
    const coc = buildCocData({
      deliveryRef: "DLN-0456",
      shipDate: "04/12/2026",
      billTo: ["Acme Aerospace Ltd", "Unit 4, Bristol"],
      items: [{ description: "Manifold block 6082-T6", quantity: 25 }],
      context: {
        job: {
          id: "job-1",
          jobNo: "J-0123",
          drawingNo: "D-5521",
          drawingRevision: "B",
          materialSupplier: "MetalSupplies Ltd",
          materialCertNo: "MC-88421",
          heatCastNo: "HT-77210",
          customerPo: "PO-9999",
        },
        customerPo: "PO-8888",
        inspectionLine: "Inspected/checked by Jane Smith, 03/12/2026",
        certs,
      },
      company: JNR_PROFILE,
    });

    expect(coc.certificateNumber).toBe("CoC-DLN-0456");
    expect(coc.deliveryNumber).toBe("DLN-0456");
    expect(coc.jobNo).toBe("J-0123");
    expect(coc.customerPo).toBe("PO-8888");
    expect(coc.drawingRef).toBe("D-5521 rev B");
    expect(coc.traceabilityLines).toEqual([
      "Material supplier: MetalSupplies Ltd",
      "Material cert no.: MC-88421",
      "Heat / cast no.: HT-77210",
    ]);
    expect(coc.inspectionLine).toBe("Inspected/checked by Jane Smith, 03/12/2026");
    expect(coc.attachedCertLabels).toEqual(["3.1 Mill Cert 9941 (mill-9941.pdf)", "anodise.pdf"]);
    expect(coc.declaration).toBe(COC_DECLARATION);
  });

  it("refuses to build a Certificate of Conformity when no job is linked or no passing/concession inspection exists", () => {
    expect(cocIssueBlock({ job: null, inspectionLine: null })).toBe(COC_REQUIRES_JOB_MESSAGE);
    expect(() =>
      buildCocData({
        deliveryRef: "DLN-0457",
        shipDate: "04/12/2026",
        billTo: ["Local Engineering"],
        items: [{ description: "Spacer 25mm", quantity: 10 }],
        context: { job: null, customerPo: null, inspectionLine: null, certs: [] },
        company: JNR_PROFILE,
      }),
    ).toThrow(COC_REQUIRES_JOB_MESSAGE);

    const uninspectedJob = {
      id: "job-2",
      jobNo: "J-0200",
      drawingNo: null,
      drawingRevision: null,
      materialSupplier: null,
      materialCertNo: null,
      heatCastNo: null,
      customerPo: null,
    };
    expect(cocIssueBlock({ job: uninspectedJob, inspectionLine: null })).toBe(COC_REQUIRES_INSPECTION_MESSAGE);
    expect(() =>
      buildCocData({
        deliveryRef: "DLN-0458",
        shipDate: "04/12/2026",
        billTo: ["Local Engineering"],
        items: [{ description: "Spacer 25mm", quantity: 10 }],
        context: { job: uninspectedJob, customerPo: null, inspectionLine: null, certs: [] },
        company: JNR_PROFILE,
      }),
    ).toThrow(COC_REQUIRES_INSPECTION_MESSAGE);

    expect(cocIssueBlock({ job: uninspectedJob, inspectionLine: "Inspected/checked by Jane Smith, 04/12/2026" })).toBeNull();
  });
});

describe("loadDeliveryCocContext", () => {
  it("loads job traceability, prefers sales-order customer PO, ignores failed inspections, and loads certs", async () => {
    const client = makeReadClient({
      jobs: {
        data: {
          id: "job-1",
          job_no: "J-0100",
          drawing_no: "DRG-12",
          drawing_revision: "A",
          material_supplier: "Steel Co",
          material_cert_no: "CERT-44",
          heat_cast_no: "CAST-99",
          customer_po: "JOB-PO",
        },
        error: null,
      },
      sales_orders: { data: { customer_po: "SO-PO-77" }, error: null },
      job_inspections: {
        data: [
          { inspector_name: "fail@example.com", inspected_at: "2026-12-03T12:00:00Z", result: "fail" },
          { inspector_name: "Alex Inspector", inspected_at: "2026-12-02T10:00:00Z", result: "pass" },
        ],
        error: null,
      },
      job_files: {
        data: [{ id: "f1", ref: "3.1 Cert", file_name: "cert.pdf", storage_path: "org/job-1/certs/cert.pdf", created_at: "2026-12-01T10:00:00Z" }],
        error: null,
      },
    });

    const ctx = await loadDeliveryCocContext(client, { jobNo: "J-0100", salesOrderId: "so-1" }, () => "02/12/2026");

    expect(ctx.customerPo).toBe("SO-PO-77");
    expect(ctx.job?.heatCastNo).toBe("CAST-99");
    expect(ctx.inspectionLine).toBe("Inspected/checked by Alex Inspector, 02/12/2026");
    expect(ctx.certs).toHaveLength(1);
  });

  it("finds the job by the note's job_id link when there is one, else by its job number text", async () => {
    const lookups: Array<[string, unknown]> = [];
    const client = { from(table: string) {
      const base = makeReadClient({ jobs: { data: null, error: null } }).from(table) as unknown as { select: (...a: unknown[]) => { eq: (...a: unknown[]) => unknown } };
      return { select: (...a: unknown[]) => ({ eq: (column: string, value: unknown) => { if (table === "jobs") lookups.push([column, value]); return base.select(...a).eq(column, value); } }) };
    } } as unknown as CocReadClient;
    await loadDeliveryCocContext(client, { jobId: "job-1", jobNo: "J-0100" });
    await loadDeliveryCocContext(client, { jobId: null, jobNo: "J-0100" });
    expect(lookups).toEqual([["id", "job-1"], ["job_no", "J-0100"]]);
  });

  it("throws database errors instead of silently producing a CoC missing traceability or certs", async () => {
    const boom = { code: "42501", message: "permission denied" };
    const client = makeReadClient({ jobs: { data: null, error: boom } });
    await expect(loadDeliveryCocContext(client, { jobNo: "J-0100" })).rejects.toEqual(boom);
  });
});

describe("safeZipFileName, buildCertPackEntries, downloadCertBlobs & zipDeliveryCertPack", () => {
  it("sanitizes path traversal and builds collision-safe ZIP entries", () => {
    expect(safeZipFileName("../../etc/passwd", "fallback.pdf")).toBe("passwd");
    expect(safeZipFileName("..//...", "fallback.pdf")).toBe("fallback.pdf");
    expect(safeZipFileName("3.1 Cert (Heat #12).pdf", "fallback.pdf")).toBe("3.1 Cert (Heat _12).pdf");

    const entries = buildCertPackEntries({
      deliveryRef: "DLN-0456",
      deliveryNoteBytes: new Uint8Array([1, 2]),
      cocBytes: new Uint8Array([3, 4]),
      certBlobs: [
        { fileName: "cert.pdf", bytes: new Uint8Array([5]) },
        { fileName: "cert.pdf", bytes: new Uint8Array([6]) },
      ],
    });

    expect(Object.keys(entries)).toEqual([
      "01-delivery-note-DLN-0456.pdf",
      "02-certificate-of-conformity-DLN-0456.pdf",
      "certs/01-cert.pdf",
      "certs/02-cert.pdf",
    ]);
  });

  it("zips and round-trips cleanly via fflate", async () => {
    const dn = new TextEncoder().encode("%PDF-DN");
    const coc = new TextEncoder().encode("%PDF-COC");
    const cert = new TextEncoder().encode("%PDF-3.1");

    const pack = await zipDeliveryCertPack({
      deliveryRef: "DLN-0900",
      deliveryNoteBytes: dn,
      cocBytes: coc,
      certBlobs: [{ fileName: "mill-3.1.pdf", bytes: cert }],
    });

    expect(pack.filename).toBe("cert-pack-DLN-0900.zip");
    const extracted = unzipSync(pack.bytes);
    expect(Object.keys(extracted).sort()).toEqual([
      "01-delivery-note-DLN-0900.pdf",
      "02-certificate-of-conformity-DLN-0900.pdf",
      "certs/01-mill-3.1.pdf",
    ]);
    expect(new TextDecoder().decode(extracted["02-certificate-of-conformity-DLN-0900.pdf"])).toBe("%PDF-COC");
    expect(new TextDecoder().decode(extracted["certs/01-mill-3.1.pdf"])).toBe("%PDF-3.1");
  });

  it("fails closed when any attached certificate cannot be downloaded from Storage", async () => {
    const failingStorage: StorageDownloadClient = {
      storage: {
        from: () => ({
          download: async (path: string) =>
            path.includes("bad")
              ? { data: null, error: { message: "Object not found" } }
              : { data: new Blob(["ok"]), error: null },
        }),
      },
    };
    const certs: CertFile[] = [
      { id: "1", ref: "OK", file_name: "ok.pdf", storage_path: "org/j/certs/ok.pdf", created_at: "2026-12-01T00:00:00Z" },
      { id: "2", ref: "Missing", file_name: "bad.pdf", storage_path: "org/j/certs/bad.pdf", created_at: "2026-12-01T00:00:00Z" },
    ];

    await expect(downloadCertBlobs(failingStorage, certs)).rejects.toThrow(/Couldn't download attached certificate "bad.pdf"/);
  });
});
