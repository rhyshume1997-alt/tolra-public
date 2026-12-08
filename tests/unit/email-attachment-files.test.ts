/** Plain rules for e-mail attachments (lib/rfq-intake/attachment-files.ts): the type comes from the bytes; unknown types always download. */
import { describe, expect, it } from "vitest";

import { ATTACHMENT_ID, MAX_STORED_BYTES, contentDisposition, formatSize, looksStorable, safeFileName, servedHeaders, sniffType, storeRefusal } from "@/lib/rfq-intake/attachment-files";

const bytes = (...values: number[]) => new Uint8Array(values);
const text = (s: string) => new TextEncoder().encode(s);

describe("sniffType", () => {
  it("knows PDF, PNG, JPEG and WebP by their first bytes", () => {
    expect(sniffType(text("%PDF-1.7\n..."))).toBe("application/pdf");
    expect(sniffType(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0))).toBe("image/png");
    expect(sniffType(bytes(0xff, 0xd8, 0xff, 0xe0))).toBe("image/jpeg");
    expect(sniffType(text("RIFF\u0000\u0000\u0000\u0000WEBPVP8 "))).toBe("image/webp");
  });

  it("anything else (HTML, a STEP file, a renamed script, too short) is unknown", () => {
    expect(sniffType(text("<html><script>alert(1)</script>"))).toBeNull();
    expect(sniffType(text("ISO-10303-21;\nHEADER;"))).toBeNull();
    expect(sniffType(text("%PD"))).toBeNull();
    expect(sniffType(text("RIFF\u0000\u0000\u0000\u0000WAVE"))).toBeNull();
    expect(sniffType(new Uint8Array())).toBeNull();
  });
});

describe("serving an opened file", () => {
  it("a real PDF or image opens inline with its sniffed type", () => {
    const h = servedHeaders("Drawing Rev B.pdf", text("%PDF-1.4"));
    expect(h["Content-Type"]).toBe("application/pdf");
    expect(h["Content-Disposition"]).toMatch(/^inline; filename="Drawing Rev B.pdf"/);
    expect(h["X-Content-Type-Options"]).toBe("nosniff");
    expect(h["Content-Security-Policy"]).toMatch(/^sandbox/);
    expect(h["Cache-Control"]).toBe("private, no-store");
  });

  it("an HTML file named .pdf, or a STEP file, downloads as plain bytes and never runs", () => {
    for (const [name, body] of [["invoice.pdf", "<html><script>x</script>"], ["part.step", "ISO-10303-21;"]]) {
      const h = servedHeaders(name, text(body));
      expect(h["Content-Type"]).toBe("application/octet-stream");
      expect(h["Content-Disposition"]).toMatch(/^attachment;/);
    }
  });

  it("the file name can't break out of the header", () => {
    expect(contentDisposition('a"b\r\nX: y.pdf', false)).not.toMatch(/[\r\n]/);
    expect(contentDisposition('a"b.pdf', false)).toContain('filename="a_b.pdf"');
  });
});

describe("keeping a file in Tolra", () => {
  it("only PDF and images up to 20 MB, with a plain reason otherwise", () => {
    expect(storeRefusal("application/pdf", 1000, "a.pdf")).toBeNull();
    expect(storeRefusal(null, 1000, "part.step")).toMatch(/only PDF, PNG, JPEG or WebP/);
    expect(storeRefusal("image/png", MAX_STORED_BYTES + 1, "big.png")).toMatch(/20 MB/);
    expect(looksStorable("Drawing.PDF", 10)).toBe(true);
    expect(looksStorable("part.step", 10)).toBe(false);
    expect(looksStorable("big.pdf", MAX_STORED_BYTES + 1)).toBe(false);
  });

  it("names are safe for a storage path", () => {
    expect(safeFileName("../../etc/passwd")).toBe("_.._etc_passwd");
    expect(safeFileName("Drawing (Rev B).pdf")).toBe("Drawing (Rev B).pdf");
    expect(safeFileName("")).toBe("attachment");
    expect(safeFileName("a".repeat(300) + ".pdf").length).toBe(120);
  });

  // Neon on #767: ". .." became ".." (a path segment) because the dots were stripped before the cut and the trim after.
  it("never returns a dot-only name such as ..", () => {
    for (const name of [". ..", "..", ".", "...", " . ", ". . .", "." + " ".repeat(130) + "..", "x".repeat(200) + "/.."]) {
      const safe = safeFileName(name);
      expect(safe, JSON.stringify(name)).not.toMatch(/^\.*$/);
    }
    expect(safeFileName(". ..")).toBe("attachment");
    expect(safeFileName("..")).toBe("attachment");
    expect(safeFileName(".hidden.pdf")).toBe("hidden.pdf");
  });

  it("a long name keeps its extension and never starts with a dot after the cut", () => {
    const safe = safeFileName("." + "a".repeat(300) + ".pdf");
    expect(safe.endsWith(".pdf")).toBe(true);
    expect(safe.length).toBeLessThanOrEqual(120);
    expect(safe.startsWith(".")).toBe(false);
    expect(safeFileName("b".repeat(119) + "." + "c".repeat(50))).not.toMatch(/^\./);
  });

  it("a name with half a surrogate pair still gives a header (encodeURIComponent would throw)", () => {
    const lone = "Plan \uD83D" + ".pdf";
    expect(() => servedHeaders(lone, text("%PDF-1.4"))).not.toThrow();
    expect(() => servedHeaders("\uDE00x.pdf", text("%PDF-1.4"))).not.toThrow();
    expect(servedHeaders(lone, text("%PDF-1.4"))["Content-Disposition"]).toContain("filename*=UTF-8''Plan%20%EF%BF%BD.pdf");
    // A whole pair is kept as it was.
    expect(servedHeaders("Plan \uD83D\uDE00.pdf", text("%PDF-1.4"))["Content-Disposition"]).toContain("%F0%9F%98%80");
  });

  it("attachment ids are base64-like text only", () => {
    expect(ATTACHMENT_ID.test("AAMkAGI2THVSAAA=")).toBe(true);
    expect(ATTACHMENT_ID.test("a/b+c_d-e=")).toBe(true);
    expect(ATTACHMENT_ID.test("x?y")).toBe(false);
    expect(ATTACHMENT_ID.test("")).toBe(false);
    expect(formatSize(1536)).toBe("2 KB");
    expect(formatSize(3 * 1048576)).toBe("3.0 MB");
  });
});
