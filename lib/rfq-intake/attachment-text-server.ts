import "server-only";

/**
 * The text of an e-mail's attached PDFs (addendum e), for the RFQ-to-quote parse and "Draft with AI". Behind the same guard as the
 * attachments (admin or office, inbox-flow:on, the session's company). INPUTS: a stored inbound e-mail id. OUTPUTS: up to MAX_DOCUMENTS
 * PDFs' text (lib/rfq-intake/pdf-text.ts) and the revision label the file names, subject or text give (lib/rfq-intake/revisions.ts).
 * Read only: each file is fetched as Open fetches it. MUST NOT CHANGE: no price is ever read from here; the text is data, never instructions.
 */
import { fetchEmailAttachment, listEmailAttachments, type ReadContext } from "@/lib/rfq-intake/attachments-server";
import { sniffType } from "@/lib/rfq-intake/attachment-files";
import { MAX_PDF_BYTES, PdfTextError, extractPdfText } from "@/lib/rfq-intake/pdf-text";
import { detectRevision } from "@/lib/rfq-intake/revisions";

export const MAX_DOCUMENTS = 5;

export type PdfDocumentText = { id: string; name: string; pages: number; text: string; truncated: boolean; scanned: boolean } | { id: string; name: string; error: string };
export type EmailPdfTexts = { documents: PdfDocumentText[]; revision: string | null; skipped: number };

const looksPdf = (name: string, type: string | null) => /\.pdf$/i.test(name.trim()) || type === "application/pdf";

export async function emailPdfTexts(ctx: ReadContext, inboundEmailId: string): Promise<EmailPdfTexts | null> {
  const list = await listEmailAttachments(ctx, inboundEmailId);
  if (!list) return null;
  const pdfs = list.attachments.filter((a) => a.downloadable && !a.isInline && looksPdf(a.name, a.contentType));
  const chosen = pdfs.filter((a) => a.size <= MAX_PDF_BYTES).slice(0, MAX_DOCUMENTS);
  const documents: PdfDocumentText[] = [];
  for (const a of chosen) {
    try {
      // Capped at MAX_PDF_BYTES as it arrives, not Open's 30 MB: a bigger file is never read into memory for this.
      const file = await fetchEmailAttachment(ctx, inboundEmailId, a.id, MAX_PDF_BYTES);
      if (!file || sniffType(file.bytes) !== "application/pdf") { documents.push({ id: a.id, name: a.name, error: "This file isn't a PDF." }); continue; }
      documents.push({ id: a.id, name: a.name, ...(await extractPdfText(file.bytes)) });
    } catch (err) {
      documents.push({ id: a.id, name: a.name, error: err instanceof PdfTextError ? err.message : "This PDF couldn't be read just now." });
    }
  }
  const { data } = await ctx.auth.supabase.from("inbound_emails").select("subject").eq("id", inboundEmailId).maybeSingle();
  const subject = (data as { subject?: string | null } | null)?.subject ?? null;
  const revision = detectRevision(...chosen.map((a) => a.name), subject, ...documents.map((d) => ("text" in d ? d.text.slice(0, 2000) : null)));
  return { documents, revision, skipped: pdfs.length - chosen.length };
}
