// @vitest-environment jsdom
/**
 * BOUNDARY (Costing, Module 6): components/costing/pricing-rates-panel.tsx, the supplier / customer list's "Show more" and name search.
 * Inputs: the real panel rendered with in-memory listParties / loadRates / loadSettings (made-up names, no network). Output: pass/fail.
 * Proves: clicking "Show more" within 300 ms of mount keeps the longer list (the search debounce must not reset the page size); typing a search
 * still resets to the first page after the debounce. Must not change: never loosen to make a change pass.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PricingRatesPanel } from "@/components/costing/pricing-rates-panel";
import { PARTY_PAGE } from "@/lib/costing/pricing-rates-store";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ALL = Array.from({ length: 80 }, (_, i) => ({ id: `s${i}`, name: `Supplier ${String(i).padStart(2, "0")}` }));
let root: Root | null = null;
let host: HTMLElement | null = null;

function mount() {
  const listParties = vi.fn(async (kind: string, search: string, limit: number) => {
    const rows = kind === "suppliers" ? ALL.filter((p) => p.name.toLowerCase().includes(search.toLowerCase())) : [];
    return { status: "ok" as const, rows: rows.slice(0, limit), more: rows.length > limit };
  });
  const props = {
    loadSettings: async () => ({ status: "ok" as const, version: 1, fallback: null }),
    listParties,
    loadRates: async () => ({ status: "ok" as const, rates: {} }),
    save: async () => ({ status: "error" as const, message: "unused" }),
  };
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  return { listParties, props: props as unknown as Parameters<typeof PricingRatesPanel>[0] };
}
const flush = async () => { await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); }); };
const rows = () => host!.querySelectorAll('[data-testid="rates-suppliers"] [data-testid="rate-row"]').length;

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null; host = null;
  vi.useRealTimers();
});

describe("Show more survives the search debounce", () => {
  it("clicking Show more within 300 ms of mount keeps the longer list", async () => {
    const { listParties, props } = mount();
    await act(async () => { root!.render(createElement(PricingRatesPanel, props)); });
    await flush(); await flush();
    expect(rows()).toBe(PARTY_PAGE);
    const more = Array.from(host!.querySelectorAll('[data-testid="rates-suppliers-more"] button')).find((b) => b.textContent === "Show more") as HTMLButtonElement;
    expect(more).toBeTruthy();
    await act(async () => { more.click(); });
    await flush();
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    await flush();
    expect(rows()).toBe(80);
    const supplierLimits = listParties.mock.calls.filter((c) => c[0] === "suppliers").map((c) => c[2]);
    expect(supplierLimits[supplierLimits.length - 1]).toBe(PARTY_PAGE * 2);
  });

  it("a typed search still goes back to the first page after the debounce", async () => {
    const { listParties, props } = mount();
    await act(async () => { root!.render(createElement(PricingRatesPanel, props)); });
    await flush(); await flush();
    const more = Array.from(host!.querySelectorAll('[data-testid="rates-suppliers-more"] button')).find((b) => b.textContent === "Show more") as HTMLButtonElement;
    await act(async () => { more.click(); });
    await flush();
    const input = host!.querySelector('[data-testid="rates-suppliers"] input[type="search"]') as HTMLInputElement;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => { setValue.call(input, "Supplier"); input.dispatchEvent(new Event("input", { bubbles: true })); });
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    await flush();
    const supplierCalls = listParties.mock.calls.filter((c) => c[0] === "suppliers");
    const last = supplierCalls[supplierCalls.length - 1];
    expect(last[1]).toBe("Supplier");
    expect(last[2]).toBe(PARTY_PAGE);
  });
});
