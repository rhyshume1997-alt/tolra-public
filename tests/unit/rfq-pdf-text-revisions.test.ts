/**
 * Addenda e and j: the text of an attached PDF (lib/rfq-intake/pdf-text.ts, unpdf), and drawing revisions read from a file name or
 * subject with the supersede suggestion (lib/rfq-intake/revisions.ts). The PDFs are built here, byte for byte; nothing is fetched.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { MAX_PDF_BYTES, PdfTextError, extractPdfText, tidyText, withinTime } from "@/lib/rfq-intake/pdf-text";
import { compareRevisions, detectRevision, drawingBase, supersedeSuggestion } from "@/lib/rfq-intake/revisions";

/** A one-page PDF whose page shows `lines` (Helvetica), with a correct cross-reference table. */
function pdfWith(lines: string[]): Uint8Array {
  const esc = (s: string) => s.replace(/[\\()]/g, (c) => `\\${c}`);
  const stream = `BT /F1 12 Tf 72 720 Td 14 TL ${lines.map((l) => `(${esc(l)}) Tj T*`).join(" ")} ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((body, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${body}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}

describe("reading an attached PDF's text", () => {
  it("gives the text the customer wrote, and the page count", async () => {
    const out = await extractPdfText(pdfWith(["Bracket BRK-100 Rev C", "Qty 50 off", "Material: 6082-T6 aluminium"]));
    expect(out.pages).toBe(1);
    expect(out.scanned).toBe(false);
    expect(out.text).toContain("BRK-100 Rev C");
    expect(out.text).toContain("Qty 50 off");
    expect(out.text).toContain("6082-T6");
  });

  it("a PDF with no text layer (a scan) says so", async () => {
    expect((await extractPdfText(pdfWith([]))).scanned).toBe(true);
  });

  it("a damaged file, or one over 10 MB, is a plain refusal, never a guess", async () => {
    await expect(extractPdfText(new TextEncoder().encode("%PDF-1.4 garbage"))).rejects.toBeInstanceOf(PdfTextError);
    await expect(extractPdfText(new Uint8Array(MAX_PDF_BYTES + 1))).rejects.toThrow(/too large/);
  });

  // Codex review #770: a time limit, and no code generated from a PDF.
  it("a read that never finishes is given up on with a plain refusal", async () => {
    vi.useFakeTimers();
    try {
      const pending = withinTime(new Promise<never>(() => undefined), 15_000);
      const check = expect(pending).rejects.toThrow(/took too long/);
      await vi.advanceTimersByTimeAsync(15_001);
      await check;
    } finally {
      vi.useRealTimers();
    }
    await expect(withinTime(Promise.resolve("done"), 1_000)).resolves.toBe("done");
  });

  it("the pinned pdf.js build has no eval or new Function path for a PDF to reach", () => {
    const bundle = readFileSync(join(process.cwd(), "node_modules/unpdf/dist/pdfjs.mjs"), "utf8");
    expect(bundle).not.toMatch(/\bnew Function\s*\(|\beval\s*\(/);
    expect(readFileSync(join(process.cwd(), "lib/rfq-intake/pdf-text.ts"), "utf8")).toMatch(/isEvalSupported: false/);
  });

  it("tidies control characters and long text", () => {
    expect(tidyText("a\u0000b  \t c\n\n\n\nd").text).toBe("a b c\n\nd");
    expect(tidyText("x".repeat(30), 10)).toEqual({ text: "x".repeat(10), truncated: true });
  });
});

describe("drawing revisions", () => {
  it("reads Rev B, Rev. B, REV-C, rev_2, Revision 3 and DRW_RevB", () => {
    expect(detectRevision("DRW-100 Rev B.pdf")).toBe("B");
    expect(detectRevision("Rev. b")).toBe("B");
    expect(detectRevision("BRK-7 REV-C.pdf")).toBe("C");
    expect(detectRevision("part_rev_2.pdf")).toBe("2");
    expect(detectRevision("Revision 3 attached")).toBe("3");
    expect(detectRevision("DRW-100_RevB.pdf")).toBe("B");
    expect(detectRevision("RevAB")).toBe("AB");
  });

  it("never reads one from review, revised, prevent or a bare letter", () => {
    for (const text of ["Please review the drawing", "Revised quote please", "prevent burrs", "Part B.pdf", "Revenue report"]) expect(detectRevision(text)).toBeNull();
  });

  // Neon on #770: "No" and "of" were read as revision labels ("Rev No 2" gave NO, "Revision of DRW-100" gave OF, "old revs" gave S).
  it("reads 'Rev No 2' as 2, and never an English word as a label", () => {
    expect(detectRevision("DRW-100 Rev No 2")).toBe("2");
    expect(detectRevision("DRW-100 Rev No. 2")).toBe("2");
    expect(detectRevision("DRW-100 Revision No 3.pdf")).toBe("3");
    expect(detectRevision("DRW-100 Rev #4")).toBe("4");
    expect(detectRevision("DRW-100 RevB.pdf")).toBe("B");
    expect(detectRevision("DRW-100 Rev2.pdf")).toBe("2");
    for (const text of ["Revision of DRW-100", "DRW-100 old revs", "DRW-100 rev to follow", "DRW-100 Rev No", "Revision in progress", "DRW-100 revisions", "reverse side", "Rev"]) {
      expect(detectRevision(text), text).toBeNull();
    }
    expect(detectRevision("Revision of DRW-100, now Rev C")).toBe("C");
    expect(drawingBase("DRW-100 Rev No 2.pdf")).toBe("drw100");
  });

  it("a file named 'DRW-100 Rev No 2.pdf' is Rev 2 of DRW-100 (and a plain 'Revision of ...' name gives no suggestion)", () => {
    const current = [{ id: "d1", ref: "DRW-100", fileName: "DRW-100 Rev 1.pdf", revision: "1" }];
    expect(supersedeSuggestion(current, { name: "DRW-100 Rev No 2.pdf" })).toMatchObject({ drawingId: "d1", from: "1", to: "2" });
    expect(supersedeSuggestion(current, { name: "Revision of DRW-100.pdf" })).toBeNull();
  });

  // Neon on #770: a drawing carried over from a quote has revision null but says "Rev C" in its ref or file name.
  it("a drawing with no stored revision is compared with the one its ref or file name says", () => {
    const current = [{ id: "d1", ref: "DRW-100 Rev C", fileName: "DRW-100 Rev C.pdf", revision: null }];
    expect(supersedeSuggestion(current, { name: "DRW-100 Rev B.pdf" })).toBeNull();
    expect(supersedeSuggestion(current, { name: "DRW-100 Rev C.pdf" })).toBeNull();
    expect(supersedeSuggestion(current, { name: "DRW-100 Rev D.pdf" })).toMatchObject({ from: "C", to: "D", preTick: false });
    // Only the file name says it.
    expect(supersedeSuggestion([{ id: "d1", ref: "DRW-100", fileName: "DRW-100_RevC.pdf", revision: null }], { name: "DRW-100 Rev B.pdf" })).toBeNull();
    // Nothing to compare with: still offered (never pre-ticked), as before.
    expect(supersedeSuggestion([{ id: "d1", ref: "DRW-100", fileName: "DRW-100.pdf", revision: null }], { name: "DRW-100 Rev B.pdf" })).toEqual({ drawingId: "d1", ref: "DRW-100", from: null, to: "B", preTick: false });
  });

  it("takes the file name first, then the subject", () => {
    expect(detectRevision("DRW-100.pdf", "RFQ: DRW-100 Rev D")).toBe("D");
    expect(detectRevision("DRW-100 Rev E.pdf", "RFQ: DRW-100 Rev D")).toBe("E");
  });

  it("compares drawings without extension, revision, case or punctuation", () => {
    expect(drawingBase("DRW-100_RevB.pdf")).toBe("drw100");
    expect(drawingBase("drw 100 rev a")).toBe("drw100");
    expect(drawingBase("Bracket (left).pdf")).toBe("bracketleft");
  });

  it("suggests superseding the job's current drawing of the same name with the new revision", () => {
    const current = [
      { id: "d1", ref: "DRW-100", fileName: "DRW-100 Rev A.pdf", revision: "A" },
      { id: "d2", ref: "BRK-7", fileName: "BRK-7.pdf", revision: null },
    ];
    expect(supersedeSuggestion(current, { name: "DRW-100_RevB.pdf" })).toEqual({ drawingId: "d1", ref: "DRW-100", from: "A", to: "B", preTick: true });
    expect(supersedeSuggestion(current, { name: "BRK-7.pdf", subject: "Updated drawing BRK-7 Rev 2" })).toEqual({ drawingId: "d2", ref: "BRK-7", from: null, to: "2", preTick: false });
    // Already that revision, no label, or no matching drawing: nothing.
    expect(supersedeSuggestion(current, { name: "DRW-100 Rev A.pdf" })).toBeNull();
    expect(supersedeSuggestion(current, { name: "DRW-100.pdf" })).toBeNull();
    expect(supersedeSuggestion(current, { name: "OTHER-9 Rev C.pdf" })).toBeNull();
  });

  // Codex review #770.
  it("never suggests an older revision (C on the job, B arrives) or the same one", () => {
    const current = [{ id: "d1", ref: "DRW-100", fileName: "DRW-100 Rev C.pdf", revision: "C" }];
    expect(supersedeSuggestion(current, { name: "DRW-100 Rev B.pdf" })).toBeNull();
    expect(supersedeSuggestion(current, { name: "DRW-100 Rev C.pdf" })).toBeNull();
    expect(supersedeSuggestion(current, { name: "DRW-100 Rev D.pdf" })).toMatchObject({ to: "D", from: "C", preTick: true });
    // 10 is after 9, AA after Z.
    expect(supersedeSuggestion([{ id: "n", ref: "P-1", fileName: "P-1 Rev 10.pdf", revision: "10" }], { name: "P-1 Rev 9.pdf" })).toBeNull();
    expect(supersedeSuggestion([{ id: "n", ref: "P-1", fileName: "P-1 Rev 9.pdf", revision: "9" }], { name: "P-1 Rev 10.pdf" })).toMatchObject({ to: "10" });
    expect(supersedeSuggestion([{ id: "z", ref: "P-2", fileName: "P-2 Rev Z.pdf", revision: "Z" }], { name: "P-2 Rev AA.pdf" })).toMatchObject({ to: "AA" });
    // Letters against digits can't be ordered: nothing suggested.
    expect(supersedeSuggestion([{ id: "m", ref: "P-3", fileName: "P-3 Rev B.pdf", revision: "B" }], { name: "P-3 Rev 2.pdf" })).toBeNull();
  });

  it("the subject's revision is never applied to a different drawing", () => {
    const current = [{ id: "d1", ref: "DRW-100", fileName: "DRW-100 Rev A.pdf", revision: "A" }, { id: "d2", ref: "BRK-7", fileName: "BRK-7.pdf", revision: null }];
    // The subject is about BRK-7; the attached file is DRW-100 with no revision in its name.
    expect(supersedeSuggestion(current, { name: "DRW-100.pdf", subject: "Updated drawing BRK-7 Rev C" })).toBeNull();
    // BRK-70 is not BRK-7.
    expect(supersedeSuggestion(current, { name: "BRK-7.pdf", subject: "BRK-70 Rev 3" })).toBeNull();
    // The subject names DRW-100: a suggestion, but the person ticks it.
    expect(supersedeSuggestion(current, { name: "DRW-100.pdf", subject: "DRW-100 now Rev B" })).toEqual({ drawingId: "d1", ref: "DRW-100", from: "A", to: "B", preTick: false });
  });

  // ChatGPT web review #770 M1: a name that goes on after the revision ("Sheet 2", "RIGHT") keeps that part.
  it("keeps what follows the revision, so Sheet 2 goes to Sheet 2 and RIGHT to RIGHT", () => {
    expect(drawingBase("DRW-100 Rev B Sheet 2.pdf")).toBe("drw100sheet2");
    expect(drawingBase("DRW100RevB.pdf")).toBe("drw100");
    const sheets = [
      { id: "s1", ref: "DRW-100 Rev A Sheet 1", fileName: "DRW-100 Rev A Sheet 1.pdf", revision: "A" },
      { id: "s2", ref: "DRW-100 Rev A Sheet 2", fileName: "DRW-100 Rev A Sheet 2.pdf", revision: "A" },
    ];
    expect(supersedeSuggestion(sheets, { name: "DRW-100 Rev B Sheet 2.pdf" })).toEqual({ drawingId: "s2", ref: "DRW-100 Rev A Sheet 2", from: "A", to: "B", preTick: true });
    const hands = [
      { id: "l", ref: "BRK100 Rev A LEFT", fileName: "BRK100 Rev A LEFT.pdf", revision: "A" },
      { id: "r", ref: "BRK100 Rev A RIGHT", fileName: "BRK100 Rev A RIGHT.pdf", revision: "A" },
    ];
    expect(supersedeSuggestion(hands, { name: "BRK100 Rev B RIGHT.pdf" })).toMatchObject({ drawingId: "r", to: "B" });
    // A file that doesn't say which sheet: no suggestion.
    expect(supersedeSuggestion(sheets, { name: "DRW-100 Rev B.pdf" })).toBeNull();
  });

  it("two current drawings that fold to the same name: unsure, so no suggestion", () => {
    const twins = [
      { id: "a", ref: "DRW-100", fileName: "DRW-100 Rev A.pdf", revision: "A" },
      { id: "b", ref: "DRW 100", fileName: "drw_100.pdf", revision: "A" },
    ];
    expect(supersedeSuggestion(twins, { name: "DRW-100 Rev B.pdf" })).toBeNull();
    // Two labels in the file's own name: unsure too.
    expect(supersedeSuggestion([twins[0]], { name: "DRW-100 Rev B was Rev A.pdf" })).toBeNull();
  });

  // ChatGPT web review #770 M2: a subject naming two drawings.
  it("uses the subject only when it holds exactly one revision label", () => {
    const current = [{ id: "d1", ref: "DRW-100", fileName: "DRW-100 Rev A.pdf", revision: "A" }];
    expect(supersedeSuggestion(current, { name: "DRW-100.pdf", subject: "BRK-7 Rev D and DRW-100 Rev B" })).toBeNull();
    expect(supersedeSuggestion(current, { name: "DRW-100.pdf", subject: "Updated DRW-100 Rev B" })).toEqual({ drawingId: "d1", ref: "DRW-100", from: "A", to: "B", preTick: false });
  });

  // Review of #770 (follow-up): pre-tick only when the drawing number is written the same.
  it("does not pre-tick when the numbers are written differently though they fold to the same", () => {
    const written = [{ id: "d1", ref: "AB-12", fileName: "AB-12 Rev A.pdf", revision: "A" }];
    expect(supersedeSuggestion(written, { name: "AB-12 Rev B.pdf" })).toMatchObject({ drawingId: "d1", to: "B", preTick: true });
    expect(supersedeSuggestion(written, { name: "AB_12_RevB.pdf" })).toMatchObject({ preTick: false });
    expect(supersedeSuggestion(written, { name: "A-B12 Rev B.pdf" })).toMatchObject({ drawingId: "d1", to: "B", preTick: false });
    expect(supersedeSuggestion(written, { name: "AB12 Rev B.pdf" })).toMatchObject({ preTick: false });
  });

  it("orders revision labels", () => {
    expect(compareRevisions("B", "A")).toBe(1);
    expect(compareRevisions("a", "B")).toBe(-1);
    expect(compareRevisions("AA", "Z")).toBe(1);
    expect(compareRevisions("10", "9")).toBe(1);
    expect(compareRevisions("2", "2")).toBe(0);
    expect(compareRevisions("B", "2")).toBeNull();
  });
});
