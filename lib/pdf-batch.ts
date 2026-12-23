"use client";

/**
 * BOUNDARY (modules 4 and 7): makes the PDFs of several ticked documents, a few at a time, for one .zip or one print.
 * Inputs: the documents, how each is named and recorded, and the page's own PDF builder. Outputs: the finished PDFs in ticked order, and
 * every one that couldn't be made, by name, with the reason.
 * Must not change: at most MAX_PDF_BATCH at once, and more than that is refused, never cut short without saying; a PDF that failed is always
 * in `failed`; a cancelled batch gives back nothing; each PDF handed over is recorded exactly as a single download is (DOWNLOAD_PDF), and
 * only once it has been handed over. Nothing here sends an email.
 */
import type { ReactElement } from "react";

import { auditEvent } from "@/lib/audit";
import type { AuditTable } from "@/lib/audit-contract";
import { pdfBlob, pdfErrorMessage } from "@/lib/download-pdf";
import { ValidationError } from "@/lib/validation/schemas";

/** The most PDFs in one go: they are made in the browser, on the person's own device. */
export const MAX_PDF_BATCH = 50;
/** How many are made at the same time. */
export const PDFS_AT_ONCE = 4;

/** What the documents are called in messages, e.g. { one: "invoice", many: "invoices" }. */
export type DocumentNoun = { one: string; many: string };

/** How one document is named on screen, saved, and recorded in the audit log. */
export type PdfDetails = {
  /** What a person calls it: "INV-0001". */
  label: string;
  /** The same file name its single download has: "invoice-INV-0001.pdf". */
  filename: string;
  entityTable: AuditTable;
  entityId: string | number;
};
export type BuiltPdf = PdfDetails & { bytes: Uint8Array };
export type FailedPdf = PdfDetails & { reason: string };
export type PdfBatchResult = { status: "cancelled" } | { status: "done"; built: BuiltPdf[]; failed: FailedPdf[] };

/** Why this many can't be done in one go, or null when they can. */
export function pdfBatchProblem(count: number, noun: DocumentNoun): string | null {
  if (count < 1) return `Select at least one ${noun.one} first`;
  if (count > MAX_PDF_BATCH) return `You can do ${MAX_PDF_BATCH} ${noun.many} in one go and ${count} are ticked. Untick ${count - MAX_PDF_BATCH}, then do those in a second go.`;
  return null;
}

const isPdf = (bytes: Uint8Array) => String.fromCharCode(...bytes.subarray(0, 5)) === "%PDF-";
/** Lets the browser draw the progress and take a press of Cancel between two PDFs. */
const breathe = () => new Promise<void>((resolve) => { setTimeout(resolve, 0); });

export async function buildPdfBatch<T>({ items, describe, build, noun, onProgress, signal }: {
  items: T[];
  describe: (item: T) => PdfDetails;
  build: (item: T) => Promise<ReactElement>;
  noun: DocumentNoun;
  /** Called at the start and after each one, made or not. */
  onProgress?: (done: number, total: number) => void;
  signal?: AbortSignal;
}): Promise<PdfBatchResult> {
  const problem = pdfBatchProblem(items.length, noun);
  if (problem) throw new ValidationError(problem);
  if (signal?.aborted) return { status: "cancelled" };

  const queue = items.map((item) => ({ item, details: describe(item) }));
  const results: Array<BuiltPdf | FailedPdf> = new Array(queue.length);
  let next = 0;
  let done = 0;
  onProgress?.(0, queue.length);

  async function worker() {
    while (next < queue.length && !signal?.aborted) {
      const at = next++;
      const { item, details } = queue[at];
      try {
        const blob = await pdfBlob(await build(item));
        const bytes = new Uint8Array(await blob.arrayBuffer());
        if (!isPdf(bytes)) throw new Error("The PDF came out empty.");
        results[at] = { ...details, bytes };
      } catch (error) {
        results[at] = { ...details, reason: error instanceof ValidationError ? error.message : pdfErrorMessage(error) };
      }
      if (signal?.aborted) return;
      onProgress?.(++done, queue.length);
      await breathe();
    }
  }

  const work = Promise.all(Array.from({ length: Math.min(PDFS_AT_ONCE, queue.length) }, worker));
  // Cancel answers at once: the few already being made finish on their own and are thrown away.
  let stop: (() => void) | undefined;
  const stopped = new Promise<void>((resolve) => { stop = resolve; signal?.addEventListener("abort", stop, { once: true }); });
  await Promise.race([work, stopped]);
  if (stop) signal?.removeEventListener("abort", stop);
  if (signal?.aborted) return { status: "cancelled" };

  return {
    status: "done",
    built: results.filter((result): result is BuiltPdf => "bytes" in result),
    failed: results.filter((result): result is FailedPdf => "reason" in result),
  };
}

/** Records each PDF the person was given, the same entry the single download writes (lib/download-pdf). */
export function auditPdfsHandedOver(files: BuiltPdf[]) {
  for (const { entityTable, entityId, filename } of files) void auditEvent({ action: "DOWNLOAD_PDF", entityTable, entityId, metadata: { filename } });
}
