/**
 * BOUNDARY (module 7, Shell): the side menu's pages are fetched before the click (lib/ready-pages.ts), and never by themselves.
 * Inputs: lib/ready-pages.ts with a pretend fetch and a pretend clock; the source of components/sidebar.tsx and components/topbar.tsx.
 * Outputs: proof that a page is asked for once while it is kept and again once it isn't, that the rest of the menu follows a step at a time
 * behind the link under the mouse, that nothing is asked for offline, and that only the person's own use of the menu sets it off.
 * Must not change: the five minutes (Next's own `static` stale time) and the "never by itself" rule: every request restarts the 12-hour sign-out.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { forgetKeptLists } from "@/lib/kept-lists";
import { createReadyPages, KEPT_MS, LATER_MS, MENU_OPEN_PAGES, menuOpenPages, notePageUsed, sharedReadyPages, STEP_MS, warmPage } from "@/lib/ready-pages";

const onLine = (value: boolean) => vi.stubGlobal("navigator", { onLine: value });

describe("lib/ready-pages", () => {
  let asked: string[] = [];
  const make = () => createReadyPages((href) => { asked.push(href); });

  beforeEach(() => {
    vi.useFakeTimers();
    asked = [];
    onLine(true);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("asks for a page once while it is kept, and again once the five minutes are over", () => {
    const pages = make();
    pages.one("/quotes");
    pages.one("/quotes");
    vi.advanceTimersByTime(KEPT_MS - 1);
    pages.one("/quotes");
    expect(asked).toEqual(["/quotes"]);
    vi.advanceTimersByTime(1);
    pages.one("/quotes");
    expect(asked).toEqual(["/quotes", "/quotes"]);
    // Longer than Next keeps it (300 s): asked any sooner, Next would answer with the page it still has and it would go stale unnoticed.
    expect(KEPT_MS).toBeGreaterThan(300_000);
  });

  it("the link under the mouse goes first; the rest of the menu follows one step at a time, each page once", () => {
    const pages = make();
    pages.all(["/dashboard", "/quotes", "/invoices"]);
    pages.one("/invoices");
    expect(asked).toEqual(["/invoices"]);
    vi.advanceTimersByTime(STEP_MS);
    expect(asked).toEqual(["/invoices", "/dashboard"]);
    // Every further movement of the mouse over the menu calls it again: no second round, no burst.
    for (let i = 0; i < 50; i += 1) pages.all(["/dashboard", "/quotes", "/invoices"]);
    expect(asked).toEqual(["/invoices", "/dashboard"]);
    vi.advanceTimersByTime(STEP_MS * 10);
    expect(asked).toEqual(["/invoices", "/dashboard", "/quotes"]);
    pages.all(["/dashboard", "/quotes", "/invoices"]);
    vi.advanceTimersByTime(STEP_MS * 10);
    expect(asked).toHaveLength(3);
  });

  it("never starts again by itself: after a round, hours can pass with nothing asked for", () => {
    const pages = make();
    pages.all(["/dashboard", "/quotes"]);
    vi.advanceTimersByTime(STEP_MS * 10);
    expect(asked).toHaveLength(2);
    vi.advanceTimersByTime(13 * 60 * 60_000);
    expect(asked).toHaveLength(2);
    expect(vi.getTimerCount()).toBe(0);
    pages.all(["/dashboard", "/quotes"]);
    vi.advanceTimersByTime(STEP_MS * 10);
    expect(asked).toHaveLength(4);
  });

  it("asks for nothing offline (Next would keep the failure for five minutes), and picks up once back online", () => {
    const pages = make();
    onLine(false);
    pages.one("/quotes");
    pages.all(["/invoices"]);
    vi.advanceTimersByTime(STEP_MS * 5);
    expect(asked).toEqual([]);
    onLine(true);
    pages.one("/quotes");
    pages.all(["/invoices"]);
    vi.advanceTimersByTime(STEP_MS * 5);
    expect(asked).toEqual(["/quotes", "/invoices"]);
  });

  it("on a device that saves data only the page about to be opened is fetched", () => {
    vi.stubGlobal("navigator", { onLine: true, connection: { saveData: true } });
    const pages = make();
    pages.all(["/dashboard", "/quotes"]);
    vi.advanceTimersByTime(STEP_MS * 10);
    expect(asked).toEqual([]);
    pages.one("/quotes");
    expect(asked).toEqual(["/quotes"]);
  });

  it("stop drops the pages still waiting (the menu has gone)", () => {
    const pages = make();
    pages.all(["/dashboard", "/quotes", "/invoices"]);
    vi.advanceTimersByTime(STEP_MS);
    pages.stop();
    vi.advanceTimersByTime(STEP_MS * 10);
    expect(asked).toEqual(["/dashboard"]);
  });

  it("a page just left waits for the new page's own reads, then is asked for once, and never again by itself", () => {
    const pages = make();
    pages.later("/quotes");
    vi.advanceTimersByTime(LATER_MS - 1);
    expect(asked).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(asked).toEqual(["/quotes"]);
    vi.advanceTimersByTime(13 * 60 * 60_000);
    expect(asked).toEqual(["/quotes"]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("going quickly from page to page asks for the pages left one after another once the person has stopped, the last one first", () => {
    const pages = make();
    pages.later("/dashboard");
    vi.advanceTimersByTime(LATER_MS - 100);
    pages.later("/quotes");
    vi.advanceTimersByTime(LATER_MS - 100);
    expect(asked).toEqual([]);
    vi.advanceTimersByTime(100);
    expect(asked).toEqual(["/quotes"]);
    vi.advanceTimersByTime(STEP_MS);
    expect(asked).toEqual(["/quotes", "/dashboard"]);
  });

  it("the menu closing does not drop the page just left; a page that is still kept is not asked for", () => {
    const pages = make();
    pages.later("/quotes");
    pages.stop();
    pages.one("/quotes");
    vi.advanceTimersByTime(LATER_MS * 2);
    expect(asked).toEqual(["/quotes"]);
    pages.later("/invoices");
    pages.stop();
    vi.advanceTimersByTime(LATER_MS);
    expect(asked).toEqual(["/quotes", "/invoices"]);
  });
});

describe("one record for the menus and every other link", () => {
  let asked: string[] = [];
  beforeEach(() => {
    vi.useFakeTimers();
    asked = [];
    onLine(true);
    vi.stubGlobal("window", { location: { pathname: "/dashboard", search: "" } });
    forgetKeptLists();
  });
  afterEach(() => { forgetKeptLists(); vi.useRealTimers(); vi.unstubAllGlobals(); });

  it("a page a tile got ready is not asked for again by the menu, and the other way round", () => {
    const menu = sharedReadyPages((href) => { asked.push(href); });
    warmPage("/quotes");
    menu.one("/quotes");
    menu.one("/invoices");
    warmPage("/invoices#top");
    expect(asked).toEqual(["/quotes", "/invoices"]);
  });

  it("never asks for the page that is open, another site or a server route", () => {
    sharedReadyPages((href) => { asked.push(href); });
    for (const href of ["/dashboard", "//elsewhere.example", "https://elsewhere.example/x", "/api/quotes", "#here"]) warmPage(href);
    expect(asked).toEqual([]);
  });

  it("is forgotten with the kept lists: after a company switch nothing counts as ready, and nothing waiting is asked for", () => {
    const menu = sharedReadyPages((href) => { asked.push(href); });
    notePageUsed("/invoices");
    menu.one("/quotes");
    menu.later("/jobs");
    menu.all(["/customers"]);
    forgetKeptLists();
    vi.advanceTimersByTime(LATER_MS * 2);
    expect(asked).toEqual(["/quotes"]);
    menu.one("/quotes");
    expect(asked).toEqual(["/quotes", "/quotes"]);
    expect(menuOpenPages(["/dashboard", "/quotes", "/jobs", "/invoices"], "/dashboard")).toEqual(["/quotes", "/jobs", "/invoices"]);
  });
});

describe("which pages opening the phone menu gets ready", () => {
  const menu = ["/dashboard", "/rfq", "/quotes", "/jobs", "/schedule", "/invoices", "/customers"];
  beforeEach(() => { vi.stubGlobal("window", {}); forgetKeptLists(); });
  afterEach(() => { forgetKeptLists(); vi.unstubAllGlobals(); });

  it("the first three of the menu when nothing has been used yet, never the page that is open", () => {
    expect(menuOpenPages(menu, "/dashboard")).toEqual(["/rfq", "/quotes", "/jobs"]);
    expect(menuOpenPages(menu, "/rfq")).toEqual(["/dashboard", "/quotes", "/jobs"]);
  });

  it("the ones used last, newest first, four at the most", () => {
    for (const path of ["/dashboard", "/customers", "/invoices", "/quotes", "/schedule", "/jobs"]) notePageUsed(path);
    expect(menuOpenPages(menu, "/jobs")).toEqual(["/schedule", "/quotes", "/invoices", "/customers"]);
    expect(menuOpenPages(menu, "/jobs")).toHaveLength(MENU_OPEN_PAGES);
  });

  it("only pages that are in this person's menu now (a page switched off, or another view's)", () => {
    notePageUsed("/invoices");
    notePageUsed("/quotes");
    expect(menuOpenPages(["/dashboard", "/jobs"], "/dashboard")).toEqual(["/jobs"]);
  });
});

describe("components/sidebar.tsx uses it only on what the person does", () => {
  const sidebar = readFileSync(path.resolve(__dirname, "../../components/sidebar.tsx"), "utf8");
  const topbar = readFileSync(path.resolve(__dirname, "../../components/topbar.tsx"), "utf8");

  it("the menu's everyday tabs follow a real mouse movement over the menu, never the page opening or a finger", () => {
    expect(sidebar).toContain("onPointerMove={onMenuMove}");
    expect(sidebar).toMatch(/if \(event\.pointerType === "mouse"\) readyPages\.all\(/);
    // The only other round is the phone menu's, once per opening (below).
    expect(sidebar.match(/readyPages\.all\(/g)).toHaveLength(2);
    expect(sidebar).not.toContain("setInterval");
  });

  it("the phone menu's few pages follow the person opening it: the always-visible menu never does it, and nothing else opens the drawer", () => {
    expect(sidebar).toContain("openedByPerson = false");
    expect(sidebar).toMatch(/if \(!openedByPerson\) return;\s+const drawn = setTimeout\(\(\) => readyPages\.all\(menuOpenPages\(/);
    expect(sidebar).toContain("return () => clearTimeout(drawn);");
    expect(sidebar.match(/<SidebarContent \/>/g)).toHaveLength(1);
    // Only the drawer says so. It opens on a tap (Radix onOpenChange); a page arriving only ever closes it.
    expect(topbar.match(/openedByPerson/g)).toHaveLength(1);
    expect(topbar).toContain("<SidebarContent openedByPerson ");
    expect(topbar).toContain("const [menuOpen, setMenuOpen] = useState(false);");
    // The status chip is the one other way in, also a tap.
    expect(topbar.match(/setMenuOpen\(true\)/g)).toHaveLength(1);
    expect(topbar).toContain("onOpen={() => setMenuOpen(true)}");
  });

  it("a page just left is kept for the way back; Settings is still opened as a full page load", () => {
    expect(sidebar).toContain("if (left !== pathname && EVERYDAY_PAGES.has(left)) readyPages.later(left);");
    expect(sidebar).toContain("if (needsFullDocumentLoad(href) || href === pathname) return;");
    const everyday = sidebar.slice(sidebar.indexOf("const EVERYDAY_PAGES"), sidebar.indexOf("]);", sidebar.indexOf("const EVERYDAY_PAGES")));
    expect(everyday).toContain('"/quotes"');
    expect(everyday).not.toMatch(/"\/(settings|admin|platform|ai-helper)/);
  });
});
