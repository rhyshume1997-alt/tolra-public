// @vitest-environment jsdom
/**
 * BOUNDARY (module 7, Shell): which presses on a link start a page's early read (components/ui/ready-link.tsx, components/sidebar.tsx), what the menu
 * hands over (lib/use-menu-reads.ts), and parts of a page mounted after its first draw (components/ui/after-first-draw.tsx).
 * Outputs: proof that a read starts for a press that opens the page here and for no other, and that nothing is read ahead before the person is known.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const said = vi.hoisted(() => [] as string[]);
vi.mock("@/lib/early-read", () => ({
  startEarlyRead: (href: string) => said.push(`start ${href}`), cancelEarlyRead: () => said.push("cancel"), warmEarlyRead: (href: string) => said.push(`warm ${href}`),
  earlyReadsFor: (person: { owner: string }) => said.push(`person ${person.owner}`),
}));
vi.mock("@/lib/read-ahead", () => ({
  LIKELIEST: ["/jobs", "/invoices"],
  readAhead: (menu: string[], how: "idle" | { opened: { next: string[]; after: number } }) => said.push(`ahead ${menu.join(" ")} ${how === "idle" ? how : `opened ${how.opened.after} next ${how.opened.next.join(" ")}`}`),
}));
vi.mock("@/lib/ready-pages", () => ({ warmPage: () => undefined }));
vi.mock("next/link", async () => {
  const { createElement: element } = await import("react");
  return { default: (props: Record<string, unknown>) => element("a", { ...props, prefetch: undefined }) };
});

import { AfterFirstDraw } from "@/components/ui/after-first-draw";
import { ReadyLink } from "@/components/ui/ready-link";
import { useMenuReads } from "@/lib/use-menu-reads";

let root: Root;
let host: HTMLElement;
const draw = async (node: ReactNode) => { await act(async () => { root.render(node); }); };
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  said.length = 0;
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  host.addEventListener("click", (event) => event.preventDefault());
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.useRealTimers(); });

describe("a link to another page", () => {
  const send = (type: string, init: MouseEventInit = {}) => { said.length = 0; act(() => { host.querySelector("a")!.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, ...init })); }); return said.filter((line) => !line.startsWith("warm")); };

  it("starts the read when it is pressed and when it is tapped; a finger that scrolls stops it", async () => {
    await draw(createElement(ReadyLink, { href: "/jobs?filter=x" }, "Jobs"));
    expect(send("pointerdown")).toEqual(["start /jobs?filter=x"]);
    expect(send("click")).toEqual(["start /jobs?filter=x"]);
    expect(send("pointercancel")).toEqual(["cancel"]);
  });

  it("starts nothing when the page opens in another tab, when the page handles the tap itself, or for being looked at", async () => {
    await draw(createElement(ReadyLink, { href: "/jobs" }, "Jobs"));
    expect(send("click", { ctrlKey: true })).toEqual(["cancel"]);
    expect(send("pointerdown", { ctrlKey: true })).toEqual([]);
    expect(send("mouseover")).toEqual([]);
    expect(send("focusin")).toEqual([]);
    await draw(createElement(ReadyLink, { href: "/jobs", target: "_blank" }, "Jobs"));
    expect(send("pointerdown")).toEqual([]);
    await draw(createElement(ReadyLink, { href: "/jobs", onClick: (event) => event.preventDefault() }, "Jobs"));
    expect(send("click")).toEqual(["cancel"]);
  });

  it("the side menu does the same: the main button's press and the tap start it, a scrolling finger and another tab cancel it", () => {
    const sidebar = readFileSync(path.resolve(__dirname, "../../components/sidebar.tsx"), "utf8");
    expect(sidebar).toContain("if (event.button === 0) earlyReadPress.down(item.href);");
    expect(sidebar).toContain("const onNavPointerCancel = () => earlyReadPress.cancel();");
    expect(sidebar).toContain("onPointerCancel={onNavPointerCancel}");
    expect(sidebar.replace(/\s+/g, " ")).toContain("if (staysHere(event)) earlyReadPress.cancel(); else earlyReadPress.tap(item.href);");
    expect(sidebar).toContain("menu: visibleHrefs, pathname, opened: openedByPerson");
  });
});

describe("what the menu tells", () => {
  type Told = Parameters<typeof useMenuReads>[0];
  function Menu(props: Partial<Told>) {
    useMenuReads({ profile: { id: "sam", organization_id: "org-a" }, role: "admin", menu: ["/dashboard", "/jobs"], pathname: "/dashboard", opened: false, openedAfter: 300, likely: () => ["/jobs"], ...props });
    return null;
  }

  it("on the Dashboard: who is signed in, and this person's own menu, once however often it is drawn", async () => {
    await draw(createElement(Menu));
    await draw(createElement(Menu, { menu: ["/dashboard", "/jobs"] }));
    expect(said).toEqual(["person org-a:sam", "ahead /dashboard /jobs idle"]);
  });

  it("nothing before the person is known, and nothing read ahead on another page", async () => {
    await draw(createElement(Menu, { profile: null }));
    expect(said).toEqual([]);
    await draw(createElement(Menu, { pathname: "/quotes" }));
    expect(said).toEqual(["person org-a:sam"]);
  });

  it("the phone menu, opened on any page: told as opened, with the pages used last, and the reads' code once it has slid in, the likeliest first", async () => {
    vi.useFakeTimers();
    await draw(createElement(Menu, { pathname: "/quotes", opened: true, likely: () => ["/dashboard"] }));
    expect(said).toEqual(["person org-a:sam", "ahead /dashboard /jobs opened 300 next /dashboard"]);
    await act(async () => { vi.advanceTimersByTime(300); });
    expect(said.slice(2)).toEqual(["warm /jobs", "warm /dashboard"]);
  });
});

describe("AfterFirstDraw", () => {
  it("draws its parts after the page, waits while it is told to, and keeps them from then on", async () => {
    const seen: string[] = [];
    const Part = () => { seen.push("part"); return createElement("i"); };
    const Page = ({ wait }: { wait: boolean }) => { seen.push("page"); return createElement(AfterFirstDraw, { wait } as Parameters<typeof AfterFirstDraw>[0], createElement(Part)); };
    await draw(createElement(Page, { wait: true }));
    expect(seen).toEqual(["page"]);
    await draw(createElement(Page, { wait: false }));
    expect(seen).toEqual(["page", "page", "part"]);
    await draw(createElement(Page, { wait: true }));
    expect(host.querySelector("i")).not.toBeNull();
  });
});
