import "server-only";

/**
 * The text of an attached PDF (plan "email to invoice", addendum e), so the RFQ-to-quote parse and "Draft with AI" can read what the
 * customer wrote in it (part numbers, quantities, material, revision). Server only.
 * INPUTS: the PDF's bytes (already fetched by the attachments route, at most MAX_PDF_BYTES). OUTPUTS: plain text (control characters
 * removed, at most MAX_PDF_TEXT characters), the page count, and `scanned` when there is no text layer (a scanned drawing: reading
 * those with AI is a later step, Rhys's answer C).
 * Library: unpdf (MIT, the unjs serverless build of Mozilla's pdf.js), pinned. Nothing is rendered, no script in the PDF runs, and no
 * file is written. MUST NOT CHANGE: the caps, and that a broken or encrypted PDF gives an error, never a partial guess.
 */
export const MAX_PDF_BYTES = 10 * 1024 * 1024;
export const MAX_PDF_PAGES = 50;
export const MAX_PDF_TEXT = 20_000;

export type PdfText = { text: string; pages: number; truncated: boolean; scanned: boolean };

export class PdfTextError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PdfTextError";
  }
}

const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F‪-‮⁦-⁩]/g;

/** Tidies extracted text: no control characters, single spaces within a line, no runs of blank lines, capped. */
export function tidyText(raw: string, max = MAX_PDF_TEXT): { text: string; truncated: boolean } {
  const lines = raw.replace(CONTROL, " ").split(/\r?\n/).map((l) => l.replace(/[ \t ]+/g, " ").trim());
  const text = lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  return text.length > max ? { text: text.slice(0, max).trimEnd(), truncated: true } : { text, truncated: false };
}

export async function extractPdfText(bytes: Uint8Array): Promise<PdfText> {
  if (bytes.byteLength > MAX_PDF_BYTES) throw new PdfTextError("This PDF is too large to read (over 10 MB).");
  const { getDocumentProxy, extractText } = await import("unpdf");
  let pdf: Awaited<ReturnType<typeof getDocumentProxy>>;
  try {
    // pdf.js takes ownership of the buffer it is given: pass a copy.
    pdf = await getDocumentProxy(new Uint8Array(bytes), { disableFontFace: true, useSystemFonts: false, verbosity: 0 });
  } catch {
    throw new PdfTextError("This PDF couldn't be read (it may be damaged or password protected).");
  }
  try {
    if (pdf.numPages > MAX_PDF_PAGES) throw new PdfTextError(`This PDF has more than ${MAX_PDF_PAGES} pages: open it instead.`);
    const { text } = await extractText(pdf, { mergePages: true });
    const tidy = tidyText(String(text ?? ""));
    return { ...tidy, pages: pdf.numPages, scanned: tidy.text.replace(/\s/g, "").length < 20 };
  } catch (err) {
    if (err instanceof PdfTextError) throw err;
    throw new PdfTextError("This PDF couldn't be read (it may be damaged or password protected).");
  } finally {
    await pdf.loadingTask.destroy().catch(() => undefined);
  }
}
