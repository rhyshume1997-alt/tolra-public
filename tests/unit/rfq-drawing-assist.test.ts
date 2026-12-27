// @vitest-environment jsdom
/** Mock the email lookup and HTTP boundaries. Drafting accepts text only, builder prices always start at zero. */
import { createElement, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RfqQuoteAssist } from "@/components/rfq/rfq-quote-assist";
import { draftText } from "@/lib/rfq-intake/drawing-text";
import { rfqQuoteSeed } from "@/lib/rfq-intake/rfq-to-quote";
import { RFQ_BODY_MAX_BYTES, RFQ_MAX_BYTES, RFQ_MAX_CHARS } from "@/lib/ai-helper/limits";

vi.mock("@/lib/supabase", () => {
  const lookup = {
    select: () => lookup, eq: () => lookup, limit: () => lookup,
    maybeSingle: async () => ({ data: { id: "email-1" } }),
  };
  return { supabase: { from: () => lookup } };
});
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/components/ai-helper/use-ai-helper-status", () => ({ useAiHelperStatus: () => ({ status: { rfq_enabled: true } }) }));

const rfq = rfqQuoteSeed({ id: "r1", customer: "Sam", email: "", description: "Bracket", quantity: 0, material: "", notes: "", estimated_value: 0 }).rfq;
const geometry = "STEP geometry: bounds 50.0 × 30.0 × 10.0 mm, estimated stock 55.0 × 35.0 × 15.0 mm.";
const scan = { id: "a", name: "drawing.pdf", text: "Qty 32\nMaterial: EN24T", ocr: true, scanned: false };
const model = { id: "b", name: "drawing.stp", kind: "step" as const, text: geometry };
const suggestion = { lines: [{ description: "Bracket", quantity: 32, material: "EN24T" }], suspicious: false, truncated: false };
let root: Root;
let host: HTMLDivElement;
const onLines = vi.fn();

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  onLines.mockClear();
  host = document.createElement("div");
  root = createRoot(host);
  await act(async () => root.render(createElement(RfqQuoteAssist, { rfq, onLines })));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

async function click(label: string) {
  const button = Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.includes(label))!;
  await act(async () => button.click());
}

it("Draft automatically reads drawings and sends just the merged text, then reuses the same results for the builder", async () => {
  const http = vi.fn().mockResolvedValueOnce(Response.json({ documents: [scan, model], skipped: 1 })).mockResolvedValueOnce(Response.json({ suggestion }));
  vi.stubGlobal("fetch", http);
  await click("Draft with AI");
  expect(http.mock.calls[0]).toEqual(["/api/mail/attachments/text?email=email-1"]);
  expect(http.mock.calls[1][0]).toBe("/api/ai-helper/rfq");
  expect(JSON.parse(http.mock.calls[1][1].body)).toEqual({ text: [rfq.text, scan.text, geometry].join("\n\n") });
  expect(host.textContent).toContain("1 PDF (1 by OCR) and 1 STEP file");
  expect(host.textContent).toContain("1 unread");
  expect(onLines.mock.calls[0][0][0].unit).toBe(0);
  await click("Use drawing details");
  expect(onLines.mock.calls[1][0][0]).toMatchObject({ description: expect.stringContaining(geometry), qty: 32, unit: 0 });
  expect(onLines.mock.calls[1][1]).toMatchObject({ material: "EN24T", quantity: 32, description: expect.stringContaining(geometry) });
  expect(http).toHaveBeenCalledTimes(2);
});

it("manual OCR fills missing fields without AI and a subsequent draft reuses the text", async () => {
  const http = vi.fn().mockResolvedValueOnce(Response.json({ documents: [scan] })).mockResolvedValueOnce(Response.json({ suggestion }));
  vi.stubGlobal("fetch", http);
  await click("Read attachments");
  expect(onLines).not.toHaveBeenCalled();
  await click("Use what the PDFs say");
  expect(onLines.mock.calls[0][0][0]).toMatchObject({ description: "Bracket · Material: EN24T", qty: 32, unit: 0 });
  await click("Draft with AI");
  expect(http).toHaveBeenCalledTimes(2);
  expect(JSON.parse(http.mock.calls[1][1].body)).toEqual({ text: [rfq.text, scan.text].join("\n\n") });
});

it("drafts from the RFQ alone on an attachment request failure and warns the user", async () => {
  const http = vi.fn().mockRejectedValueOnce(new Error("Offline")).mockResolvedValueOnce(Response.json({ suggestion }));
  vi.stubGlobal("fetch", http);
  await click("Draft with AI");
  expect(JSON.parse(http.mock.calls[1][1].body)).toEqual({ text: rfq.text });
  expect(host.textContent).toContain("Only the RFQ text");
});

it("keeps the STEP summary and scan when another PDF is too long for the route", () => {
  const { text, truncated } = draftText(rfq.text, [{ ...scan, text: "部".repeat(20_000) }, scan, model]);
  expect(truncated).toBe(true);
  expect(text).toContain(geometry);
  expect(text).toContain(scan.text);
  expect(text.length).toBeLessThanOrEqual(RFQ_MAX_CHARS);
  expect(Buffer.byteLength(text)).toBeLessThanOrEqual(RFQ_MAX_BYTES);
  expect(Buffer.byteLength(JSON.stringify({ text }))).toBeLessThanOrEqual(RFQ_BODY_MAX_BYTES);
});

it("requires a model choice when multiple STEP files are available for one builder line", async () => {
  const other = { ...model, id: "c", name: "other.step", text: "STEP geometry: bounds 400.0 × 80.0 × 20.0 mm" };
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(Response.json({ documents: [model, other] })));
  await click("Read attachments");
  expect(onLines).not.toHaveBeenCalled();
  expect(host.textContent).toContain("2 STEP files");
  await click("Use this model");
  const line = onLines.mock.calls[0][0][0];
  expect(line.description).toContain(geometry);
  expect(line.description).not.toContain(other.text);
  expect(line.unit).toBe(0);
});
