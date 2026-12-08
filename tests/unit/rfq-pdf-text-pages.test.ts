/**
 * Neon on #770: the PDF's text is read a page at a time and reading stops once the 20,000-character cap is reached; before, up to 50 pages
 * were extracted in full first. The real pdf.js reads real (built here) PDFs; only getPage is counted.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const asked: number[] = [];
vi.mock("unpdf", async (importOriginal) => {
  const real = await importOriginal<typeof import("unpdf")>();
  return {
    ...real,
    getResolvedPDFJS: async () => {
      const lib = await real.getResolvedPDFJS();
      return {
        ...lib,
        getDocument: (options: Parameters<typeof lib.getDocument>[0]) => {
          const task = lib.getDocument(options);
          const promise = task.promise.then((pdf) => {
            const getPage = pdf.getPage.bind(pdf);
            pdf.getPage = (number: number) => { asked.push(number); return getPage(number); };
            return pdf;
          });
          return { promise, destroy: () => task.destroy() };
        },
      };
    },
  };
});

import { MAX_PDF_PAGES, MAX_PDF_TEXT, extractPdfText } from "@/lib/rfq-intake/pdf-text";

/** A PDF with one page per entry of `pages` (each a list of text lines), Helvetica, a correct cross-reference table. */
function pdfPages(pages: string[][]): Uint8Array {
  const esc = (s: string) => s.replace(/[\\()]/g, (c) => `\\${c}`);
  const objects: string[] = ["<< /Type /Catalog /Pages 2 0 R >>", ""];
  const kids: number[] = [];
  const fontObj = 3 + pages.length * 2;
  pages.forEach((lines, i) => {
    const pageObj = 3 + i * 2;
    kids.push(pageObj);
    const stream = `BT /F1 6 Tf 20 780 Td 7 TL ${lines.map((l) => `(${esc(l)}) Tj T*`).join(" ")} ET`;
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${pageObj + 1} 0 R /Resources << /Font << /F1 ${fontObj} 0 R >> >> >>`);
    objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  });
  objects.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  objects[1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(" ")}] /Count ${pages.length} >>`;
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((body, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${body}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}

const heavyPage = (tag: string) => Array.from({ length: 100 }, (_, i) => `${tag} line ${i} ${"word ".repeat(9)}`);

describe("reading a text-heavy PDF", () => {
  it("stops at the cap: pages after it are never asked for", async () => {
    asked.length = 0;
    const out = await extractPdfText(pdfPages(Array.from({ length: MAX_PDF_PAGES }, (_, i) => heavyPage(`P${i + 1}`))));
    expect(out.truncated).toBe(true);
    expect(out.text.length).toBeLessThanOrEqual(MAX_PDF_TEXT);
    expect(out.pages).toBe(MAX_PDF_PAGES);
    expect(out.scanned).toBe(false);
    expect(asked.length).toBeLessThan(10);
    expect(asked).toEqual(asked.map((_, i) => i + 1));
    expect(out.text).toContain("P1 line 0");
    expect(out.text).not.toContain("P50 ");
  });

  it("a small multi-page PDF is read in full, in page order, and is not truncated", async () => {
    asked.length = 0;
    const out = await extractPdfText(pdfPages([["Sheet one DRW-9 Rev A"], ["Sheet two Qty 5 off"], ["Sheet three Material: 6082-T6"]]));
    expect(asked).toEqual([1, 2, 3]);
    expect(out.truncated).toBe(false);
    expect(out.pages).toBe(3);
    expect(out.text.indexOf("Sheet one")).toBeLessThan(out.text.indexOf("Sheet two"));
    expect(out.text).toContain("Sheet three Material: 6082-T6");
  });
});
