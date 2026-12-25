// @vitest-environment jsdom
/**
 * BOUNDARY (module 7, Shell): the frame on a weak signal and across a new release.
 * Proves: the brand's colours cut off on the way never take the app down; a page change sent back to the page already open ends the top bar's
 * "on its way" and says why; a chart whose code was lost once is fetched again; a dialog or tour whose code is gone offers a reload, and only
 * speaks of the connection when there is none.
 */
import { readFileSync } from "node:fs";
import { act, createElement as h, lazy, Suspense, useSyncExternalStore, type ComponentType, type ReactNode } from "react";
import { createRoot, hydrateRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const nav = vi.hoisted(() => ({ listeners: new Set<() => void>(), path: "/dashboard", query: "" }));
const toasts = vi.hoisted(() => ({ error: vi.fn(), info: vi.fn() }));
const charts = vi.hoisted(() => ({ lost: 0, asked: 0 }));
vi.mock("sonner", () => ({ toast: toasts }));
vi.mock("next/navigation", () => {
  const useStore = <T,>(read: () => T) => useSyncExternalStore((run) => { nav.listeners.add(run); return () => nav.listeners.delete(run); }, read, read);
  return { usePathname: () => useStore(() => nav.path), useSearchParams: () => new URLSearchParams(useStore(() => nav.query)) };
});
vi.mock("@/components/numbers/cash-bars-chart", () => {
  const CashBarsChart = () => h("p", null, "bars");
  return { get CashBarsChart() { charts.asked += 1; if (charts.lost > 0) { charts.lost -= 1; throw new Error("Loading chunk 7 failed"); } return CashBarsChart; } };
});

import { DrawsNothingOnError } from "@/components/draws-nothing-on-error";
import { NavArrival } from "@/components/nav-arrival";
import { CashBars } from "@/components/numbers-charts";
import { AdminTour } from "@/components/tooly/tour/tour-host";
import { requestTourReplay } from "@/components/tooly/tour/tour-replay";
import { dialogOnDemand, NOT_FETCHED, panelOnDemand } from "@/components/ui/on-demand";
import { endNavigation, startNavigation, useNavPending } from "@/lib/nav-pending";

vi.mock("@/lib/use-user", () => ({ useUser: () => ({ user: { id: "person-a", user_metadata: {} }, activeRole: "office" }) }));
vi.mock("@/lib/auth/tour-flag", () => ({ isTourDone: () => true, markTourDone: () => undefined }));

let host: HTMLDivElement;
let root: Root | null;
const draw = (node: ReactNode) => act(async () => { root ??= createRoot(host); root.render(node); });
const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 5)); });
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  toasts.error.mockClear(); toasts.info.mockClear();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  host = document.body.appendChild(document.createElement("div"));
  root = null;
});
afterEach(async () => { await act(async () => { endNavigation(); root?.unmount(); }); host.remove(); vi.restoreAllMocks(); });

describe("the brand's colours", () => {
  it("that never arrive leave the app as it is", async () => {
    host.innerHTML = `<!--$?--><template id="B:0"></template><!--/$--><main>the app</main>`;
    let cut!: (error: Error) => void;
    const Colours = lazy(() => new Promise<{ default: ComponentType }>((_, reject) => { cut = reject; }));
    // No boundary above on purpose: without DrawsNothingOnError this error empties the page.
    await act(async () => { root = hydrateRoot(host, [h(DrawsNothingOnError, { key: "c" }, h(Suspense, { fallback: null }, h(Colours))), h("main", { key: "m" }, "the app")], { onRecoverableError: () => undefined, onUncaughtError: () => undefined }); });
    await act(async () => { cut(new Error("Connection closed.")); await new Promise((done) => setTimeout(done, 20)); });
    expect(host.textContent).toBe("the app");
  });
  it("are inside it in the layout, and the shell is not", () => {
    expect(readFileSync("app/(dashboard)/layout.tsx", "utf8")).toMatch(/<DrawsNothingOnError><Suspense fallback=\{null\}><BrandColours brand=\{brand\} \/><\/Suspense><\/DrawsNothingOnError>\s+<DashboardShell /);
  });
});

