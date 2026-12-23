// @vitest-environment jsdom
/**
 * BOUNDARY (modules 4 and 7): the two buttons as an office user presses them (components/pdf-batch-actions): what is saved or opened, what the
 * box says when a PDF can't be made, and that Cancel leaves nothing. Made-up documents only.
 */
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { unzipSync } from "fflate";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ audit: vi.fn(async () => undefined), blob: vi.fn(), merge: vi.fn(), profile: vi.fn(), success: vi.fn(), error: vi.fn() }));
vi.mock("@/lib/audit", () => ({ auditEvent: mocks.audit }));
vi.mock("@/lib/download-pdf", async (original) => ({ ...(await original<typeof import("@/lib/download-pdf")>()), pdfBlob: mocks.blob }));
vi.mock("@/lib/pdf-merge", () => ({ mergePdfs: mocks.merge }));
vi.mock("@/lib/company", async (original) => ({ ...(await original<typeof import("@/lib/company")>()), requireCompanyProfile: mocks.profile }));
vi.mock("sonner", () => ({ toast: { success: mocks.success, error: mocks.error, info: vi.fn() } }));

import { PdfBatchActions } from "@/components/pdf-batch-actions";
import { ValidationError } from "@/lib/validation/schemas";

const profile = { name: "Acme Example Ltd" };
let root: Root;
let saved: Array<{ name: string; blob: Blob }>;
let blobs: Map<string, Blob>;
const open = vi.fn();
const build = vi.fn();
const box = () => document.querySelector<HTMLElement>('[role="dialog"]');
const button = (name: string) => [...document.querySelectorAll("button")].find((b) => b.textContent === name);
const settle = () => act(async () => { for (let i = 0; i < 30; i++) await new Promise((resolve) => { setTimeout(resolve, 1); }); });
const press = async (name: string) => { await act(async () => { button(name)!.click(); }); await settle(); };
const draw = (items: string[]) => act(async () => {
  root.render(createElement(PdfBatchActions<string>, {
    items, build, noun: { one: "invoice", many: "invoices" }, zipName: "Invoices",
    describe: (ref) => ({ label: ref, filename: `invoice-${ref}.pdf`, entityTable: "invoices", entityId: ref }),
  }));
});
const audited = () => (mocks.audit.mock.calls as unknown as Array<[{ action: string; entityId: string }]>).map(([event]) => `${event.action} ${event.entityId}`);
/** jsdom's Blob has no arrayBuffer(). */
const bytesOf = (blob: Blob) => new Promise<Uint8Array>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
  reader.onerror = () => reject(reader.error);
  reader.readAsArrayBuffer(blob);
});

