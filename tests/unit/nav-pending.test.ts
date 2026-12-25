// @vitest-environment jsdom
/**
 * BOUNDARY (module 7, Shell): what the person sees between a tap and the page arriving (lib/nav-pending, components/ui/ready-link, the top bar).
 * Proves: the page asked for is known at once and the page already open never is; it ends on arrival, on Back, on returning to a kept page and by
 * itself; a tap for another tab or one the page handles itself shows nothing; a link fetches its page only when the person is on it; the top bar
 * keeps the open page's own title when it does not know the next one's.
 */
import { readFileSync } from "node:fs";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const linkProps = vi.hoisted(() => [] as Array<Record<string, unknown>>);
vi.mock("next/link", async () => {
  const { createElement: h } = await import("react");
  return { default: ({ prefetch, ...props }: Record<string, unknown>) => { linkProps.push({ prefetch, ...props }); return h("a", props); } };
});

import { ReadyLink } from "@/components/ui/ready-link";
import { CustomerProgressView } from "@/components/progress/customer-progress";
import { forgetKeptLists } from "@/lib/kept-lists";
import { readKeptView, writeKeptView } from "@/lib/kept-view";
import { endNavigation, NAV_PENDING_MS, startNavigation, useNavPending } from "@/lib/nav-pending";
import { sharedReadyPages } from "@/lib/ready-pages";

let host: HTMLDivElement;
let root: Root;
const Probe = () => createElement("i", null, useNavPending() ?? "none");
const shown = () => host.querySelector("i")!.textContent;
const render = (element: ReactElement) => act(async () => root.render(createElement("div", null, element, createElement(Probe))));

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.useFakeTimers();
  window.history.replaceState(null, "", "/dashboard");
  linkProps.length = 0;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await render(createElement("b"));
});
afterEach(async () => {
  act(() => endNavigation());
  await act(async () => root.unmount());
  host.remove();
  forgetKeptLists();
  vi.useRealTimers();
});

describe("lib/nav-pending", () => {
  it("names the page at once, without its filter, and ends when the page has arrived", () => {
    act(() => startNavigation("/quotes?quote=QUO-1"));
    expect(shown()).toBe("/quotes");
    act(() => endNavigation());
    expect(shown()).toBe("none");
  });

  it("shows nothing for the page that is open, another site or an address that can't be read; a tap on the open page drops the last one", () => {
    act(() => startNavigation("/quotes"));
    act(() => startNavigation("/dashboard?x=1"));
    expect(shown()).toBe("none");
    act(() => startNavigation("https://elsewhere.example/quotes"));
    expect(shown()).toBe("none");
    act(() => startNavigation("http://["));
    expect(shown()).toBe("none");
  });

  it("the last tap wins, and a navigation that never arrives ends by itself, counted from that tap", () => {
    act(() => startNavigation("/quotes"));
    act(() => { vi.advanceTimersByTime(NAV_PENDING_MS - 1); });
    act(() => startNavigation("/invoices"));
    act(() => { vi.advanceTimersByTime(NAV_PENDING_MS - 1); });
    expect(shown()).toBe("/invoices");
    act(() => { vi.advanceTimersByTime(1); });
    expect(shown()).toBe("none");
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(["popstate", "pageshow"])("%s ends it (Back, or a page the browser kept)", (name) => {
    act(() => startNavigation("/settings"));
    act(() => { window.dispatchEvent(new Event(name)); });
    expect(shown()).toBe("none");
  });
});

describe("components/ui/ready-link", () => {
  const link = () => host.querySelector("a")!;
  const press = (init: MouseEventInit = {}) => act(() => { link().dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, ...init })); });
  let asked: string[];
  beforeEach(() => { asked = []; sharedReadyPages((href) => { asked.push(href); }); });

  it("being on the screen fetches nothing; the mouse, the keyboard or a finger on it gets the page ready once", async () => {
    await render(createElement(ReadyLink, { href: "/quotes" }, "Quotes"));
    expect(linkProps.at(-1)!.prefetch).toBe(false);
    act(() => { vi.advanceTimersByTime(60_000); });
    expect(asked).toEqual([]);
    act(() => { link().dispatchEvent(new MouseEvent("mouseover", { bubbles: true })); });
    act(() => { link().focus(); });
    act(() => { link().dispatchEvent(new MouseEvent("pointerdown", { bubbles: true })); });
    expect(asked).toEqual(["/quotes"]);
  });

  it("a tap names the page; a tap for a new tab, or one its owner handles, does not", async () => {
    await render(createElement(ReadyLink, { href: "/quotes" }, "Quotes"));
    press({ ctrlKey: true });
    expect(shown()).toBe("none");
    press();
    expect(shown()).toBe("/quotes");
    act(() => endNavigation());
    await render(createElement(ReadyLink, { href: "/quotes", onClick: (event) => event.preventDefault() }, "Quotes"));
    press();
    expect(shown()).toBe("none");
  });

  it("a tap starts the list it leads to afresh, so an earlier tab can't hide what it is about; a tap for a new tab leaves it", async () => {
    writeKeptView("org-a:person-a", "purchase-orders", "phase", "done");
    const kept = () => readKeptView("org-a:person-a", "purchase-orders", "phase");
    await render(createElement(ReadyLink, { href: "/purchase-orders" }, "PO PO-1 not received"));
    press({ ctrlKey: true });
    expect(kept()).toBe("done");
    press();
    expect(kept()).toBeUndefined();
  });

  it("so does an invoice named in a customer's progress", async () => {
    writeKeptView("org-a:person-a", "invoices", "phase", "done");
    await render(createElement(CustomerProgressView, { stages: [{ key: "invoice", title: "Invoice", colour: "amber", words: "Invoice drafted, not issued", links: [{ label: "Invoice INV-1", href: "/invoices" }] }] }));
    press();
    expect(readKeptView("org-a:person-a", "invoices", "phase")).toBeUndefined();
  });

  it("Settings stays a full page load and is never fetched ahead", async () => {
    await render(createElement(ReadyLink, { href: "/settings", className: "x", scroll: false }, "Settings"));
    expect(linkProps).toHaveLength(0);
    expect(link().getAttribute("href")).toBe("/settings");
    expect(link().className).toBe("x");
    act(() => { link().focus(); });
    expect(asked).toEqual([]);
  });
});

describe("who says a page is on its way, and where it shows", () => {
  const read = (file: string) => readFileSync(file, "utf8");
  it("the menu, both search pickers and the floating helper say so just before they open the page", () => {
    expect(read("components/sidebar.tsx")).toContain("if (!staysHere(event)) startNavigation(item.href);");
    for (const file of ["components/global-search.tsx", "components/quick-search-palette.tsx"]) expect(read(file), file).toMatch(/startNavigation\(href\);\s+router\.push\(href\);/);
    expect(read("components/tooly/tooly-float.tsx")).toMatch(/startNavigation\("\/ai-helper"\);\s+router\.push\("\/ai-helper"\);/);
  });

  it("the top bar takes the next page's title only when it has one, ends it on arrival, and leaves the page itself alone", () => {
    const topbar = read("components/topbar.tsx");
    expect(topbar).toContain("const comingTitle = comingPath ? pageTitles[comingPath] : undefined;");
    expect(topbar).toContain("comingTitle ?? pageTitles[pathname] ?? company?.name ?? PRODUCT.name");
    expect(topbar).toContain("useEffect(() => { endNavigation(); }, [pathname]);");
    expect(topbar).toContain("aria-busy={comingPath ? true : undefined}");
    expect(read("components/dashboard-shell.tsx")).not.toContain("nav-pending");
  });
});
