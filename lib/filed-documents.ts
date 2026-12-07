/**
 * Filed documents (Track F, proposal p196): a file a person uploads by hand for supplier and quality paperwork that has no purchase order to sit
 * on yet (a supplier bill or credit note, a statement, a supplier quote, a complaint photo). Stored in the private bucket filed-documents at
 * <organization_id>/<kind folder>/<stamp>-<name>, with one public.filed_documents row. A file that came by email is not copied here: the screens
 * point at the inbox attachment instead (Track C).
 *
 * Inputs: a Supabase-shaped client, the company id, the kind and the file. Outputs: the stored row, or a thrown Error with plain words.
 * If the row can't be registered, the upload is removed again (the bucket allows deleting an unregistered file only).
 * Must not change: the folder names (p196's CHECK and storage policy), the 20 MB and PDF/PNG/JPEG/WebP limits (the bucket's).
 */
import { MAX_DOCUMENT_ATTACHMENT_BYTES, DOCUMENT_ATTACHMENT_TYPES, safeFileName } from "@/lib/document-attachments";

export const FILED_DOCUMENTS_BUCKET = "filed-documents";
export const FILED_DOCUMENT_KINDS = ["supplier_bill", "supplier_credit", "supplier_statement", "supplier_quote", "complaint"] as const;
export type FiledDocumentKind = (typeof FILED_DOCUMENT_KINDS)[number];
export type FiledDocument = { id: string; kind: FiledDocumentKind; file_name: string; storage_path: string; mime_type: string | null; size_bytes: number | null; created_at: string };

const COLUMNS = "id, kind, file_name, storage_path, mime_type, size_bytes, created_at";

type StorageBucket = {
  upload(path: string, file: File, options?: { contentType?: string }): Promise<{ error: { message?: string } | null }>;
  remove(paths: string[]): Promise<{ data: unknown[] | null; error: { message?: string } | null }>;
  createSignedUrl(path: string, seconds: number, options?: { download?: string }): Promise<{ data: { signedUrl: string } | null; error: { message?: string } | null }>;
};
export type FiledDocumentsClient = {
  storage: { from(bucket: string): StorageBucket };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  from(table: "filed_documents"): any;
};

/** The folder for a kind: the kind with dashes (p196's filed_documents_in_kind_folder). */
export const kindFolder = (kind: FiledDocumentKind) => kind.replace(/_/g, "-");

export function filedDocumentPath(organizationId: string, kind: FiledDocumentKind, fileName: string, stamp: number = Date.now()): string {
  return `${organizationId}/${kindFolder(kind)}/${stamp}-${safeFileName(fileName)}`;
}

/** Why this file can't be filed (the bucket refuses the same), or null. */
export function filedDocumentProblem(file: { name: string; type: string; size: number }): string | null {
  if (!(DOCUMENT_ATTACHMENT_TYPES as readonly string[]).includes(file.type)) return `${file.name}: only PDF, PNG, JPEG or WebP files can be filed.`;
  if (file.size <= 0) return `${file.name} is empty.`;
  if (file.size > MAX_DOCUMENT_ATTACHMENT_BYTES) return `${file.name} is larger than 20 MB.`;
  return null;
}

/** Uploads the file and registers its row; removes the upload again if the row can't be saved. */
export async function fileDocument(client: FiledDocumentsClient, organizationId: string, kind: FiledDocumentKind, file: File, inboundEmailId: string | null = null): Promise<FiledDocument> {
  const problem = filedDocumentProblem(file);
  if (problem) throw new Error(problem);
  const path = filedDocumentPath(organizationId, kind, file.name);
  const bucket = client.storage.from(FILED_DOCUMENTS_BUCKET);
  const { error } = await bucket.upload(path, file, { contentType: file.type });
  if (error) throw new Error("The file couldn't be uploaded. Nothing was saved; try again.");
  const { data, error: rowError } = await client.from("filed_documents")
    .insert({ organization_id: organizationId, kind, file_name: safeFileName(file.name), storage_path: path, mime_type: file.type, size_bytes: file.size, inbound_email_id: inboundEmailId })
    .select(COLUMNS)
    .single();
  if (rowError || !data) {
    await bucket.remove([path]).catch(() => undefined);
    throw new Error("The file couldn't be filed. Nothing was saved; try again.");
  }
  return data as FiledDocument;
}

/** A short-lived link to open a filed document. */
export async function filedDocumentUrl(client: FiledDocumentsClient, document: Pick<FiledDocument, "storage_path" | "file_name">): Promise<string> {
  const { data, error } = await client.storage.from(FILED_DOCUMENTS_BUCKET).createSignedUrl(document.storage_path, 300, { download: document.file_name });
  if (error || !data) throw new Error("The file can't be opened right now.");
  return data.signedUrl;
}
