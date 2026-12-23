/**
 * BOUNDARY (modules 4 and 7): making several PDFs in one go (lib/pdf-batch) and joining them for one print (lib/pdf-merge). The PDFs are real
 * ones made by the app's own library, and the joined file is read back page by page. Made-up documents only.
 */
import { createElement, type ReactElement } from "react";
import { Document, Page, renderToBuffer, Text } from "@react-pdf/renderer";
import { extractText, getDocumentProxy } from "unpdf";
import { beforeEach, describe, expect, it, vi } from "vitest";

const audit = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("@/lib/audit", () => ({ auditEvent: audit }));
const render = vi.hoisted(() => ({ blob: vi.fn() }));
vi.mock("@/lib/download-pdf", async (original) => ({ ...(await original<typeof import("@/lib/download-pdf")>()), pdfBlob: render.blob }));

import { auditPdfsHandedOver, buildPdfBatch, MAX_PDF_BATCH, pdfBatchProblem, PDFS_AT_ONCE } from "@/lib/pdf-batch";
import { mergePdfs } from "@/lib/pdf-merge";
import { ValidationError } from "@/lib/validation/schemas";

const noun = { one: "invoice", many: "invoices" };
const describeRef = (ref: string) => ({ label: ref, filename: `invoice-${ref}.pdf`, entityTable: "invoices" as const, entityId: ref });
const refs = (count: number) => Array.from({ length: count }, (_, i) => `INV-${i + 1}`);
const element = (ref: string) => createElement("div", { id: ref }) as ReactElement;
const wait = (ms: number) => new Promise((resolve) => { setTimeout(resolve, ms); });

beforeEach(() => {
  audit.mockClear();
  render.blob.mockReset().mockImplementation(async (made: ReactElement<{ id: string }>) => new Blob([`%PDF-1.3 ${made.props.id}`]));
});

describe("making several PDFs", () => {
  it("makes each once, a few at a time, in ticked order with its own content, and counts them", async () => {
    let now = 0;
    let most = 0;
    const seen: string[] = [];
    const progress: number[] = [];
    const items = refs(11);
    const result = await buildPdfBatch({
      items, describe: describeRef, noun, onProgress: (done, total) => { expect(total).toBe(11); progress.push(done); },
      build: async (ref) => { seen.push(ref); most = Math.max(most, ++now); await wait(ref === "INV-1" ? 40 : 2); now--; return element(ref); },
    });
    if (result.status !== "done") throw new Error("not done");
    expect(seen).toEqual(items);
    expect(most).toBe(PDFS_AT_ONCE);
    expect(progress).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    expect(result.failed).toEqual([]);
    expect(result.built.map((file) => [file.label, file.filename, new TextDecoder().decode(file.bytes)])).toEqual(items.map((ref) => [ref, `invoice-${ref}.pdf`, `%PDF-1.3 ${ref}`]));
  });

  it("does up to 50; more is refused with how many to untick, and nothing is made", async () => {
    expect(pdfBatchProblem(0, noun)).toBe("Select at least one invoice first");
    expect(pdfBatchProblem(MAX_PDF_BATCH, noun)).toBeNull();
    const build = vi.fn(async (ref: string) => element(ref));
    await expect(buildPdfBatch({ items: refs(63), describe: describeRef, noun, build })).rejects.toThrow("You can do 50 invoices in one go and 63 are ticked. Untick 13, then do those in a second go.");
    expect(build).not.toHaveBeenCalled();
  });

  it("names every one that failed with the reason, and still makes the others", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    render.blob.mockImplementation(async (made: ReactElement<{ id: string }>) => new Blob([made.props.id === "INV-4" ? "" : "%PDF-1.3"]));
    const result = await buildPdfBatch({
      items: refs(5), describe: describeRef, noun,
      build: async (ref) => { if (ref === "INV-2") throw new ValidationError("This invoice has no line items, so there is nothing to print."); return element(ref); },
    });
    if (result.status !== "done") throw new Error("not done");
    expect(result.built.map((file) => file.label)).toEqual(["INV-1", "INV-3", "INV-5"]);
    expect(result.failed.map((file) => [file.label, file.reason])).toEqual([
      ["INV-2", "This invoice has no line items, so there is nothing to print."],
      ["INV-4", "Couldn't generate the PDF. Try again."],
    ]);
  });

  it("Cancel answers at once, starts no more and gives nothing back", async () => {
    const control = new AbortController();
    const release: Array<() => void> = [];
    const progress = vi.fn();
    const build = vi.fn((ref: string) => new Promise<ReactElement>((resolve) => { release.push(() => resolve(element(ref))); }));
    const batch = buildPdfBatch({ items: refs(20), describe: describeRef, noun, build, signal: control.signal, onProgress: progress });
    control.abort();
    expect(await batch).toEqual({ status: "cancelled" });
    release.forEach((go) => go());
    await wait(10);
    expect(build).toHaveBeenCalledTimes(PDFS_AT_ONCE);
    expect(progress).toHaveBeenCalledTimes(1);
    expect(await buildPdfBatch({ items: refs(2), describe: describeRef, noun, build, signal: control.signal })).toEqual({ status: "cancelled" });
    expect(build).toHaveBeenCalledTimes(PDFS_AT_ONCE);
  });

  it("making them records nothing; handing them over records each as a single download does", async () => {
    const result = await buildPdfBatch({ items: refs(2), describe: describeRef, noun, build: async (ref) => element(ref) });
    expect(audit).not.toHaveBeenCalled();
    if (result.status === "done") auditPdfsHandedOver(result.built);
    expect(audit.mock.calls).toEqual(refs(2).map((ref) => [{ action: "DOWNLOAD_PDF", entityTable: "invoices", entityId: ref, metadata: { filename: `invoice-${ref}.pdf` } }]));
  });
});

describe("joining PDFs for one print", () => {
  const real = async (ref: string, pages: number) => new Uint8Array(await renderToBuffer(
    createElement(Document, null, Array.from({ length: pages }, (_, i) => createElement(Page, { key: i, size: "A4" }, createElement(Text, null, `${ref} sheet ${i + 1}`)))),
  ));

  it("keeps every page of each, in order, and leaves the originals usable", async () => {
    const files = [await real("INV-1", 1), await real("INV-2", 3), await real("INV-3", 1)];
    const before = files.map((file) => file.length);
    const joined = await mergePdfs(files);
    const { text } = await extractText(await getDocumentProxy(joined), { mergePages: false });
    expect(text.map((page) => page.trim())).toEqual(["INV-1 sheet 1", "INV-2 sheet 1", "INV-2 sheet 2", "INV-2 sheet 3", "INV-3 sheet 1"]);
    expect(files.map((file) => file.length)).toEqual(before);
  });

  it("a file that isn't a PDF stops the join, never a short print", async () => {
    await expect(mergePdfs([await real("INV-1", 1), new TextEncoder().encode("not a pdf")])).rejects.toThrow();
    await expect(mergePdfs([])).rejects.toThrow();
  });
});
