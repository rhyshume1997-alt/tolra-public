/**
 * Material certs (Track F): the cert file also goes in the job's cert pack (docs/plans/SUPPLIER_SIDE.md: "on the PO AND into the job's cert
 * pack"), whether it was uploaded in the cert box or picked from the PO's existing files (certs from an email land as PO files first).
 *
 * Inputs: the job id, the chosen PO file (and the File itself when it was uploaded in this visit), the label for the pack, and the I/O as
 * injected functions (tests use fakes; the panel passes the real ones from defaultCertPackIo). Outputs: the job file id the record links to,
 * and whether a new copy was added (false: a file of that name was already in the pack, so it is not added twice).
 * Must not change: the PO keeps its own copy (nothing is moved or deleted); the pack copy goes through lib/job-files.ts attachCert (Module 2's
 * own upload and registration), never a direct write here.
 */
import { DOCUMENT_ATTACHMENTS_BUCKET, type DocumentAttachment } from "@/lib/document-attachments";
import { attachCert } from "@/lib/job-files";
import { supabase } from "@/lib/supabase";

export type PackFile = { id: string; file_name: string };
export type CertPackIo = {
  /** The job's cert pack (job_files of kind cert). */
  listPack(jobId: string): Promise<PackFile[]>;
  /** The PO file's bytes, as a File with its own name and type. */
  download(attachment: Pick<DocumentAttachment, "storage_path" | "file_name" | "mime_type">): Promise<File>;
  /** Adds the file to the job's cert pack (lib/job-files.ts attachCert). */
  attach(jobId: string, file: File, ref: string): Promise<PackFile>;
};

/** The name lib/job-files.ts stores for an uploaded cert (it replaces anything but letters, digits, _ . - space and brackets). */
export function packFileName(name: string): string {
  return name.replace(/[^\w.\- ()]/g, "_");
}

/** The pack file that is already this cert (same stored name, ignoring case), or null. */
export function alreadyInPack(pack: readonly PackFile[], fileName: string): PackFile | null {
  const wanted = packFileName(fileName).toLowerCase();
  return pack.find((f) => f.file_name.toLowerCase() === wanted) ?? null;
}

/** Puts the chosen PO file in the job's cert pack once. The PO keeps its copy. */
export async function putInCertPack(
  io: CertPackIo,
  jobId: string,
  source: { attachment: Pick<DocumentAttachment, "storage_path" | "file_name" | "mime_type">; file?: File | null },
  ref: string,
): Promise<{ jobFileId: string; added: boolean }> {
  const existing = alreadyInPack(await io.listPack(jobId), source.file?.name ?? source.attachment.file_name);
  if (existing) return { jobFileId: existing.id, added: false };
  const file = source.file ?? (await io.download(source.attachment));
  const added = await io.attach(jobId, file, ref);
  return { jobFileId: added.id, added: true };
}

/** The real I/O: reads the pack and the PO file through the person's own session (row security), adds through attachCert. */
export const defaultCertPackIo: CertPackIo = {
  async listPack(jobId) {
    if (!supabase) throw new Error("Storage is not available.");
    const { data, error } = await supabase.from("job_files").select("id, file_name").eq("job_id", jobId).eq("kind", "cert").order("created_at").order("id");
    if (error) throw error;
    return ((data ?? []) as { id: unknown; file_name: unknown }[])
      .filter((row) => typeof row.id === "string")
      .map((row) => ({ id: String(row.id), file_name: String(row.file_name ?? "") }));
  },
  async download(attachment) {
    if (!supabase) throw new Error("Storage is not available.");
    const { data, error } = await supabase.storage.from(DOCUMENT_ATTACHMENTS_BUCKET).download(attachment.storage_path);
    if (error || !data) throw error ?? new Error("Couldn't read the cert file.");
    return new File([data], attachment.file_name, { type: attachment.mime_type || data.type || "application/pdf" });
  },
  attach: (jobId, file, ref) => attachCert(jobId, file, ref),
};
