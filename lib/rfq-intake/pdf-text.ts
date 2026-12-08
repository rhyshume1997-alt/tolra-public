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
/** A PDF that takes longer than this to open and read is given up on (a crafted file can make pdf.js loop for a long time). */
export const PDF_READ_TIMEOUT_MS = 15_000;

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

const TIMED_OUT = "This PDF took too long to read: open it instead.";

/** The promise, or a PdfTextError once `ms` have passed (the caller then destroys the pdf.js loading task, which stops its work). */
export function withinTime<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new PdfTextError(TIMED_OUT)), ms); });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

export async function extractPdfText(bytes: Uint8Array, timeoutMs = PDF_READ_TIMEOUT_MS): Promise<PdfText> {
  if (bytes.byteLength > MAX_PDF_BYTES) throw new PdfTextError("This PDF is too large to read (over 10 MB).");
  const { getResolvedPDFJS } = await import("unpdf");
  const { getDocument } = await getResolvedPDFJS();
  const deadline = Date.now() + timeoutMs;
  // Our own loading task (unpdf's getDocumentProxy hides it), so a read that runs out of time is destroyed there and then and pdf.js
  // stops working on it (ChatGPT web review #770).
  let task: ReturnType<typeof getDocument> | undefined;
  let pdf: Awaited<ReturnType<typeof getDocument>["promise"]>;
  try {
    // pdf.js takes ownership of the buffer it is given: pass a copy. isEvalSupported: false (no code generated from a PDF's fonts; the
    // pinned unpdf build has no eval path at all, which tests/unit/rfq-pdf-text-revisions.test.ts checks, so this is belt and braces).
    const options = { data: new Uint8Array(bytes), disableFontFace: true, useSystemFonts: false, verbosity: 0, isEvalSupported: false } as Parameters<typeof getDocument>[0];
    task = getDocument(options);
    pdf = await withinTime(task.promise, timeoutMs);
  } catch (err) {
    await task?.destroy().catch(() => undefined);
    if (err instanceof PdfTextError) throw err;
    throw new PdfTextError("This PDF couldn't be read (it may be damaged or password protected).");
  }
  try {
    if (pdf.numPages > MAX_PDF_PAGES) throw new PdfTextError(`This PDF has more than ${MAX_PDF_PAGES} pages: open it instead.`);
    // One page at a time, and no more once the cap is reached: a crafted PDF of 50 text-heavy pages must not be read in full into memory
    // before the 20,000-character cap is applied (Neon #770).
    const pages: string[] = [];
    let tidy = tidyText("");
    let stoppedEarly = false;
    for (let number = 1; number <= pdf.numPages; number++) {
      const page = await withinTime(pdf.getPage(number), Math.max(0, deadline - Date.now()));
      try {
        const content = await withinTime(page.getTextContent(), Math.max(0, deadline - Date.now()));
        pages.push((content.items as Array<{ str?: string; hasEOL?: boolean }>).filter((item) => item.str != null).map((item) => item.str! + (item.hasEOL ? "\n" : "")).join(""));
      } finally {
        page.cleanup();
      }
      tidy = tidyText(pages.join("\n"));
      if (tidy.truncated) { stoppedEarly = number < pdf.numPages; break; }
    }
    return { text: tidy.text, truncated: tidy.truncated, pages: pdf.numPages, scanned: !stoppedEarly && tidy.text.replace(/\s/g, "").length < 20 };
  } catch (err) {
    if (err instanceof PdfTextError) throw err;
    throw new PdfTextError("This PDF couldn't be read (it may be damaged or password protected).");
  } finally {
    await task.destroy().catch(() => undefined);
  }
}
