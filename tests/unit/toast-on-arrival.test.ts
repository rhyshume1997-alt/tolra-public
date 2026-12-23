/**
 * BOUNDARY (module 7, Shell): a message a page sends by itself as it opens is shown.
 * Inputs: the app's own <Toaster> (sonner) and the order app/layout.tsx puts it in.
 * Outputs: proof that the message is lost when <Toaster> comes after the page and shown when it comes before, and that the layout has it before.
 * Must not change: sonner listens again each time its list changes, and React runs effects in the order things stand on the page. So a page
 * whose list arrives in the same moment as a toast.dismiss() (chasing paused, archived marks) spoke while nobody was listening.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { JSDOM } from "jsdom";
import { act, createElement, Fragment, useEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let dom: JSDOM;
let root: Root;
const wait = (ms: number) => act(async () => { await new Promise((go) => setTimeout(go, ms)); });

beforeEach(() => {
  vi.resetModules();
  dom = new JSDOM('<!doctype html><body><div id="root"></div></body>', { pretendToBeVisual: true });
  dom.window.matchMedia = (() => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} })) as never;
  for (const name of ["window", "document", "HTMLElement", "Element", "Node", "requestAnimationFrame", "cancelAnimationFrame", "matchMedia", "getComputedStyle"] as const) vi.stubGlobal(name, name === "window" ? dom.window : (dom.window as never)[name]);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});
afterEach(async () => { await act(async () => root.unmount()); vi.unstubAllGlobals(); dom.window.close(); });

/** A page whose list arrives in the same moment as an "all clear" (toast.dismiss) from something else on it. */
async function open(order: "toaster first" | "page first"): Promise<string> {
  const { toast } = await import("sonner");
  const { Toaster } = await import("@/components/ui/sonner");
  let arrive = () => {};
  function Page() {
    const [loaded, setLoaded] = useState(false);
    arrive = () => setLoaded(true);
    useEffect(() => { if (loaded) toast.info("That invoice isn't available."); }, [loaded]);
    return null;
  }
  const page = createElement(Page, { key: "page" });
  const toaster = createElement(Toaster, { key: "toaster", richColors: true });
  root = createRoot(dom.window.document.getElementById("root")!);
  await act(async () => { root.render(createElement(Fragment, null, order === "toaster first" ? [toaster, page] : [page, toaster])); });
  await wait(20);
  await act(async () => {
    toast.dismiss("archive-invoices");
    // sonner passes the dismissal on in the next frame and applies it in the one after: the list arrives in that same moment.
    await new Promise<void>((go) => dom.window.requestAnimationFrame(() => dom.window.requestAnimationFrame(() => { arrive(); go(); })));
  });
  await wait(60);
  return dom.window.document.body.textContent ?? "";
}

describe("a message a page sends as it opens", () => {
  it("is lost when <Toaster> comes after the page (why the order matters)", async () => {
    expect(await open("page first")).not.toContain("That invoice isn't available.");
  });
  it("is shown when <Toaster> comes before the page", async () => {
    expect(await open("toaster first")).toContain("That invoice isn't available.");
  });
  it("app/layout.tsx has <Toaster> before the page", () => {
    const body = readFileSync(path.join(process.cwd(), "app/layout.tsx"), "utf8").split("<body")[1];
    expect(body.indexOf("<Toaster")).toBeGreaterThan(0);
    expect(body.indexOf("<Toaster")).toBeLessThan(body.indexOf("{children}"));
  });
});
