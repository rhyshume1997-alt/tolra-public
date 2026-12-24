/**
 * Inputs: quote attachment read/upload/remove client, quote reference, file metadata, and organization context.
 * Outputs: registered quote attachment rows and atomic upload+registration with compensating storage cleanup on DB insert failure; and a file
 * removed from its quote, with what happened. A file a job uses as anything but the customer's PO is never removed, nor is a PO on a finished
 * job, nor any file whose use couldn't be checked.
 * Boundary: Module 3 (Quotes) only; preserves listQuoteAttachments pre-067 fallback and does not alter storage buckets or other modules.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { missingDbObject } from "@/lib/db-features";
import { ValidationError } from "@/lib/validation/schemas";

export type QuoteAttachmentRow = { id: string; file_path: string; file_name: string; size_bytes: number | null; created_at: string; kind?: string };

const BEFORE_067 = "id, file_path, file_name, size_bytes, created_at";
const WITH_KIND = `${BEFORE_067}, kind`;

type Result = { data: unknown; error: { code?: string; message?: string } | null };
/** The part of the Supabase client used here (so the fallback can be tested without a database). */
export type QuoteAttachmentReader = { from(table: "quote_attachments"): { select(columns: string): { eq(column: "quote_ref", value: string): { order(column: "created_at", options: { ascending: boolean }): PromiseLike<Result> } } } };

export type QuoteAttachmentUploader = {
  storage: {
    from(bucket: "quote-attachments"): {
      upload(path: string, file: File, options?: { contentType?: string }): Promise<{ error: { message?: string } | null }>;
      remove(paths: string[]): Promise<{ error: { message?: string } | null }>;
    };
  };
  from(table: "quote_attachments"): {
    insert(row: Record<string, unknown>): PromiseLike<{ error: { code?: string; message?: string; hint?: string } | null }>;
  };
};

export async function listQuoteAttachments(client: QuoteAttachmentReader, quoteRef: string): Promise<{ files: QuoteAttachmentRow[]; customerPoSupported: boolean }> {
  const read = (columns: string) => client.from("quote_attachments").select(columns).eq("quote_ref", quoteRef).order("created_at", { ascending: false });
  const first = await read(WITH_KIND);
  if (!first.error) return { files: (first.data ?? []) as QuoteAttachmentRow[], customerPoSupported: true };
  if (!missingDbObject(first.error)) throw first.error;
  const plain = await read(BEFORE_067);
  if (plain.error) throw plain.error;
  return { files: (plain.data ?? []) as QuoteAttachmentRow[], customerPoSupported: false };
}

/**
 * Uploads one quote attachment to storage and registers its quote_attachments row.
 * If database registration fails, removes the uploaded object from storage so no unregistered file is left behind;
 * if cleanup also fails, surfaces an explicit error so staff know manual cleanup may be required.
 */
export async function uploadQuoteAttachment(
  client: QuoteAttachmentUploader,
  params: {
    organizationId: string;
    quoteRef: string;
    file: File;
    uploadedBy: string | null;
    kind: "file" | "customer_po";
    now?: () => number;
  },
): Promise<{ path: string }> {
  const { organizationId, quoteRef, file, uploadedBy, kind, now = Date.now } = params;
  const safeName = file.name.replace(/[^\w.\- ()]+/g, "_");
  let path = `${organizationId}/${quoteRef}/${safeName}`;
  const bucket = client.storage.from("quote-attachments");
  let result = await bucket.upload(path, file, { contentType: file.type || undefined });
  if (result.error && /exists|duplicate/i.test(result.error.message ?? "")) {
    path = `${organizationId}/${quoteRef}/${now()}-${safeName}`;
    result = await bucket.upload(path, file, { contentType: file.type || undefined });
  }
  if (result.error) {
    if (/bucket.*not found/i.test(result.error.message ?? "")) {
      throw new ValidationError("File storage is not set up yet. Ask an admin to create the quote-attachments bucket.");
    }
    throw result.error;
  }

  const { error } = await client.from("quote_attachments").insert({
    organization_id: organizationId,
    quote_ref: quoteRef,
    file_path: path,
    file_name: file.name,
    size_bytes: file.size,
    uploaded_by: uploadedBy,
    // The customer's PO travels to the job made from this quote (job pack); plain files keep the default.
    ...(kind === "customer_po" ? { kind } : {}),
  });

  if (error) {
    let cleanupFailed = false;
    try {
      const removed = await bucket.remove([path]);
      if (removed.error) cleanupFailed = true;
    } catch {
      cleanupFailed = true;
    }
    if (cleanupFailed) {
      if (typeof console !== "undefined") {
        console.error("[quote-attachments] failed to remove unregistered upload after DB insert error", path);
      }
      throw new ValidationError("The attachment could not be registered, and the uploaded file could not be removed automatically. Ask an admin to check quote-attachments storage.");
    }
    throw error;
  }

  return { path };
}

type RemoveClient = Pick<SupabaseClient, "from" | "storage">;
type RemovableFile = Pick<QuoteAttachmentRow, "id" | "file_path" | "file_name" | "kind">;

