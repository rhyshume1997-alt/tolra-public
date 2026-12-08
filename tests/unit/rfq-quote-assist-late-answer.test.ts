// @vitest-environment jsdom
/**
 * Review follow-up of #771: a slow "Draft with AI" answer that arrives after the builder was closed, or opened on another RFQ, is dropped:
 * it must never put lines into a different quote. (components/rfq/rfq-quote-assist.tsx)
 */
import { createElement, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase", () => ({ supabase: null }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/components/ai-helper/use-ai-helper-status", () => ({ useAiHelperStatus: () => ({ status: { rfq_enabled: true } }) }));

import { RfqQuoteAssist } from "@/components/rfq/rfq-quote-assist";
import { rfqQuoteSeed } from "@/lib/rfq-intake/rfq-to-quote";

const rfqFor = (id: string) => rfqQuoteSeed({ id, customer: "Sam", email: "sam@acme.example", description: `RFQ ${id}`, quantity: 0, material: "", notes: "", estimated_value: 0 }).rfq;
const answer = { suggestion: { customer: null, customerKnown: false, suspicious: false, truncated: false, lines: [{ description: "Bracket", partNumber: null, material: null, finish: null, quantity: 5, dueDate: null, similarQuoteRef: null, review: [] }] } };

let host: HTMLDivElement;
let root: Root;
let release: (() => void) | null;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  release = null;
  vi.stubGlobal("fetch", () => new Promise((resolve) => { release = () => resolve({ ok: true, status: 200, json: async () => answer }); }));
});
afterEach(async () => { vi.unstubAllGlobals(); host.remove(); });

const draftButton = () => Array.from(host.querySelectorAll("button")).find((b) => /Draft with AI/.test(b.textContent ?? ""))!;
async function start(onLines: ReturnType<typeof vi.fn>, id = "r1") {
  await act(async () => root.render(createElement(RfqQuoteAssist, { rfq: rfqFor(id), onLines })));
  await act(async () => { draftButton().click(); });
}
async function land() { await act(async () => { release!(); await Promise.resolve(); await Promise.resolve(); }); }

describe("a late AI answer", () => {
  it("lands on the RFQ it was asked for", async () => {
    const onLines = vi.fn();
    await start(onLines);
    await land();
    expect(onLines).toHaveBeenCalledTimes(1);
    expect(onLines.mock.calls[0][0]).toEqual([{ description: "Bracket", qty: 5, unit: 0, part: "" }]);
    expect(onLines.mock.calls[0][1]).toEqual({ description: "Bracket", quantity: 5, material: null });
    await act(async () => root.unmount());
  });

  it("is dropped when the builder was opened on a different RFQ meanwhile", async () => {
    const onLines = vi.fn();
    await start(onLines);
    await act(async () => root.render(createElement(RfqQuoteAssist, { rfq: rfqFor("r2"), onLines })));
    await land();
    expect(onLines).not.toHaveBeenCalled();
    await act(async () => root.unmount());
  });

  it("is dropped when the builder was closed meanwhile", async () => {
    const onLines = vi.fn();
    await start(onLines);
    await act(async () => root.unmount());
    await land();
    expect(onLines).not.toHaveBeenCalled();
  });
});
