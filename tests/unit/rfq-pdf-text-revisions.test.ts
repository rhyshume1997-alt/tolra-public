/**
 * Addenda e and j: the text of an attached PDF (lib/rfq-intake/pdf-text.ts, unpdf), and drawing revisions read from a file name or
 * subject with the supersede suggestion (lib/rfq-intake/revisions.ts). The PDFs are built here, byte for byte; nothing is fetched.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { MAX_PDF_BYTES, PdfTextError, extractPdfText, tidyText } from "@/lib/rfq-intake/pdf-text";
import { detectRevision, drawingBase, supersedeSuggestion } from "@/lib/rfq-intake/revisions";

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
    expect(supersedeSuggestion(current, { name: "DRW-100_RevB.pdf" })).toEqual({ drawingId: "d1", ref: "DRW-100", from: "A", to: "B" });
    expect(supersedeSuggestion(current, { name: "BRK-7.pdf", subject: "Updated drawing BRK-7 Rev 2" })).toEqual({ drawingId: "d2", ref: "BRK-7", from: null, to: "2" });
    // Already that revision, no label, or no matching drawing: nothing.
    expect(supersedeSuggestion(current, { name: "DRW-100 Rev A.pdf" })).toBeNull();
    expect(supersedeSuggestion(current, { name: "DRW-100.pdf" })).toBeNull();
    expect(supersedeSuggestion(current, { name: "OTHER-9 Rev C.pdf" })).toBeNull();
  });
});
