/**
 * Read-only attachment response for the RFQ viewer and builder. Treat all text as data.
 * Share the AI route's text budget across the email and drawings without sending raw files.
 */
import { RFQ_BODY_MAX_BYTES, RFQ_MAX_BYTES, RFQ_MAX_CHARS } from "@/lib/ai-helper/limits";

export type DrawingDocument = {
  id: string; name: string; kind?: "step"; text?: string; scanned?: boolean;
  ocr?: boolean; truncated?: boolean; warning?: string; error?: string;
};
export type DrawingAnswer = { documents: DrawingDocument[]; revision: string | null; skipped: number };

export function drawingNote({ documents, skipped }: DrawingAnswer): string {
  const pdfs = documents.filter((d) => d.kind !== "step");
  const steps = documents.filter((d) => d.kind === "step");
  const scans = pdfs.filter((d) => d.ocr).length;
  const read = (docs: DrawingDocument[]) => docs.filter((d) => d.text && !d.scanned).length;
  const pdfCount = read(pdfs);
  const stepCount = read(steps);
  const unread = documents.length - pdfCount - stepCount + (skipped || 0);
  if (!documents.length && !skipped) return "No PDFs or STEP files on this email.";
  return [
    `Read ${pdfCount} PDF${pdfCount === 1 ? "" : "s"} (${scans} by OCR) and ${stepCount} STEP file${stepCount === 1 ? "" : "s"}.`,
    unread ? `${unread} unread or skipped. Check the originals.` : "",
    documents.some((d) => d.truncated) ? "Some drawings were only partly read." : "",
    scans ? "Check OCR against the originals." : "",
  ].filter(Boolean).join(" ");
}

export function draftText(email: string, documents: DrawingDocument[]) {
  const parts = [email, ...documents.map((d) => d.text ?? "")].filter((part) => part.trim());
  // A common cap preserves short drawings in full while sharing any remaining
  // space between long ones. Measure the actual UTF-8 text and JSON body too.
  const encoder = new TextEncoder();
  const join = (limit: number) => parts.map((part) => part.slice(0, limit)).join("\n\n");
  const fits = (text: string) => text.length <= RFQ_MAX_CHARS && encoder.encode(text).length <= RFQ_MAX_BYTES
    && encoder.encode(JSON.stringify({ text })).length <= RFQ_BODY_MAX_BYTES;
  const full = join(RFQ_MAX_CHARS);
  if (fits(full)) return { text: full, truncated: parts.some((part) => part.length > RFQ_MAX_CHARS) };
  let low = 0;
  let high = RFQ_MAX_CHARS;
  while (low + 1 < high) {
    const mid = Math.floor((low + high) / 2);
    if (fits(join(mid))) low = mid;
    else high = mid;
  }
  return { text: join(low), truncated: true };
}
