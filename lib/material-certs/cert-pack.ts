/**
 * Material certs (Track F): the cert file also goes in the job's cert pack (docs/plans/SUPPLIER_SIDE.md: "on the PO AND into the job's cert
 * pack"), whether it was uploaded in the cert box or picked from the PO's existing files (certs from an email land as PO files first).
 *
 * Inputs: the job id, the chosen PO file (its id, and the File itself when it was uploaded in this visit), the label for the pack, and the
 * I/O as injected functions (tests use fakes; the panel passes the real ones from defaultCertPackIo). Outputs: the job file id the record
 * links to, and whether a new copy was added.
 * The same cert is never added twice: a pack file is reused ONLY when a cert already recorded on this job from the SAME PO file links it
 * (material_certs.po_attachment_id). A file name says nothing about which cert it is (two certs can both be "Certificate.pdf" or
 * "scan0001.pdf"), so a different cert is always added, under a distinct name when its name is already in the pack.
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
  /** The pack file a cert already recorded on this job from this same PO file links (material_certs), or null. */
  recordedPackFile(jobId: string, poAttachmentId: string): Promise<string | null>;
  /** The PO file's bytes, as a File with its own name and type. */
  download(attachment: Pick<DocumentAttachment, "storage_path" | "file_name" | "mime_type">): Promise<File>;
  /** Adds the file to the job's cert pack (lib/job-files.ts attachCert). */
  attach(jobId: string, file: File, ref: string): Promise<PackFile>;
};

/** The name lib/job-files.ts stores for an uploaded cert (it replaces anything but letters, digits, _ . - space and brackets). */
export function packFileName(name: string): string {
  return name.replace(/[^\w.\- ()]/g, "_");
}

/**
 * A name for a new pack file that no file in the pack already has (stored name, ignoring case): the name itself, or "name (2).pdf",
 * "name (3).pdf" and so on. The name only keeps two different certs apart in the pack; it never decides that two files are the same cert.
 */
export function uniquePackName(pack: readonly PackFile[], fileName: string): string {
  const taken = new Set(pack.map((f) => f.file_name.toLowerCase()));
  const name = packFileName(fileName);
  if (!taken.has(name.toLowerCase())) return name;
  const dot = name.lastIndexOf(".");
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
  for (let n = 2; ; n += 1) {
    const candidate = `${stem} (${n})${ext}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}

/** Puts the chosen PO file in the job's cert pack once: reused only for the same PO file already recorded on this job. The PO keeps its copy. */
export async function putInCertPack(
  io: CertPackIo,
  jobId: string,
  source: { attachmentId: string; attachment: Pick<DocumentAttachment, "storage_path" | "file_name" | "mime_type">; file?: File | null },
  ref: string,
): Promise<{ jobFileId: string; added: boolean }> {
  const pack = await io.listPack(jobId);
  const recorded = await io.recordedPackFile(jobId, source.attachmentId);
  if (recorded && pack.some((f) => f.id === recorded)) return { jobFileId: recorded, added: false };
  const file = source.file ?? (await io.download(source.attachment));
  const name = uniquePackName(pack, file.name);
  const added = await io.attach(jobId, name === file.name ? file : new File([file], name, { type: file.type }), ref);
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
  async recordedPackFile(jobId, poAttachmentId) {
    if (!supabase) throw new Error("Storage is not available.");
    const { data, error } = await supabase.from("material_certs").select("job_file_id").eq("job_id", jobId).eq("po_attachment_id", poAttachmentId)
      .not("job_file_id", "is", null).order("recorded_at").order("id").limit(1);
    if (error) throw error;
    const id = (data ?? [])[0]?.job_file_id;
    return typeof id === "string" ? id : null;
  },
  async download(attachment) {
    if (!supabase) throw new Error("Storage is not available.");
    const { data, error } = await supabase.storage.from(DOCUMENT_ATTACHMENTS_BUCKET).download(attachment.storage_path);
    if (error || !data) throw error ?? new Error("Couldn't read the cert file.");
    return new File([data], attachment.file_name, { type: attachment.mime_type || data.type || "application/pdf" });
  },
  attach: (jobId, file, ref) => attachCert(jobId, file, ref),
};
