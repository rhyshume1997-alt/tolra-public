/**
 * BOUNDARY (Module 4 — Delivery Notes): read-only Certificate of Conformity (CoC) data loader/builder and
 * 1-click Delivery Cert Pack (.zip) packager (Delivery Note PDF + CoC PDF + attached job material/subcon certs).
 * Inputs: Supabase-shaped read/storage client, delivery note metadata, items, and rendered PDF bytes.
 * Outputs: typed CocPdfData, collision-safe ZIP entry map, and browser ZIP download with audit logging.
 * Must not change: NEVER statically import @react-pdf/renderer or components/pdf/* (lazy-load guardrail);
 * strictly READ-ONLY (never modifies jobs, delivery_notes, or job_files); fail closed if any cert download fails
 * so a customer pack is never silently delivered incomplete.
 */
import type { CompanyProfile } from "@/lib/company";
import { customerPoText } from "@/lib/customer-po";
import { fmtDate } from "@/lib/dates";
import { deliveryNoteInspectionLine, type InspectionRecord } from "@/lib/inspection";
import type { CertFile } from "@/lib/job-files";
import { DRAWINGS_BUCKET } from "@/lib/job-worksheet";

export const COC_DECLARATION =
  "Certified that the items listed above have been manufactured and inspected in accordance with the customer's purchase order, drawing, and applicable specifications.";

export const COC_CLOSING_LINES = [
  "Authorised signatory: ________________________   Position: ________________________",
  "Signature: ________________________   Date: ________________________",
];

export type CocJobDetails = {
  id: string;
  jobNo: string;
  drawingNo: string | null;
  drawingRevision: string | null;
  materialSupplier: string | null;
  materialCertNo: string | null;
  heatCastNo: string | null;
  customerPo: string | null;
};

export type DeliveryCocContext = {
  job: CocJobDetails | null;
  customerPo: string | null;
  inspectionLine: string | null;
  certs: CertFile[];
};

export type CocPdfData = {
  certificateNumber: string;
  deliveryNumber: string;
  shipDate: string;
  jobNo?: string;
  customerPo?: string;
  drawingRef?: string;
  billTo: string[];
  deliverTo?: string[];
  items: Array<{ description: string; quantity: number }>;
  traceabilityLines: string[];
  inspectionLine?: string;
  attachedCertLabels: string[];
  declaration: string;
  closingLines: string[];
  company: CompanyProfile;
  logoSrc?: string;
};

type SingleResult = PromiseLike<{ data: unknown; error: unknown }>;
type ListResult = PromiseLike<{ data: unknown; error: unknown }>;

export type CocReadClient = {
  from: (table: string) => {
    select: (columns: string) => {
      eq: (column: string, value: string) => {
        maybeSingle?: () => SingleResult;
        eq?: (column: string, value: string) => {
          order: (column: string, options?: { ascending?: boolean }) => {
            order?: (column: string, options?: { ascending?: boolean }) => ListResult;
            limit?: (count: number) => ListResult;
          };
        };
        order?: (column: string, options?: { ascending?: boolean }) => {
          limit: (count: number) => ListResult;
        };
      };
    };
  };
};

export type StorageDownloadClient = {
  storage: {
    from: (bucket: string) => {
      download: (path: string) => Promise<{ data: Blob | null; error: { message?: string } | null }>;
    };
  };
};

const clean = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
};

/** Formats "D-100 rev B", "D-100", or "Rev B" from a job's drawing fields; undefined when blank. */
export function formatDrawingRef(drawingNo?: string | null, drawingRevision?: string | null): string | undefined {
  const no = clean(drawingNo);
  const rev = clean(drawingRevision);
  if (no && rev) return `${no} rev ${rev}`;
  if (no) return no;
  if (rev) return `Rev ${rev}`;
  return undefined;
}

/**
 * Strictly read-only context lookup for a Delivery Note's Certificate of Conformity and Cert Pack:
 * linked job traceability fields, customer PO, latest passing/concession inspection line (081-safe),
 * and registered job_files certificates (kind = 'cert'). Throws on DB errors (never silently drops evidence).
 * The job is found by `jobId` (the note's job_id link) when given, else by the note's job number text.
 */
