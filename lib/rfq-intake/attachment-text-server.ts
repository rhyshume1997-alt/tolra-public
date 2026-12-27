import "server-only";

/**
 * Read-only RFQ attachment analysis behind the existing company, role and inbox-flow guards.
 * Input is a stored inbound email ID. Output is untrusted drawing text and revision hints,
 * never prices or instructions. Optional native parsing must not displace digital PDF reads.
 */
import { fetchEmailAttachment, listEmailAttachments, type ReadContext } from "@/lib/rfq-intake/attachments-server";
import { sniffType } from "@/lib/rfq-intake/attachment-files";
import { drawingParser, drawingText } from "@/lib/rfq-intake/drawing-parser-server";
import { MAX_PDF_BYTES, PDF_READ_TIMEOUT_MS, PdfTextError, extractPdfText, withinTime, type PdfText } from "@/lib/rfq-intake/pdf-text";
import { detectRevision } from "@/lib/rfq-intake/revisions";

export const MAX_DOCUMENTS = 5;
const MAX_STEP_BYTES = 20 * 1024 * 1024;
/** One deadline for both file types. The route has 60 s. */
export const READ_ALL_WITHIN_MS = 40_000;
const OUT_OF_TIME = "Not read because the time limit was reached. Open it instead.";

type Identity = { id: string; name: string };
type Pdf = Identity & PdfText & { ocr?: true; warning?: string };
export type PdfDocumentText = Pdf | (Identity & { kind: "step"; text: string }) | (Identity & { kind?: "step"; error: string });
export type EmailPdfTexts = { documents: PdfDocumentText[]; revision: string | null; skipped: number };

export async function emailPdfTexts(ctx: ReadContext, inboundEmailId: string, withinMs = READ_ALL_WITHIN_MS): Promise<EmailPdfTexts | null> {
  const list = await listEmailAttachments(ctx, inboundEmailId);
  if (!list) return null;
  const files = list.attachments.filter((a) => a.downloadable && !a.isInline);
  const isStep = (name: string) => /\.ste?p$/i.test(name.trim());
  const pdfs = files.filter((a) => !isStep(a.name) && (/\.pdf$/i.test(a.name.trim()) || a.contentType === "application/pdf"));
  const steps = files.filter((a) => isStep(a.name));
  const chosen = pdfs.filter((a) => a.size <= MAX_PDF_BYTES).slice(0, MAX_DOCUMENTS);
  const models = steps.filter((a) => a.size <= MAX_STEP_BYTES).slice(0, MAX_DOCUMENTS);
  const documents: PdfDocumentText[] = [];
  const scans: Array<{ doc: Pdf; bytes: Uint8Array }> = [];
  const parser = drawingParser(ctx.auth.profile.organization_id);
  const deadline = Date.now() + withinMs;
  const left = () => Math.max(0, deadline - Date.now());
  const read = (id: string, limit: number) => withinTime(fetchEmailAttachment(ctx, inboundEmailId, id, limit, "read-only"), left());

  for (const { id, name } of chosen) {
    if (left() < 1_000) { documents.push({ id, name, error: OUT_OF_TIME }); continue; }
    try {
      const file = await read(id, MAX_PDF_BYTES);
      if (!file || sniffType(file.bytes) !== "application/pdf") { documents.push({ id, name, error: "This file isn't a PDF." }); continue; }
      const pdf = await extractPdfText(file.bytes, Math.min(PDF_READ_TIMEOUT_MS, left()));
      const doc: Pdf = { id, name, ...pdf, text: drawingText(pdf.text) };
      documents.push(doc);
      if (doc.scanned) {
        if (parser) scans.push({ doc, bytes: file.bytes });
        else doc.warning = "Scan reading is not configured. Open this PDF to check it.";
      }
    } catch (err) {
      documents.push({ id, name, error: err instanceof PdfTextError ? err.message : "This PDF couldn't be read just now." });
    }
  }

  // Only after all digital text is safe, spend the remaining time on one CPU job at a time.
  if (parser) {
    for (const { doc, bytes } of scans) {
      try {
        const result = await parser.ocr(bytes, deadline);
        Object.assign(doc, { text: result.text, truncated: doc.truncated || result.truncated, scanned: false, ocr: true });
      } catch {
        doc.warning = "The scan couldn't be read. Open the PDF to check it.";
      }
    }
  }
  for (const { id, name } of models) {
    const info = { id, name, kind: "step" as const };
    if (!parser) { documents.push({ ...info, error: "STEP reading is not configured." }); continue; }
    if (left() < 1_000) { documents.push({ ...info, error: OUT_OF_TIME }); continue; }
    try {
      const file = await read(id, MAX_STEP_BYTES);
      if (!file) throw new Error("Missing STEP file.");
      documents.push({ ...info, text: await parser.geometry(file.bytes, deadline) });
    } catch {
      documents.push({ ...info, error: "This STEP file couldn't be read. Open it to check it." });
    }
  }
  const { data } = await ctx.auth.supabase.from("inbound_emails").select("subject").eq("id", inboundEmailId).maybeSingle();
  const subject = (data as { subject?: string | null } | null)?.subject ?? null;
  const revision = detectRevision(...documents.map((d) => d.name), subject, ...documents.map((d) => ("text" in d ? d.text.slice(0, 2000) : null)));
  return { documents, revision, skipped: pdfs.length + steps.length - documents.length };
}
