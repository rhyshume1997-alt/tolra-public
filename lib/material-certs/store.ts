/**
 * Material certs (Track F, proposal p192): every database read and write the feature makes. Reads go through the person's own session (row
 * security: admin and office of the company); every change goes through record_material_cert, confirm_material_cert or remove_material_cert.
 * Nothing here writes a table directly. The cert FILE is uploaded by the existing helpers (lib/document-attachments.ts, lib/job-files.ts).
 *
 * Inputs: a Supabase-shaped client (injected, so tests use a fake). Outputs: Loaded<T> / MutationResult values, never a throw.
 * Must not change: the function and argument names (the contract with p192), or the unavailable-versus-error split (lib/supplier-side/db.ts).
 */
import { fetchAll } from "@/lib/fetch-all";
import { MATERIAL_CERT_COLUMNS, MATERIAL_CERT_HINTS, type MaterialCert, rowToCert } from "@/lib/material-certs/certs";
import type { CertSuggestion } from "@/lib/material-certs/suggest";
import { callRpc, type Db, type Loaded, type MutationResult, readFailure } from "@/lib/supplier-side/db";

export const READ_ERROR = "Material certs can't be read right now.";
const FALLBACK = "Couldn't save the cert. Nothing was changed; try again.";

/** Every material cert of one purchase order, oldest first. A row that does not parse makes the whole read an error. */
export async function loadCerts(db: Db, purchaseOrderId: string): Promise<Loaded<MaterialCert[]>> {
  try {
    const { rows } = await fetchAll<Record<string, unknown>>((from, to) =>
      db.from("material_certs").select(MATERIAL_CERT_COLUMNS).eq("purchase_order_id", purchaseOrderId).order("recorded_at").order("id").range(from, to) as never);
    const certs: MaterialCert[] = [];
    for (const row of rows) {
      const cert = rowToCert(row);
      if (!cert) return { status: "error", message: READ_ERROR };
      certs.push(cert);
    }
    return { status: "ready", value: certs };
  } catch (error) {
    return readFailure(error, READ_ERROR);
  }
}

export const twoJobsMessage = (jobNo: string) => `Two jobs are numbered ${jobNo}. Pick the job: link this order to the right job, then try again.`;

/**
 * The job the cert is for. The PO's own linked job (its id) when the number typed is that job's; otherwise the one job with this number.
 * job_no is not unique, so two jobs with the number are refused (never an arbitrary one); null when there is none they can see.
 */
export async function findJob(db: Db, jobNo: string, linked?: { id: string; jobNo: string } | null): Promise<Loaded<{ id: string; jobNo: string } | null>> {
  const wanted = jobNo.trim();
  if (!wanted) return { status: "ready", value: null };
  if (linked?.id && linked.jobNo.trim() === wanted) return { status: "ready", value: { id: linked.id, jobNo: wanted } };
  try {
    const { data, error } = await db.from("jobs").select("id, job_no").eq("job_no", wanted).limit(2);
    if (error) return readFailure(error, "Jobs can't be read right now.");
    const rows = (data ?? []) as { id?: unknown; job_no?: unknown }[];
    if (rows.length > 1) return { status: "error", message: twoJobsMessage(wanted) };
    const row = rows[0];
    return { status: "ready", value: row && typeof row.id === "string" ? { id: row.id, jobNo: String(row.job_no ?? wanted) } : null };
  } catch (error) {
    return readFailure(error, "Jobs can't be read right now.");
  }
}

export type RecordCertInput = {
  purchaseOrderId: string;
  lineIndex: number;
  jobId: string | null;
  poAttachmentId: string | null;
  jobFileId: string | null;
  suggestion: CertSuggestion;
  inboundEmailId?: string | null;
  graphAttachmentId?: string | null;
  requestId: string;
};
export type CertAnswer = { material_cert_id: string; state: string; repeat?: boolean; cert_no?: string | null; heat_no?: string | null };

/** Record the cert on the line, with the suggested numbers (state suggested). Repeating the same request id returns the same record. */
export function recordCert(db: Db, input: RecordCertInput): Promise<MutationResult<CertAnswer>> {
  return callRpc<CertAnswer>(db, "record_material_cert", {
    p_po: input.purchaseOrderId,
    p_line: input.lineIndex,
    p_job: input.jobId || null,
    p_po_attachment: input.poAttachmentId || null,
    p_job_file: input.jobFileId || null,
    p_suggested_cert_no: input.suggestion.certNo,
    p_suggested_heat_no: input.suggestion.heatNo,
    p_source: input.suggestion.source,
    p_inbound_email: input.inboundEmailId || null,
    p_graph_attachment: input.graphAttachmentId || null,
    p_request_id: input.requestId,
  }, MATERIAL_CERT_HINTS, FALLBACK);
}

/** A person confirms the numbers (as shown, or as they changed them). Empty boxes are sent as nothing. */
export function confirmCert(db: Db, certId: string, certNo: string, heatNo: string): Promise<MutationResult<CertAnswer>> {
  return callRpc<CertAnswer>(db, "confirm_material_cert", { p_cert: certId, p_cert_no: certNo.trim() || null, p_heat_no: heatNo.trim() || null },
    MATERIAL_CERT_HINTS, "Couldn't confirm the cert. Try again.");
}

/** Remove a wrong record, with a reason. The files stay where they are. */
export function removeCert(db: Db, certId: string, reason: string): Promise<MutationResult<CertAnswer>> {
  return callRpc<CertAnswer>(db, "remove_material_cert", { p_cert: certId, p_reason: reason.trim() }, MATERIAL_CERT_HINTS, "Couldn't remove the cert. Try again.");
}
