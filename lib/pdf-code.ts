"use client";

/**
 * BOUNDARY (documents): fetches the PDF library for the document buttons (lib/download-pdf) and the e-mail box's attachments.
 * Inputs: none. Outputs: `loadPdfRenderer`, the library; `startPdfRenderer`, which begins the same fetch and returns at once.
 * Must not change: the library (about 470 KB, the largest in the app) is only fetched with import(), never by a static import, and only
 * after a person asked for a PDF. A failed early fetch is ignored: loadPdfRenderer tries again, and its caller tells the person.
 * The Job Board's offline Export PDF has its own loader and warm-up (lib/export-records, lib/pdf-warm).
 */
type Renderer = typeof import("@react-pdf/renderer");

/** The fetch in hand or finished, shared by everyone who asks; cleared when it fails, so the next ask tries again. */
let coming: Promise<Renderer> | null = null;

export function loadPdfRenderer(): Promise<Renderer> {
  coming ??= import("@react-pdf/renderer").catch((error) => { coming = null; throw error; });
  return coming;
}

/** Call it on the press, before reading the document's records, so that the library arrives while they are read and not after them. */
export function startPdfRenderer(): void {
  loadPdfRenderer().catch(() => undefined);
}
