// @vitest-environment jsdom
/**
 * BOUNDARY (module 7, Shared UI): what lets the browser show the answer to a tap before the heavy work. Made-up parts only; nothing leaves the test.
 * Proves: the page is marked as covered for exactly as long as a shared Dialog or Sheet has its backdrop up, and the mark outlives Radix's own hold on
 * <body>; menus have no such mark; the list behind a form isn't drawn as the form opens, and is drawn after it has closed; a dialog whose code is
 * still on its way says so, can be closed, and never opens afterwards by itself.
 */
import { readFileSync } from "node:fs";
import { act, type ComponentProps, createElement, type FC, Fragment } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { StillBehind } from "@/components/quotes/still-behind";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { dialogOnDemand, WAITING_SHOWN_MS } from "@/components/ui/on-demand";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { PAGE_COVERED } from "@/lib/ui/page-covered";

let root: Root;
let host: HTMLElement;
const wait = (ms = 60) => act(async () => { await new Promise((done) => setTimeout(done, ms)); });
const draw = (element: React.ReactNode) => act(async () => root.render(element));
const covered = () => document.body.hasAttribute(PAGE_COVERED);
const off = () => undefined;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); await wait(); host.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("the page under a Dialog or a Sheet", () => {
  const box = (open: boolean) => createElement(Dialog, { open }, createElement(DialogContent, { "aria-describedby": undefined }, createElement(DialogTitle, null, "A box")));
  const menu = (open: boolean) => createElement(Sheet, { open }, createElement(SheetContent, { side: "left", "aria-describedby": undefined }, createElement(SheetTitle, null, "The menu")));

  it("is marked while either is open, until the last one has closed and <body> takes taps again", async () => {
    await draw(createElement(Fragment, null, menu(true), box(false)));
    expect(covered()).toBe(true);
    expect(document.body.style.pointerEvents).toBe("none");
    await draw(createElement(Fragment, null, menu(true), box(true)));
    await draw(createElement(Fragment, null, menu(false), box(true)));
    await wait();
    expect(covered()).toBe(true);

    // The mark goes last: without it Radix's "no taps" on <body> would reach every element for a moment.
    const seen: string[] = [];
    const watch = new MutationObserver(() => { seen.push(`${covered() ? "covered" : "open"} ${document.body.style.pointerEvents || "taps"}`); });
    watch.observe(document.body, { attributes: true });
    await draw(createElement(Fragment, null, menu(false), box(false)));
    await wait();
    watch.disconnect();
    expect(seen.at(-1)).toBe("open taps");
    expect(seen).not.toContain("open none");
    expect(document.body.style.pointerEvents).not.toBe("none");
  });

  it("keeps its own style: neither the taps nor the scroll lock's variable are handed down to the page, and messages stay out of reach", () => {
    const css = readFileSync("app/globals.css", "utf8");
    expect(css).toMatch(/@property --removed-body-scroll-bar-size \{[^}]*inherits: false;/);
    expect(css).toContain(`body[${PAGE_COVERED}] { pointer-events: auto !important; }`);
    expect(css).toContain(`body[${PAGE_COVERED}] [data-sonner-toaster] { pointer-events: none; }`);
  });
});

describe("the list behind a form", () => {
  it("isn't drawn as the form opens, unless what it shows changed with it; the form closing draws it, after the form has gone", async () => {
    const steps: string[] = [];
    const List = ({ shows }: { shows: number }) => { steps.push(`list ${shows}`); return null; };
    const Form = ({ open }: { open: boolean }) => { steps.push(open ? "form" : "no form"); return null; };
    const page = (open: boolean, shows: number) => createElement(Fragment, null, createElement(Form, { open }), createElement(StillBehind as FC<Omit<ComponentProps<typeof StillBehind>, "children">>, { covered: open, watch: [shows] }, createElement(List, { shows })));
    await draw(page(false, 1));
    await draw(page(true, 1));
    expect(steps).toEqual(["no form", "list 1", "form"]);
    await draw(page(true, 2));
    expect(steps.at(-1)).toBe("list 2");
    steps.length = 0;
    await draw(page(false, 2));
    expect(steps).toEqual(["no form", "list 2"]);
    steps.length = 0;
    await draw(page(false, 3));
    expect(steps).toEqual(["no form", "list 3"]);
  });
});

describe("a dialog whose code is still on its way", () => {
  type Props = { open: boolean; onClose: () => void };
  const Real = ({ open }: Props) => (open ? createElement("p", null, "The real one") : null);
  const waiting = () => document.querySelector('[data-testid="dialog-waiting"]');

  it("shows the usual dialog after a moment, then the part in its place", async () => {
    let arrive: (part: typeof Real) => void = off;
    const Part = dialogOnDemand<Props>(() => new Promise((done) => { arrive = done; }), (props) => props.open);
    await draw(createElement(Part, { open: true, onClose: off }));
    expect(waiting()).toBeNull();
    await wait(WAITING_SHOWN_MS + 40);
    expect(waiting()?.getAttribute("role")).toBe("dialog");
    expect(waiting()?.querySelector("[role=status]")?.getAttribute("aria-label")).toBe("Loading");
    await act(async () => arrive(Real));
    await wait();
    expect(waiting()).toBeNull();
    expect(host.textContent).toBe("The real one");
  });

  it("a part that is quick never shows it", async () => {
    const Part = dialogOnDemand<Props>(async () => Real, (props) => props.open);
    await draw(createElement(Part, { open: true, onClose: off }));
    await wait(WAITING_SHOWN_MS + 40);
    expect(waiting()).toBeNull();
    expect(host.textContent).toBe("The real one");
  });

  it("closed meanwhile, it runs the part's own close and the part stays shut when it arrives", async () => {
    let arrive: (part: typeof Real) => void = off;
    const Part = dialogOnDemand<Props>(() => new Promise((done) => { arrive = done; }), (props) => props.open);
    const onClose = vi.fn();
    await draw(createElement(Part, { open: true, onClose }));
    await wait(WAITING_SHOWN_MS + 40);
    await act(async () => { [...waiting()!.querySelectorAll("button")].find((b) => b.textContent === "Close")!.click(); });
    expect(onClose).toHaveBeenCalledTimes(1);
    await draw(createElement(Part, { open: false, onClose }));
    expect(waiting()).toBeNull();
    await act(async () => arrive(Real));
    await wait();
    expect(host.textContent).toBe("");
  });
});
