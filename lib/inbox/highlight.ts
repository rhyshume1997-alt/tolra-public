/**
 * Display-only keyword and reference highlighting for plain text (no queries, no I/O, no HTML).
 * Input: text. Output: ordered, non-overlapping segments { text, kind, ref? } that cover the text exactly,
 * so joining every segment's text gives the input back. kind is "plain", "ref" (QUO-1234, J-1234, INV-..., PO numbers,
 * delivery note refs) or "word" (urgent, overdue, PO, drawing, revision, quantity, delivery, invoice, quote).
 * Matching is case-insensitive; references win over words; segments never overlap.
 */
export type HighlightKind = "plain" | "ref" | "word";
export type HighlightSegment = { text: string; kind: HighlightKind; refType?: "quote" | "job" | "invoice" | "po" | "delivery_note" };

const REFS: { type: NonNullable<HighlightSegment["refType"]>; source: string }[] = [
  { type: "quote", source: "\\bQUO-\\d{1,8}\\b" },
  { type: "job", source: "\\bJ-\\d{1,8}\\b" },
  { type: "invoice", source: "\\bINV-[A-Z0-9]+(?:-[A-Z0-9]+)*\\b" },
  { type: "delivery_note", source: "\\b(?:DN|DEL)-[A-Z0-9]+(?:-[A-Z0-9]+)*\\b" },
  // PO numbers: "PO-1234", "PO 1234", "PO#1234", "PO: AB123" (must contain a digit).
  { type: "po", source: "\\bPO(?:-|\\s?#|:\\s?|\\s)(?=[A-Z0-9-]*\\d)[A-Z0-9][A-Z0-9-]*\\b" },
];
export const HIGHLIGHT_WORDS = ["urgent", "overdue", "PO", "drawing", "revision", "quantity", "delivery", "invoice", "quote"] as const;
const WORD_SOURCE = `\\b(?:${HIGHLIGHT_WORDS.join("|")})\\b`;

export function highlightSegments(text: string): HighlightSegment[] {
  if (!text) return [];
  const found: { start: number; end: number; seg: HighlightSegment }[] = [];
  const taken = (s: number, e: number) => found.some((f) => s < f.end && e > f.start);
  for (const r of REFS) {
    for (const m of text.matchAll(new RegExp(r.source, "gi"))) {
      const s = m.index ?? 0;
      if (!taken(s, s + m[0].length)) found.push({ start: s, end: s + m[0].length, seg: { text: m[0], kind: "ref", refType: r.type } });
    }
  }
  for (const m of text.matchAll(new RegExp(WORD_SOURCE, "gi"))) {
    const s = m.index ?? 0;
    if (!taken(s, s + m[0].length)) found.push({ start: s, end: s + m[0].length, seg: { text: m[0], kind: "word" } });
  }
  found.sort((a, b) => a.start - b.start);
  const out: HighlightSegment[] = [];
  let at = 0;
  for (const f of found) {
    if (f.start > at) out.push({ text: text.slice(at, f.start), kind: "plain" });
    out.push(f.seg);
    at = f.end;
  }
  if (at < text.length) out.push({ text: text.slice(at), kind: "plain" });
  return out;
}
