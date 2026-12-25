// @vitest-environment jsdom
/**
 * BOUNDARY (module 7, Shell): the page is sent without waiting for the company's brand (app/(dashboard)/layout.tsx), and the shell is still never drawn
 * before the brand is settled (lib/company/use-brand-known, components/dashboard-shell.tsx).
 * Proves: loading until the brand is held; a failed, missing or cut-off answer opens the shell without one; a late answer changes nothing; the
 * layout waits for nothing but keeps the colours in the page's own HTML, made for each request.
 */
import { readFileSync } from "node:fs";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ShellBrand } from "@/lib/brand-pending";

vi.mock("@/lib/supabase", () => ({ supabase: null }));
const brand = { name: "Example Engineering", brandPrimary: "#112233", brandAccent: "#445566" } as ShellBrand;

let host: HTMLDivElement;
let root: Root;
/** A fresh page load each time: the brand is held once per load. */
async function open(company: Promise<ShellBrand | undefined> | undefined) {
  vi.resetModules();
  const { useBrandKnown, BRAND_WAIT_MS } = await import("@/lib/company/use-brand-known");
  const { getShellBrand } = await import("@/lib/company");
  const Probe = ({ coming }: { coming: typeof company }) => createElement("p", null, useBrandKnown(coming) ? `drawn:${getShellBrand()?.name ?? "none"}` : "loading");
  const render = (coming: typeof company) => act(async () => root.render(createElement(Probe, { coming })));
  act(() => root.render(createElement(Probe, { coming: company })));
  return { render, BRAND_WAIT_MS, getShellBrand };
}
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.useFakeTimers();
  host = document.createElement("div");
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); vi.useRealTimers(); });

describe("the shell waits for the brand, not the page", () => {
  it("is loading until the brand has arrived, and the first drawing already has it", async () => {
    let arrive!: (value: ShellBrand) => void;
    await open(new Promise((resolve) => { arrive = resolve; }));
    expect(host.textContent).toBe("loading");
    await act(async () => arrive(brand));
    expect(host.textContent).toBe("drawn:Example Engineering");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("draws at once with no brand to wait for, and without one when the read had no answer or broke off", async () => {
    await open(undefined);
    expect(host.textContent).toBe("drawn:none");
    for (const read of [async () => undefined, async () => { throw new Error("cut off"); }]) {
      await act(async () => root.unmount());
      root = createRoot(host);
      const answer = read();
      answer.catch(() => {});
      await open(answer);
      await act(async () => {});
      expect(host.textContent).toBe("drawn:none");
    }
  });

  it("gives up after its time, and an answer that comes later is not used", async () => {
    let arrive!: (value: ShellBrand) => void;
    const { BRAND_WAIT_MS, getShellBrand } = await open(new Promise((resolve) => { arrive = resolve; }));
    act(() => { vi.advanceTimersByTime(BRAND_WAIT_MS); });
    expect(host.textContent).toBe("drawn:none");
    await act(async () => arrive(brand));
    expect(getShellBrand()).toBeNull();
  });

  it("a refresh that sends another brand never takes the shell back to loading or changes what is held", async () => {
    const { render } = await open(Promise.resolve(brand));
    await act(async () => {});
    await render(new Promise(() => {}));
    expect(host.textContent).toBe("drawn:Example Engineering");
    await render(Promise.resolve({ ...brand, name: "Other Works" }));
    expect(host.textContent).toBe("drawn:Example Engineering");
  });
});

describe("the server side", () => {
  const layout = readFileSync("app/(dashboard)/layout.tsx", "utf8");
  it("does not hold the page back for the brand, and still puts the colours in the page's HTML", () => {
    expect(layout).toContain("const brand = readCompany();");
    expect(layout).not.toMatch(/await readCompany\(\)/);
    expect(layout).toContain("<Suspense fallback={null}><BrandColours brand={brand} /></Suspense>");
    expect(layout).toContain("<DashboardShell company={brand} ");
    expect(layout).toContain("shellColours(company, false)");
    expect(layout).toContain("--brand:${primary};--brand-accent:${accent};--brand-ink:${ink}");
  });
  it("is made for each request, never at build time", () => {
    expect(layout).toMatch(/export default async function DashboardLayout[\s\S]+await connection\(\);[\s\S]+const brand = readCompany\(\);/);
  });
  it("the shell shows its loading screen until the brand is settled", () => {
    expect(readFileSync("components/dashboard-shell.tsx", "utf8")).toContain("const loading = signingIn || !brandKnown;");
  });
});
