/**
 * Drawing revisions read from a file name, an e-mail subject or a PDF's text (plan "email to invoice", addendum j). Plain code, no I/O.
 * INPUTS: text such as "DRW-100_RevB.pdf", "RFQ: bracket, Rev C attached", and a job's current drawings. OUTPUTS: the revision label
 * ("B", "C", "2") or null, the drawing's base name without its revision, and a suggestion to supersede the job's current drawing of the
 * same base name when the new file is a NEWER revision of it. A suggestion only: a person clicks, and the database (034's
 * bump_drawing_revision, admin only) decides. MUST NOT CHANGE: never guess a revision from a word like "review" or "revised"; never
 * suggest an older or equal revision; never use a revision that the subject gives for a different drawing; pre-tick only when sure.
 */

// "Rev B", "Rev. B", "REV-C", "rev_2", "Revision 3", "Rev No 2", "Rev No. 2", "DRW_RevB": the label is 1-2 letters or 1-3 digits and must
// end there. "rev" is followed by a separator ("Rev B", "REV-C"), or directly by a capital or digit ("RevB", "Rev2"), never by a lower-case
// letter ("revs", "revised", "reverse"): "DRW-100 old revs" has no label. A "No"/"Number"/"#" before the label is part of the wording
// ("Rev No 2" is Rev 2). A label that is a plain English word ("Revision of DRW-100", "rev to follow") is not one (Neon #770).
const REVISION_TOKEN = /(?<![A-Za-z])[Rr][Ee][Vv](?:[Ii][Ss][Ii][Oo][Nn])?(?:[\s._:-]+(?:(?:[Nn][Oo]|[Nn][Uu][Mm][Bb][Ee][Rr])\b[\s.:#-]*|#\s*)?|(?=[A-Z0-9]))([A-Za-z]{1,2}|\d{1,3})(?![A-Za-z0-9])/g;
const WORDS = new Set(["of", "no", "to", "in", "on", "at", "by", "as", "is", "it", "or", "an", "be", "if", "up", "us", "we", "so", "do", "my", "me", "he", "go", "oh", "ok"]);

/** Every revision label in the text: where it sits (for removing it) and the label itself. */
function revisionMatches(text: string): Array<{ start: number; end: number; label: string }> {
  const found: Array<{ start: number; end: number; label: string }> = [];
  for (const match of text.matchAll(REVISION_TOKEN)) {
    if (WORDS.has(match[1].toLowerCase())) continue;
    found.push({ start: match.index!, end: match.index! + match[0].length, label: match[1].toUpperCase() });
  }
  return found;
}

/** How many revision labels the text holds ("BRK-7 Rev D and DRW-100 Rev B" holds 2). */
function revisionLabels(text: string): number {
  return revisionMatches(text).length;
}

/** The text with its revision labels taken out ("DRW-100_RevB" gives "DRW-100_ "). */
function withoutRevisions(text: string): string {
  let out = "";
  let at = 0;
  for (const { start, end } of revisionMatches(text)) { out += `${text.slice(at, start)} `; at = end; }
  return out + text.slice(at);
}

/** The first revision label found in the texts, in order (file name first), upper-cased; or null. */
export function detectRevision(...texts: Array<string | null | undefined>): string | null {
  for (const text of texts) {
    const first = text ? revisionMatches(text)[0] : undefined;
    if (first) return first.label;
  }
  return null;
}

/**
 * The drawing's name without extension and revision, folded for comparing: "DRW-100_RevB.pdf" and "drw 100 rev a" give "drw100". Only
 * the revision label is taken out: what follows it stays, so "DRW-100 Rev B Sheet 2" gives "drw100sheet2", not Sheet 1's "drw100sheet1".
 */
export function drawingBase(name: string): string {
  return withoutRevisions(name.replace(/\.[A-Za-z0-9]{1,5}$/, ""))
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");
}

/**
 * The drawing's name as written, without extension and revision, only lower-cased with spaces and underscores as one separator:
 * "DRW-100_RevB.pdf" and "drw-100" give "drw-100", but "DRW 100" gives "drw 100". Used to pre-tick only when the numbers are written the
 * same, though drawingBase folds "AB-12", "A-B12" and "AB12" together (review of #770).
 */
function writtenBase(name: string): string {
  return withoutRevisions(name.replace(/\.[A-Za-z0-9]{1,5}$/, ""))
    .toLowerCase()
    .replace(/[\s_]+/g, " ")
    .replace(/^[\s._-]+|[\s._-]+$/g, "");
}

export type CurrentDrawing = { id: string; ref: string; fileName: string; revision: string | null };
/** `preTick`: the box may start ticked (the revision is in the file's own name and is plainly newer). Otherwise the person ticks it. */
export type SupersedeSuggestion = { drawingId: string; ref: string; from: string | null; to: string; preTick: boolean };

/**
 * How two revision labels order: >0 when `a` is newer, <0 older, 0 the same, null when they can't be compared (one letters, one digits).
 * Letters run A < B < ... < Z < AA < AB; digits numerically (2 < 10).
 */
export function compareRevisions(a: string, b: string): number | null {
  const x = a.trim().toUpperCase();
  const y = b.trim().toUpperCase();
  if (/^\d+$/.test(x) && /^\d+$/.test(y)) return Math.sign(Number(x) - Number(y));
  if (/^[A-Z]+$/.test(x) && /^[A-Z]+$/.test(y)) return x.length !== y.length ? Math.sign(x.length - y.length) : x === y ? 0 : x < y ? -1 : 1;
  return null;
}

/** Whether the text names this drawing base as a whole run of words ("Updated drawing BRK-7 Rev 2" names "brk7"; "BRK-70" doesn't). */
function namesBase(text: string, base: string): boolean {
  const words = text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  for (let i = 0; i < words.length; i++) {
    let joined = "";
    for (let j = i; j < words.length && joined.length < base.length; j++) {
      joined += words[j];
      if (joined === base) return true;
    }
  }
  return false;
}

/**
 * When the new file is a NEWER revision of one of the job's current drawings (same drawing base), the suggestion to supersede it. The
 * label comes from the file's own name; the e-mail subject's label is used only when the subject holds exactly one label and names this
 * same drawing. Null when there is no label, more than one label, no drawing of that base or more than one (two sheets that fold the
 * same: unsure, so the person picks), or the label is the same, older, or can't be ordered against the current one. Pre-ticked only when
 * the label is in the file name, the one current drawing has a label it is plainly newer than, and the drawing number is written the same
 * (not just the same once punctuation is folded away).
 */
export function supersedeSuggestion(current: CurrentDrawing[], file: { name: string; subject?: string | null }): SupersedeSuggestion | null {
  const base = drawingBase(file.name);
  if (!base) return null;
  const nameLabels = revisionLabels(file.name.replace(/\.[A-Za-z0-9]{1,5}$/, ""));
  if (nameLabels > 1) return null;
  const fromName = nameLabels === 1 ? detectRevision(file.name) : null;
  const subjectNamesIt = !fromName && Boolean(file.subject) && revisionLabels(file.subject ?? "") === 1 && namesBase(file.subject ?? "", base);
  const to = fromName ?? (subjectNamesIt ? detectRevision(file.subject) : null);
  if (!to) return null;
  const matches = current.filter((d) => drawingBase(d.ref) === base || drawingBase(d.fileName) === base);
  if (matches.length !== 1) return null;
  const match = matches[0];
  // A drawing whose revision is null (carried over from a quote) usually still says it in its ref or file name ("DRW-100 Rev C"): the
  // new file must be newer than THAT, or an older one ("Rev B") would be offered over it. Nothing to compare against: the person decides.
  const now = match.revision?.trim() || detectRevision(match.ref, match.fileName);
  if (!now) return { drawingId: match.id, ref: match.ref, from: null, to, preTick: false };
  const order = compareRevisions(to, now);
  if (order === null || order <= 0) return null;
  const written = writtenBase(file.name);
  const sameWritten = writtenBase(match.ref) === written || writtenBase(match.fileName) === written;
  return { drawingId: match.id, ref: match.ref, from: now, to, preTick: Boolean(fromName) && Boolean(match.revision?.trim()) && sameWritten };
}
