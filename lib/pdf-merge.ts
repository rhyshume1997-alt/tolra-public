/**
 * BOUNDARY (modules 4 and 7): joins finished PDFs into one, so several documents can be printed in one go.
 * Inputs: the bytes of PDFs this app made, in the order to print them. Output: one PDF with every page of each, in that order. The pages are
 * copied, not drawn again, so each prints as its own download does ("Page 1 of 2" stays per document).
 * Library: unpdf (already used to read attached PDFs), loaded only when somebody prints. Nothing leaves the browser.
 * Must not change: the joined PDF is opened again and its pages counted; if any are missing it throws, never a short print.
 */
export async function mergePdfs(files: Uint8Array[]): Promise<Uint8Array> {
  if (!files.length) throw new Error("There are no PDFs to join.");
  const { getResolvedPDFJS } = await import("unpdf");
  const { getDocument } = await getResolvedPDFJS();

  /** Opens a PDF, reads it, and lets go of it. pdf.js takes over the bytes it is given, so it always gets a copy. */
  async function withPdf<T>(bytes: Uint8Array, read: (pdf: Awaited<ReturnType<typeof getDocument>["promise"]>) => Promise<T> | T): Promise<T> {
    const task = getDocument({ data: new Uint8Array(bytes), disableFontFace: true, useSystemFonts: false, verbosity: 0 });
    try {
      return await read(await task.promise);
    } finally {
      await task.destroy();
    }
  }

  let expected = 0;
  for (const file of files) expected += await withPdf(file, (pdf) => pdf.numPages);
  // `document: null` is the open PDF itself, here the first.
  const joined = await withPdf(files[0], (pdf) => pdf.extractPages([{ document: null }, ...files.slice(1).map((file) => ({ document: new Uint8Array(file) }))]));
  if (!joined?.length) throw new Error("The PDFs could not be joined.");
  const pages = await withPdf(joined, (pdf) => pdf.numPages);
  if (pages !== expected) throw new Error(`The joined PDF has ${pages} pages instead of ${expected}.`);
  return joined;
}