beforeAll(() => { (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true; });
beforeEach(async () => {
  vi.clearAllMocks();
  saved = [];
  blobs = new Map();
  URL.createObjectURL = vi.fn((blob: Blob) => { const url = `blob:test/${blobs.size}`; blobs.set(url, blob); return url; }) as typeof URL.createObjectURL;
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { saved.push({ name: this.download, blob: blobs.get(this.href)! }); });
  vi.stubGlobal("open", open);
  open.mockReturnValue({});
  mocks.profile.mockResolvedValue(profile);
  build.mockImplementation(async (ref: string) => createElement("div", { id: ref }));
  mocks.blob.mockImplementation(async (made: ReactElement<{ id: string }>) => ({ arrayBuffer: async () => new TextEncoder().encode(`%PDF-1.3 ${made.props.id}`).buffer }));
  mocks.merge.mockResolvedValue(new TextEncoder().encode("%PDF-joined"));
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await draw(["INV-1", "INV-2", "INV-3"]);
});
afterEach(async () => { await act(async () => root.unmount()); document.body.replaceChildren(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const failSecond = () => build.mockImplementation(async (ref: string) => {
  if (ref === "INV-2") throw new ValidationError("This invoice has no line items, so there is nothing to print.");
  return createElement("div", { id: ref });
});

describe("Download PDFs (.zip)", () => {
  it("saves one .zip with each ticked PDF, and records each download", async () => {
    await press("Download PDFs (.zip)");
    expect(saved).toHaveLength(1);
    expect(saved[0].name).toMatch(/^Invoices \d{4}-\d{2}-\d{2}\.zip$/);
    const files = unzipSync(await bytesOf(saved[0].blob));
    expect(Object.entries(files).map(([name, data]) => [name, new TextDecoder().decode(data)])).toEqual(["INV-1", "INV-2", "INV-3"].map((ref) => [`invoice-${ref}.pdf`, `%PDF-1.3 ${ref}`]));
    expect(audited()).toEqual(["DOWNLOAD_PDF INV-1", "DOWNLOAD_PDF INV-2", "DOWNLOAD_PDF INV-3"]);
    expect(mocks.profile).toHaveBeenCalledTimes(1);
    expect(build).toHaveBeenCalledWith("INV-1", profile);
    expect(box()).toBeNull();
  });

  it("one that can't be made: nothing is saved until the person has seen which is missing and asks for the rest", async () => {
    failSecond();
    await press("Download PDFs (.zip)");
    expect(saved).toEqual([]);
    expect(audited()).toEqual([]);
    expect(box()!.textContent).toContain("1 of 3 invoices couldn't be made into a PDF");
    expect([...box()!.querySelectorAll("li")].map((li) => li.textContent)).toEqual(["INV-2: This invoice has no line items, so there is nothing to print."]);
    await press("Download the other 2 (.zip)");
    expect(Object.keys(unzipSync(await bytesOf(saved[0].blob)))).toEqual(["invoice-INV-1.pdf", "invoice-INV-3.pdf"]);
    expect(mocks.success).toHaveBeenCalledWith("2 invoices downloaded in one .zip. Not in it: INV-2");
    expect(audited()).toEqual(["DOWNLOAD_PDF INV-1", "DOWNLOAD_PDF INV-3"]);
  });

  it("none can be made: says so for each and offers nothing", async () => {
    build.mockRejectedValue(new ValidationError("No lines."));
    await press("Download PDFs (.zip)");
    expect(box()!.querySelectorAll("li")).toHaveLength(3);
    expect(box()!.textContent).toContain("There is nothing to download or print.");
    expect(button("Cancel")).toBeUndefined();
  });

  it("Cancel while they are being made saves and records nothing, and the buttons work again", async () => {
    const release: Array<() => void> = [];
    build.mockImplementation((ref: string) => new Promise((resolve) => { release.push(() => resolve(createElement("div", { id: ref }))); }));
    await press("Download PDFs (.zip)");
    expect(box()!.textContent).toContain("0 of 3 done");
    await press("Cancel");
    release.forEach((go) => go());
    await settle();
    expect(box()).toBeNull();
    expect([saved, audited()]).toEqual([[], []]);
    build.mockImplementation(async (ref: string) => createElement("div", { id: ref }));
    await press("Download PDFs (.zip)");
    expect(saved).toHaveLength(1);
  });

  it("none ticked, or more than 50, is said and nothing starts", async () => {
    await draw([]);
    await press("Download PDFs (.zip)");
    await draw(Array.from({ length: 51 }, (_, i) => `INV-${i}`));
    await press("Print selected PDFs");
    expect(mocks.error.mock.calls).toEqual([["Select at least one invoice first"], ["You can do 50 invoices in one go and 51 are ticked. Untick 1, then do those in a second go."]]);
    expect(build).not.toHaveBeenCalled();
  });

  it("the company details can't be read: one message, nothing made", async () => {
    mocks.profile.mockRejectedValue(new Error("nope"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await press("Download PDFs (.zip)");
    expect(mocks.error).toHaveBeenCalledTimes(1);
    expect(box()).toBeNull();
    expect(build).not.toHaveBeenCalled();
  });
});

describe("Print selected PDFs", () => {
  it("joins them in ticked order and opens one tab, only when the person presses Open", async () => {
    await press("Print selected PDFs");
    const [files] = mocks.merge.mock.calls[0] as [Uint8Array[]];
    expect(files.map((file) => new TextDecoder().decode(file))).toEqual(["%PDF-1.3 INV-1", "%PDF-1.3 INV-2", "%PDF-1.3 INV-3"]);
    expect(open).not.toHaveBeenCalled();
    expect(audited()).toEqual([]);
    expect(box()!.textContent).toContain("3 invoices ready to print");
    await press("Open 3 to print");
    expect(open).toHaveBeenCalledTimes(1);
    const opened = blobs.get(open.mock.calls[0][0])!;
    expect(opened.type).toBe("application/pdf");
    expect(new TextDecoder().decode(await bytesOf(opened))).toBe("%PDF-joined");
    expect(audited()).toHaveLength(3);
    expect(box()).toBeNull();
  });

  it("names the missing one before opening the rest", async () => {
    failSecond();
    await press("Print selected PDFs");
    expect(box()!.querySelector("li")!.textContent).toContain("INV-2");
    await press("Open the other 2 to print");
    expect(open).toHaveBeenCalledTimes(1);
    expect(audited()).toEqual(["DOWNLOAD_PDF INV-1", "DOWNLOAD_PDF INV-3"]);
  });

  it("a blocked tab is said, recorded as nothing, and can be tried again", async () => {
    open.mockReturnValueOnce(null);
    await press("Print selected PDFs");
    await press("Open 3 to print");
    expect(mocks.error.mock.calls[0][0]).toContain("Allow pop-ups");
    expect(audited()).toEqual([]);
    await press("Open 3 to print");
    expect(audited()).toHaveLength(3);
  });

  it("when they can't be joined, the .zip is offered instead", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.merge.mockRejectedValue(new Error("nope"));
    await press("Print selected PDFs");
    expect(box()!.textContent).toContain("These PDFs couldn't be put together for printing");
    await press("Download 3 (.zip)");
    expect(saved).toHaveLength(1);
    expect(open).not.toHaveBeenCalled();
  });
});