export async function loadDeliveryCocContext(
  client: CocReadClient | null | undefined,
  input: { jobId?: string | null; jobNo?: string | null; salesOrderId?: string | null },
  formatDate: (iso: string) => string = fmtDate,
): Promise<DeliveryCocContext> {
  if (!client) return { job: null, customerPo: null, inspectionLine: null, certs: [] };

  const trimmedJobId = clean(input.jobId);
  const trimmedJobNo = clean(input.jobNo);
  const trimmedSoId = clean(input.salesOrderId);

  const [jobRes, soRes] = await Promise.all([
    trimmedJobId || trimmedJobNo
      ? client
          .from("jobs")
          .select("id, job_no, drawing_no, drawing_revision, material_supplier, material_cert_no, heat_cast_no, customer_po")
          .eq(trimmedJobId ? "id" : "job_no", (trimmedJobId ?? trimmedJobNo)!)
          .maybeSingle!()
      : Promise.resolve({ data: null, error: null }),
    trimmedSoId
      ? client.from("sales_orders").select("customer_po").eq("id", trimmedSoId).maybeSingle!()
      : Promise.resolve({ data: null, error: null }),
  ]);

  if (jobRes.error) throw jobRes.error;
  if (soRes.error) throw soRes.error;

  const jobRow = jobRes.data as Record<string, unknown> | null;
  const job: CocJobDetails | null = jobRow
    ? {
        id: String(jobRow.id),
        jobNo: String(jobRow.job_no ?? trimmedJobNo ?? ""),
        drawingNo: clean(jobRow.drawing_no),
        drawingRevision: clean(jobRow.drawing_revision),
        materialSupplier: clean(jobRow.material_supplier),
        materialCertNo: clean(jobRow.material_cert_no),
        heatCastNo: clean(jobRow.heat_cast_no),
        customerPo: customerPoText(clean(jobRow.customer_po)),
      }
    : null;

  const soRow = soRes.data as Record<string, unknown> | null;
  const customerPo = customerPoText(clean(soRow?.customer_po)) ?? job?.customerPo ?? null;

  if (!job) {
    return { job: null, customerPo, inspectionLine: null, certs: [] };
  }

  const [inspRes, certRes] = await Promise.all([
    client
      .from("job_inspections")
      .select("inspector_name, inspected_at, result")
      .eq("job_id", job.id)
      .order!("inspected_at", { ascending: false })
      .limit(20),
    client
      .from("job_files")
      .select("id, ref, file_name, storage_path, created_at")
      .eq("job_id", job.id)
      .eq!("kind", "cert")
      .order("created_at", { ascending: true })
      .order!("id", { ascending: true }),
  ]);

  if (inspRes.error) throw inspRes.error;
  if (certRes.error) throw certRes.error;

  const inspections = Array.isArray(inspRes.data) ? (inspRes.data as Array<Pick<InspectionRecord, "inspector_name" | "inspected_at" | "result">>) : [];
  const passing = inspections.find((rec) => rec.result === "pass" || rec.result === "concession");
  const inspectionLine = deliveryNoteInspectionLine(passing, formatDate);
  const certs = Array.isArray(certRes.data) ? (certRes.data as CertFile[]) : [];

  return { job, customerPo, inspectionLine, certs };
}

export const COC_REQUIRES_JOB_MESSAGE =
  "Link this delivery note to a job with a passing or concession inspection before issuing a Certificate of Conformity.";

export const COC_REQUIRES_INSPECTION_MESSAGE =
  "Record a passing or concession inspection on the linked job before issuing a Certificate of Conformity.";

/**
 * ISO 9001 guard: a Certificate of Conformity declares the items were inspected, so it may only be issued when
 * the delivery note is linked to a job that has a passing or concession inspection on record.
 * Returns null when eligible, or a plain-English refusal message otherwise.
 */
export function cocIssueBlock(context: Pick<DeliveryCocContext, "job" | "inspectionLine">): string | null {
  if (!context.job) return COC_REQUIRES_JOB_MESSAGE;
  if (!context.inspectionLine) return COC_REQUIRES_INSPECTION_MESSAGE;
  return null;
}

