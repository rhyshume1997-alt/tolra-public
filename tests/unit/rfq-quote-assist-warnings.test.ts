// @vitest-environment jsdom
/**
 * Neon on #771 (nice-to-haves), components/rfq/rfq-quote-assist.tsx: Draft with AI shows what the AI said about the text it read (suspicious,
 * truncated), and with the switch off the strip asks the server for nothing (no AI status call).
 */
import { createElement, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase", () => ({ supabase: null }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
const statusHook = vi.fn(() => ({ status: { rfq_enabled: true } }));
vi.mock("@/components/ai-helper/use-ai-helper-status", () => ({ useAiHelperStatus: () => statusHook() }));

import { AI_SUSPICIOUS, AI_TRUNCATED, RfqQuoteAssist } from "@/components/rfq/rfq-quote-assist";
import { rfqQuoteSeed } from "@/lib/rfq-intake/rfq-to-quote";

const rfq = rfqQuoteSeed({ id: "r1", customer: "Sam", email: "sam@acme.example", description: "RFQ", quantity: 0, material: "", notes: "", estimated_value: 0 }).rfq;
const suggestion = (over: Record<string, unknown>) => ({ suggestion: { customer: null, customerKnown: false, suspicious: false, truncated: false, lines: [{ description: "Bracket", partNumber: null, material: null, finish: null, quantity: 5, ...over.line as object }], ...over } });

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  statusHook.mockClear();
});
afterEach(() => { vi.unstubAllGlobals(); host.remove(); });

async function draft(answer: unknown) {
  vi.stubGlobal("fetch", async () => ({ ok: true, status: 200, json: async () => answer }));
  const onLines = vi.fn();
  await act(async () => root.render(createElement(RfqQuoteAssist, { rfq: { ...rfq, assist: true }, onLines })));
  const button = Array.from(host.querySelectorAll("button")).find((b) => /Draft with AI/.test(b.textContent ?? ""))!;
  await act(async () => { button.click(); await Promise.resolve(); await Promise.resolve(); });
  return onLines;
}

describe("Draft with AI shows what the AI said", () => {
  it("text that reads like instructions to the AI: a red warning next to the lines", async () => {
    const onLines = await draft(suggestion({ suspicious: true }));
    expect(onLines).toHaveBeenCalledTimes(1);
    const warning = host.querySelector("[data-testid=rfq-assist-warning]")!;
    expect(warning.textContent).toBe(AI_SUSPICIOUS);
    expect(warning.className).toContain("red");
    await act(async () => root.unmount());
  });

  it("only the first lines were read: an amber note", async () => {
    await draft(suggestion({ truncated: true }));
    expect(host.querySelector("[data-testid=rfq-assist-warning]")!.textContent).toBe(AI_TRUNCATED);
    await act(async () => root.unmount());
  });

  it("a clean answer shows no warning", async () => {
    await draft(suggestion({}));
    expect(host.querySelector("[data-testid=rfq-assist-warning]")).toBeNull();
    await act(async () => root.unmount());
  });
});

describe("with the switch off", () => {
  it("nothing is rendered and the AI status isn't asked for", async () => {
    await act(async () => root.render(createElement(RfqQuoteAssist, { rfq: { ...rfq, assist: false }, onLines: vi.fn() })));
    expect(host.innerHTML).toBe("");
    expect(statusHook).not.toHaveBeenCalled();
    await act(async () => root.unmount());
  });
});
