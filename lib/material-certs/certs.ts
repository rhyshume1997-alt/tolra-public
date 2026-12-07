/**
 * Material certs (Track F, proposal p192): the pure rules the Material certs panel shows and sends. No React, no I/O.
 *
 * Inputs: the PO's stored items (purchase_orders.items JSONB), the material_certs rows as read, and what the person typed.
 * Outputs: the lines a cert can go on, a row as the panel uses it, the plain-words sentence for each database hint, and the check run before
 * Confirm (the same rule as p192's material_cert_number, so the panel never sends what the database would refuse).
 * Must not change: a line is named by its INDEX in the items array and a line with no description is not a line (as p191 and p192).
 */
import { cleanNumber } from "@/lib/material-certs/suggest";
import type { StoredPoItem } from "@/lib/purchase-order-lines";

export type MaterialCertState = "suggested" | "confirmed" | "removed";
export type MaterialCert = {
  id: string;
  lineIndex: number;
  lineDescription: string;
  jobId: string | null;
  poAttachmentId: string | null;
  jobFileId: string | null;
  inboundEmailId: string | null;
  suggestedCertNo: string | null;
  suggestedHeatNo: string | null;
  certNo: string | null;
  heatNo: string | null;
  state: MaterialCertState;
  recordedAt: string;
  confirmedAt: string | null;
  removeReason: string | null;
};

export const MATERIAL_CERT_COLUMNS = "id, po_line_index, po_line_description, job_id, po_attachment_id, job_file_id, inbound_email_id, suggested_cert_no, suggested_heat_no, cert_no, heat_no, state, recorded_at, confirmed_at, remove_reason";

type Row = Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" && v ? v : null);

/** A row as the panel uses it, or null for a row that does not look like a material cert (never guessed into one). */
export function rowToCert(row: Row | null | undefined): MaterialCert | null {
  if (!row || typeof row.id !== "string" || typeof row.po_line_index !== "number" || typeof row.recorded_at !== "string") return null;
  if (row.state !== "suggested" && row.state !== "confirmed" && row.state !== "removed") return null;
  return {
    id: row.id,
    lineIndex: row.po_line_index,
    lineDescription: String(row.po_line_description ?? ""),
    jobId: str(row.job_id),
    poAttachmentId: str(row.po_attachment_id),
    jobFileId: str(row.job_file_id),
    inboundEmailId: str(row.inbound_email_id),
    suggestedCertNo: str(row.suggested_cert_no),
    suggestedHeatNo: str(row.suggested_heat_no),
    certNo: str(row.cert_no),
    heatNo: str(row.heat_no),
    state: row.state,
    recordedAt: row.recorded_at,
    confirmedAt: str(row.confirmed_at),
    removeReason: str(row.remove_reason),
  };
}

/** The lines a cert can go on: every stored line with a description, by its index (as p192's bad_line check). */
export function certLineOptions(items: readonly StoredPoItem[] | null | undefined): { index: number; description: string }[] {
  if (!Array.isArray(items)) return [];
  return items.slice(0, 50).flatMap((item, index) => {
    const description = String(item?.description ?? "").trim();
    return description ? [{ index, description }] : [];
  });
}

/** Only an issued order takes a cert (p192 refuses draft and cancelled: po_not_issued). */
export function canAddCert(status: string | null | undefined): boolean {
  return Boolean(status) && status !== "draft" && status !== "cancelled";
}

/** The check before Confirm: null when it may be sent, else the sentence to show. Mirrors confirm_material_cert's bad_number and no_number. */
export function confirmProblem(certNo: string, heatNo: string): string | null {
  const cert = certNo.trim();
  const heat = heatNo.trim();
  if ((cert && !cleanNumber(cert)) || (heat && !cleanNumber(heat))) return MATERIAL_CERT_HINTS.bad_number;
  if (!cert && !heat) return MATERIAL_CERT_HINTS.no_number;
  return null;
}

export const MATERIAL_CERT_HINTS: Readonly<Record<string, string>> = {
  request_reused: "Something went wrong with that request. Refresh and try again.",
  po_not_issued: "A cert can only go on an issued purchase order.",
  bad_line: "That line isn't on this purchase order any more. Refresh and try again.",
  bad_job: "That job wasn't found.",
  no_file: "Attach the cert file first.",
  bad_attachment: "The cert file must be one of this purchase order's files.",
  bad_job_file: "The job file must be a cert in that job's cert pack.",
  bad_email: "That email isn't one of your company's.",
  bad_source: "Something went wrong with that request. Refresh and try again.",
  bad_number: "A number may only use letters, digits, spaces and / . - _ (60 characters at most).",
  no_number: "Enter the cert number or the heat/cast number.",
  wrong_state: "This cert is already confirmed or removed. Refresh to see it.",
  bad_reason: "Say why it is being removed (3 to 500 characters).",
};
