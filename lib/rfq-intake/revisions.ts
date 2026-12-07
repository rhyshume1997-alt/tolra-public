/**
 * Drawing revisions read from a file name, an e-mail subject or a PDF's text (plan "email to invoice", addendum j). Plain code, no I/O.
 * INPUTS: text such as "DRW-100_RevB.pdf", "RFQ: bracket, Rev C attached", and a job's current drawings. OUTPUTS: the revision label
 * ("B", "C", "2") or null, the drawing's base name without its revision, and a suggestion to supersede the job's current drawing of the
 * same base name when the new file says a different revision. A suggestion only: a person clicks, and the database (034's
 * bump_drawing_revision, admin only) decides. MUST NOT CHANGE: never guess a revision from a word like "review" or "revised".
 */

// "Rev B", "Rev. B", "REV-C", "rev_2", "Revision 3", "DRW_RevB": the label is 1-2 letters or 1-3 digits and must end there.
const REVISION = /(?:^|[^A-Za-z])rev(?:ision)?(?:[\s._:-]*)([A-Za-z]{1,2}|\d{1,3})(?![A-Za-z0-9])/i;

/** The first revision label found in the texts, in order (file name first), upper-cased; or null. */
export function detectRevision(...texts: Array<string | null | undefined>): string | null {
  for (const text of texts) {
    const match = text ? REVISION.exec(text) : null;
    if (match) return match[1].toUpperCase();
  }
  return null;
}

/** The drawing's name without extension and revision, folded for comparing: "DRW-100_RevB.pdf" and "drw 100 rev a" give "drw100". */
export function drawingBase(name: string): string {
  return name
    .replace(/\.[A-Za-z0-9]{1,5}$/, "")
    .replace(/(?:^|[^A-Za-z])rev(?:ision)?(?:[\s._:-]*)([A-Za-z]{1,2}|\d{1,3})(?![A-Za-z0-9]).*$/i, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");
}

export type CurrentDrawing = { id: string; ref: string; fileName: string; revision: string | null };
export type SupersedeSuggestion = { drawingId: string; ref: string; from: string | null; to: string };

/**
 * When the new file is a different revision of one of the job's current drawings (same base name; the label from the file name, else
 * the e-mail subject), the suggestion to supersede it. Null when there is no label, no such drawing, or it is already that revision.
 */
export function supersedeSuggestion(current: CurrentDrawing[], file: { name: string; subject?: string | null }): SupersedeSuggestion | null {
  const to = detectRevision(file.name, file.subject);
  const base = drawingBase(file.name);
  if (!to || !base) return null;
  const match = current.find((d) => drawingBase(d.ref) === base || drawingBase(d.fileName) === base);
  if (!match || (match.revision ?? "").toUpperCase() === to) return null;
  return { drawingId: match.id, ref: match.ref, from: match.revision, to };
}
