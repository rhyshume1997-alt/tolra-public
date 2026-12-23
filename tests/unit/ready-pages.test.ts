/**
 * BOUNDARY (module 7, Shell): the side menu's pages are fetched before the click (lib/ready-pages.ts), and never by themselves.
 * Inputs: lib/ready-pages.ts with a pretend fetch and a pretend clock; the source of components/sidebar.tsx.
 * Outputs: proof that a page is asked for once while it is kept and again once it isn't, that the rest of the menu follows a step at a time
 * behind the link under the mouse, that nothing is asked for offline, and that only the person's own use of the menu sets it off.
 * Must not change: the five minutes (Next's own `static` stale time) and the "never by itself" rule: every request restarts the 12-hour sign-out.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createReadyPages, KEPT_MS, STEP_MS } from "@/lib/ready-pages";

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
});

describe("components/sidebar.tsx uses it only on what the person does", () => {
  const sidebar = readFileSync(path.resolve(__dirname, "../../components/sidebar.tsx"), "utf8");

  it("the menu's everyday tabs follow a real mouse movement over the menu, never the page opening or a finger", () => {
    expect(sidebar).toContain("onPointerMove={onMenuMove}");
    expect(sidebar).toMatch(/if \(event\.pointerType === "mouse"\) readyPages\.all\(/);
    expect(sidebar.match(/readyPages\.all\(/g)).toHaveLength(1);
    expect(sidebar).not.toContain("setInterval");
  });

  it("a page just left is kept for the way back; Settings is still opened as a full page load", () => {
    expect(sidebar).toContain("if (left !== pathname && EVERYDAY_PAGES.has(left)) readyPages.one(left);");
    expect(sidebar).toContain("if (needsFullDocumentLoad(href) || href === pathname) return;");
    const everyday = sidebar.slice(sidebar.indexOf("const EVERYDAY_PAGES"), sidebar.indexOf("]);", sidebar.indexOf("const EVERYDAY_PAGES")));
    expect(everyday).toContain('"/quotes"');
    expect(everyday).not.toMatch(/"\/(settings|admin|platform|ai-helper)/);
  });
});