/** Pure builder for CertificateOfConformityPDF data. Refuses to build a CoC unless a passing/concession inspection exists. */
export function buildCocData(input: {
  deliveryRef: string;
  shipDate: string;
  billTo: string[];
  items: Array<{ description: string; quantity: number }>;
  context: DeliveryCocContext;
  company: CompanyProfile;
}): CocPdfData {
  const { deliveryRef, shipDate, billTo, items, context, company } = input;
  const blocked = cocIssueBlock(context);
  if (blocked) throw new Error(blocked);
  const job = context.job!;
  const traceabilityLines: string[] = [];
  if (job.materialSupplier) traceabilityLines.push(`Material supplier: ${job.materialSupplier}`);
  if (job.materialCertNo) traceabilityLines.push(`Material cert no.: ${job.materialCertNo}`);
  if (job.heatCastNo) traceabilityLines.push(`Heat / cast no.: ${job.heatCastNo}`);

  const attachedCertLabels = context.certs.map((cert) => {
    const ref = clean(cert.ref);
    const name = clean(cert.file_name);
    if (ref && name && ref !== name) return `${ref} (${name})`;
    return ref ?? name ?? "Certificate";
  });

  return {
    certificateNumber: `CoC-${deliveryRef}`,
    deliveryNumber: deliveryRef,
    shipDate,
    jobNo: job.jobNo || undefined,
    customerPo: context.customerPo || undefined,
    drawingRef: formatDrawingRef(job.drawingNo, job.drawingRevision),
    billTo,
    items,
    traceabilityLines,
    inspectionLine: context.inspectionLine || undefined,
    attachedCertLabels,
    declaration: COC_DECLARATION,
    closingLines: COC_CLOSING_LINES,
    company,
  };
}

/** Sanitizes a filename for safe inclusion inside a customer ZIP archive (no path traversal or illegal chars). */
export function safeZipFileName(raw: string | null | undefined, fallback: string): string {
  const base = String(raw ?? "")
    .replaceAll("\\", "/")
    .split("/")
    .pop()
    ?.replace(/[^\w.\- ()]/g, "_")
    .replace(/^\.+/, "")
    .trim();
  if (!base || base === "." || base === "..") return fallback;
  return base.slice(0, 120);
}

/** Builds the deterministic, collision-safe ZIP file map for a Delivery Cert Pack. */
export function buildCertPackEntries(input: {
  deliveryRef: string;
  deliveryNoteBytes: Uint8Array;
  cocBytes: Uint8Array;
  certBlobs: ReadonlyArray<{ fileName: string; bytes: Uint8Array }>;
}): Record<string, Uint8Array> {
  const safeRef = safeZipFileName(input.deliveryRef, "delivery-note");
  const entries: Record<string, Uint8Array> = {
    [`01-delivery-note-${safeRef}.pdf`]: input.deliveryNoteBytes,
    [`02-certificate-of-conformity-${safeRef}.pdf`]: input.cocBytes,
  };

  for (let i = 0; i < input.certBlobs.length; i += 1) {
    const num = String(i + 1).padStart(2, "0");
    const safeName = safeZipFileName(input.certBlobs[i].fileName, `certificate-${num}.pdf`);
    entries[`certs/${num}-${safeName}`] = input.certBlobs[i].bytes;
  }

  return entries;
}

/** Downloads every attached certificate blob from Storage; throws if any single file fails (fail closed). */
export async function downloadCertBlobs(
  client: StorageDownloadClient,
  certs: readonly CertFile[],
): Promise<Array<{ fileName: string; bytes: Uint8Array }>> {
  const results: Array<{ fileName: string; bytes: Uint8Array }> = [];
  for (const cert of certs) {
    const { data, error } = await client.storage.from(DRAWINGS_BUCKET).download(cert.storage_path);
    if (error || !data) {
      throw new Error(`Couldn't download attached certificate "${cert.file_name}" (${error?.message ?? "file unavailable"}). Cert pack was not created.`);
    }
    const bytes = new Uint8Array(await data.arrayBuffer());
    results.push({ fileName: cert.file_name, bytes });
  }
  return results;
}

/** Zips the Delivery Note PDF, CoC PDF, and attached certificates on demand (fflate is lazy-loaded). */
export async function zipDeliveryCertPack(input: {
  deliveryRef: string;
  deliveryNoteBytes: Uint8Array;
  cocBytes: Uint8Array;
  certBlobs: ReadonlyArray<{ fileName: string; bytes: Uint8Array }>;
}): Promise<{ filename: string; bytes: Uint8Array; fileNames: string[] }> {
  const entries = buildCertPackEntries(input);
  const { zipSync } = await import("fflate");
  const bytes = zipSync(entries, { level: 0 });
  const safeRef = safeZipFileName(input.deliveryRef, "delivery-note");
  return {
    filename: `cert-pack-${safeRef}.zip`,
    bytes,
    fileNames: Object.keys(entries),
  };
}