describe("a page change that ends on the page already open", () => {
  const go = (path: string, query: string) => act(async () => { window.history.replaceState(null, "", path + query); Object.assign(nav, { path, query }); for (const run of [...nav.listeners]) run(); });
  const Pending = () => h("i", null, useNavPending() ?? "none");
  // The app's router tells its readers when an address is replaced; so does this one.
  const replace = window.history.replaceState.bind(window.history);
  beforeEach(async () => {
    vi.spyOn(window.history, "replaceState").mockImplementation((data, title, url) => { replace(data, title, url); nav.query = window.location.search; for (const run of [...nav.listeners]) run(); });
    await go("/dashboard", "");
    await draw([h(NavArrival, { key: "a" }), h(Pending, { key: "p" })]);
  });
  it("is no longer on its way, says why, and does so every time", async () => {
    for (const time of [1, 2]) {
      act(() => startNavigation("/numbers"));
      expect(host.textContent).toBe("/numbers");
      await go("/dashboard", "?blocked=1");
      await settle();
      expect(host.textContent).toBe("none");
      expect(window.location.search).toBe("");
      expect(toasts.info).toHaveBeenCalledTimes(time);
      expect(toasts.info).toHaveBeenLastCalledWith("You don't have access to that page. Ask your administrator if you need it.");
    }
  });
  it("a changed filter ends it too; the page asked for is still named until then", async () => {
    act(() => startNavigation("/numbers"));
    await settle();
    expect(host.textContent).toBe("/numbers");
    await go("/dashboard", "?view=mine");
    expect(host.textContent).toBe("none");
    expect(toasts.info).not.toHaveBeenCalled();
  });
  it("the top bar mounts it, and it is the one place that explains a hidden page", () => {
    expect(readFileSync("components/topbar.tsx", "utf8")).toContain("<Suspense fallback={null}><NavArrival /></Suspense>");
    expect(readFileSync("components/dashboard-shell.tsx", "utf8")).not.toContain('"blocked"');
  });
});

describe("a chart whose code was lost", () => {
  it("is asked for twice, then again on the next visit, and has a button meanwhile", async () => {
    charts.lost = 2;
    await draw(h(CashBars, { data: [] }));
    await settle();
    expect(host.textContent).toContain("Couldn’t load the chart. The figures are in the table below.");
    await draw(null);
    charts.lost = 2;
    await draw(h(CashBars, { data: [] }));
    await settle();
    expect(charts.asked).toBe(4);
    await act(async () => (host.querySelector('button[aria-label="Try again"]') as HTMLButtonElement).click());
    await settle();
    expect(host.textContent).toContain("bars");
  });
  it("the dashboard's charts use the same part, in their own height", async () => {
    const source = readFileSync("components/dashboard/lazy-charts.tsx", "utf8");
    expect(source).toContain("panelOnDemand<P>(");
    expect(source).not.toContain("next/dynamic");
    const Lost = panelOnDemand(async () => { throw new Error("lost"); }, { height: "h-16", failedText: "Couldn't load this." });
    await draw(h(Lost));
    await settle();
    expect(host.textContent).toBe("Couldn't load this.");
    expect((host.firstElementChild as HTMLElement).className).toContain("h-16");
  });
});

describe("code that is gone after a new release", () => {
  const gone = Object.assign(new Error("Loading chunk 9305 failed."), { name: "ChunkLoadError" });
  const open = async () => {
    const Dialog = dialogOnDemand<{ open: boolean; onClose: () => void }>(async () => { throw gone; }, (props) => props.open);
    await draw(h(Dialog, { open: true, onClose: () => undefined }));
    await settle();
  };
  it("a dialog offers a reload, and never reloads by itself", async () => {
    await open();
    expect(toasts.error).toHaveBeenCalledTimes(1);
    const [words, options] = toasts.error.mock.calls[0];
    expect(words).toMatch(/reload/i);
    expect(options.action).toMatchObject({ label: "Reload", onClick: expect.any(Function) });
  });
  it("with no connection it is the connection", async () => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    await open();
    expect(toasts.error.mock.calls).toEqual([[NOT_FETCHED]]);
  });
  it("a tour asked for again says so as well", async () => {
    await draw(h(AdminTour, { envOn: true, load: async () => { throw gone; } }));
    await act(async () => { requestTourReplay(); });
    await settle();
    expect(toasts.error).toHaveBeenCalledTimes(1);
    expect(toasts.error.mock.calls[0][1].action.label).toBe("Reload");
  });
});