/** How jobs use a quote's file. `poRows`: the job_files rows that list it as the customer's PO, on jobs that aren't finished. */
export type QuoteFileUse =
  | { kind: "free"; poRows: Array<{ id: string; jobNo: string }> }
  | { kind: "on_job"; jobs: string[] }
  | { kind: "finished"; jobs: string[] }
  | { kind: "unchecked" };

const sortedJobs = (numbers: string[]) => [...new Set(numbers)].sort();
const jobWords = (jobs: string[]) => `${jobs.length === 1 ? "Job" : "Jobs"} ${jobs.join(", ")}`;

/** Which jobs use this file now. Never throws: a read that fails is "unchecked", and nothing may be removed then. */
export async function readQuoteFileUse(client: RemoveClient, file: Pick<RemovableFile, "file_path">): Promise<QuoteFileUse> {
  const { data, error } = await client.from("job_files").select("id, kind, job_id, jobs(job_no, finished_at)").eq("storage_bucket", "quote-attachments").eq("storage_path", file.file_path);
  if (error || !data) {
    console.error("[quote-attachments] couldn't read the jobs using a file", error);
    return { kind: "unchecked" };
  }
  const rows = data as unknown as Array<{ id: string; kind: string; jobs: { job_no: string | null; finished_at: string | null } | null }>;
  // A job that can't be read can't be shown to be unfinished.
  if (rows.some((row) => !row.jobs)) return { kind: "unchecked" };
  const jobNo = (row: (typeof rows)[number]) => row.jobs!.job_no || "(no number)";
  const used = rows.filter((row) => row.kind !== "customer_po");
  if (used.length) return { kind: "on_job", jobs: sortedJobs(used.map(jobNo)) };
  const finished = rows.filter((row) => row.jobs!.finished_at);
  if (finished.length) return { kind: "finished", jobs: sortedJobs(finished.map(jobNo)) };
  return { kind: "free", poRows: rows.map((row) => ({ id: String(row.id), jobNo: jobNo(row) })) };
}

/** Why this file can't be removed, or null when it can. */
export function quoteFileRefusal(use: QuoteFileUse): string | null {
  if (use.kind === "unchecked") return "Couldn't check whether a job uses this file. Nothing was removed.";
  if (use.kind === "on_job") return `${jobWords(use.jobs)} ${use.jobs.length === 1 ? "uses" : "use"} this file, so it can't be removed here. Upload the next revision on the job instead.`;
  if (use.kind === "finished") return use.jobs.length === 1 ? `Job ${use.jobs[0]} is finished with this PO in its pack, so it can't be removed.` : `${jobWords(use.jobs)} are finished with this PO in their packs, so it can't be removed.`;
  return null;
}

export function quoteFileQuestion(fileName: string, quoteRef: string, use: Extract<QuoteFileUse, { kind: "free" }>): string {
  const jobs = sortedJobs(use.poRows.map((row) => row.jobNo));
  const alsoJobs = jobs.length ? ` It also comes off ${jobs.length === 1 ? "job" : "jobs"} ${jobs.join(", ")}, where the workshop can see it.` : "";
  return `Remove "${fileName}" from ${quoteRef}? It goes from every version of this quote. This can't be undone.${alsoJobs}`;
}

export type RemoveQuoteFileOutcome =
  | { kind: "removed" }
  | { kind: "refused"; message: string }
  /** Which jobs use it changed after the person was asked: nothing was removed. */
  | { kind: "changed" }
  /** It didn't come off every job, so it stays on the quote. */
  | { kind: "jobs_failed" }
  /** Someone else had already removed it. */
  | { kind: "already_gone" };

/**
 * Removes a file from its quote, and a customer's PO from the unfinished jobs the person was told about (`confirmed`). The jobs are read again
 * first, so one made or finished meanwhile stops it. The stored file goes last: the database keeps it when a job still uses it, and a failure
 * there is only logged, because the file is already off the quote. Throws the database's error when the quote's own row can't be deleted.
 */
export async function removeQuoteAttachment(client: RemoveClient, file: RemovableFile, confirmed: Extract<QuoteFileUse, { kind: "free" }>): Promise<RemoveQuoteFileOutcome> {
  const use = await readQuoteFileUse(client, file);
  if (use.kind !== "free") return { kind: "refused", message: quoteFileRefusal(use)! };
  const ids = use.poRows.map((row) => row.id).sort();
  if (ids.join() !== confirmed.poRows.map((row) => row.id).sort().join()) return { kind: "changed" };
  if (ids.length) {
    const { data, error } = await client.from("job_files").delete().in("id", ids).eq("kind", "customer_po").eq("storage_path", file.file_path).select("id");
    if (error || data?.length !== ids.length) {
      console.error("[quote-attachments] a customer PO didn't come off every job", error);
      return { kind: "jobs_failed" };
    }
  }
  const { data, error } = await client.from("quote_attachments").delete().eq("id", file.id).select("id");
  if (error) throw error;
  if (!data?.length) return { kind: "already_gone" };
  try {
    const stored = await client.storage.from("quote-attachments").remove([file.file_path]);
    if (stored.error) console.error("[quote-attachments] the stored file wasn't deleted", stored.error);
  } catch (err) {
    console.error("[quote-attachments] the stored file wasn't deleted", err);
  }
  return { kind: "removed" };
}
