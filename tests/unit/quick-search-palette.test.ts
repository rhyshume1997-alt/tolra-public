/**
 * @vitest-environment jsdom
 * BOUNDARY (module 7, Shell: quick search on screen, components/quick-search.tsx and quick-search-palette.tsx).
 * Inputs: the real components in jsdom, with the person, the menu settings, the router and the database client stood in for.
 * Outputs: proof of opening, the keyboard, waiting before asking, late answers being ignored, failures being said, and the focus going back.
 * Must not change: the workshop case checks the reads that were sent, not only what is on screen.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { act, createElement } from "react";
import { type Root, createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Reply = { data: unknown; error: unknown };
type Read = { table: string; or: string; signal: AbortSignal; answer: (rows: unknown[] | Error) => void };
const stage = vi.hoisted(() => ({
  reads: [] as unknown[],
  push: vi.fn(),
  user: { activeRole: "office", hiddenSections: [] as string[], profile: { organization_id: "org-1" } },
  settings: { hiddenNav: [] as string[], loaded: true },
}));
const reads = stage.reads as Read[];

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: stage.push }) }));
vi.mock("@/lib/use-user", () => ({ useUser: () => stage.user }));
vi.mock("@/lib/org-settings", () => ({ useOrgSettings: () => stage.settings }));
vi.mock("@/lib/supabase", () => ({
  isSupabaseConfigured: true,
  supabase: {
    from(table: string) {
      let done: (reply: Reply) => void;
      const reply = new Promise<Reply>((resolve) => { done = resolve; });
      const read = { table, answer: (rows: unknown[] | Error) => done(rows instanceof Error ? { data: null, error: rows } : { data: rows, error: null }) } as Read;
      const query: Record<string, unknown> = { then: reply.then.bind(reply) };
      for (const step of ["select", "eq", "order", "limit"]) query[step] = () => query;
      query.or = (filter: string) => { read.or = filter; return query; };
      query.abortSignal = (signal: AbortSignal) => { read.signal = signal; stage.reads.push(read); return query; };
      return query;
    },
  },
}));

import { QuickSearch } from "@/components/quick-search";
import { QuickSearchPalette } from "@/components/quick-search-palette";
import { requestQuickSearch } from "@/lib/quick-search-open";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let opener: HTMLButtonElement;

const wait = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const box = () => document.querySelector<HTMLInputElement>('[data-testid="quick-search-input"]');
const dialog = () => document.querySelector('[data-testid="quick-search"]');
const options = () => [...document.querySelectorAll<HTMLElement>('[role="option"]')];
const said = (id: string) => document.querySelector(`[data-testid="${id}"]`)?.textContent ?? null;
const press = async (key: string, on: Element = document.activeElement ?? document.body, init: KeyboardEventInit = {}) => {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  await act(async () => { on.dispatchEvent(event); });
  await wait();
  return event;
};
const type = (value: string) => act(async () => {
  const input = box()!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
});
/** Answers every read still waiting: these tables with these rows, the rest with nothing. */
const answer = async (rows: Record<string, unknown[] | Error> = {}, which = reads) => {
  await act(async () => { for (const read of which) read.answer(rows[read.table] ?? []); });
  await wait();
};
const show = (load = async () => QuickSearchPalette) => act(async () => { root.render(createElement(QuickSearch, { load })); });
const openIt = async () => { await show(); opener.focus(); await press("k", opener, { ctrlKey: true }); };

const FOUND = {
  quotes: [{ id: "q1", quote_ref: "QUO-1", customer: "Acme" }],
  jobs: [{ id: "j1", job_no: "J-1", customer: "Acme" }, { id: "j2", job_no: "J-2", customer: "Acme" }],
};

beforeEach(() => {
  vi.useFakeTimers();
  reads.length = 0;
  stage.push.mockReset();
  stage.user = { activeRole: "office", hiddenSections: [], profile: { organization_id: "org-1" } };
  stage.settings = { hiddenNav: [], loaded: true };
  opener = document.body.appendChild(document.createElement("button"));
  const mount = document.body.appendChild(document.createElement("div"));
  root = createRoot(mount);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.useRealTimers();
});

describe("opening and closing", () => {
  it("Ctrl+K opens it with the focus in the box; Escape closes it and gives the focus back", async () => {
    await openIt();
    expect(document.activeElement).toBe(box());
    await press("Escape");
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(opener);
  });
  it("the Search button opens it too, and nothing is downloaded before that", async () => {
    const load = vi.fn(async () => QuickSearchPalette);
    await show(load);
    expect(load).not.toHaveBeenCalled();
    await act(async () => requestQuickSearch());
    await wait();
    expect(load).toHaveBeenCalledTimes(1);
    expect(box()).not.toBeNull();
  });
  it("Ctrl+K does nothing over another dialog, and is left to a rich text field", async () => {
    await show();
    const other = document.body.appendChild(document.createElement("div"));
    other.setAttribute("role", "dialog");
    other.dataset.state = "open";
    expect((await press("k", other, { ctrlKey: true })).defaultPrevented).toBe(true);
    expect(dialog()).toBeNull();
    other.remove();
    const rich = document.body.appendChild(document.createElement("div"));
    rich.setAttribute("contenteditable", "true");
    expect((await press("k", rich, { ctrlKey: true })).defaultPrevented).toBe(false);
    expect(dialog()).toBeNull();
  });
  it("a failed download is said, and can be tried again", async () => {
    const load = vi.fn(async () => QuickSearchPalette).mockRejectedValueOnce(new Error("offline"));
    await show(load);
    await press("k", document.body, { metaKey: true });
    expect(dialog()!.textContent).toContain("Search could not be loaded");
    await act(async () => { [...dialog()!.querySelectorAll("button")].find((button) => button.textContent === "Try again")!.click(); });
    await wait();
    expect(box()).not.toBeNull();
    expect(box()!.getAttribute("role")).toBe("combobox"); // the search itself, not the box that stands in for it
  });
});

describe("while the search downloads", () => {
  /** Opened, with the download under way until `arrive` (or `fail`) is called. */
  async function opening() {
    let arrive!: () => Promise<void>;
    let fail!: () => Promise<void>;
    const download = new Promise<typeof QuickSearchPalette>((resolve, reject) => {
      arrive = async () => { await act(async () => resolve(QuickSearchPalette)); await wait(); };
      fail = async () => { await act(async () => reject(new Error("offline"))); await wait(); };
    });
    const load = vi.fn(async () => QuickSearchPalette).mockReturnValueOnce(download);
    await show(load);
    opener.focus();
    await press("k", opener, { ctrlKey: true });
    return { arrive, fail };
  }
  it("there is a box with the focus at once, and what was typed is searched for when it arrives", async () => {
    const { arrive } = await opening();
    expect(dialog()!.textContent).toContain("Loading search...");
    expect(document.activeElement).toBe(box());
    await type("acme");
    for (const key of [" ", "Enter"]) expect((await press(key)).defaultPrevented).toBe(false);
    expect(dialog()).not.toBeNull();
    await arrive();
    expect(box()!.getAttribute("role")).toBe("combobox");
    expect(box()!.value).toBe("acme");
    expect(document.activeElement).toBe(box());
    expect([box()!.selectionStart, box()!.selectionEnd]).toEqual([4, 4]); // the next letter goes on the end
    await wait(250);
    expect(reads.map((read) => read.or)).toContain('name.ilike."%acme%"');
  });
  it("a failed download keeps what was typed, for the next try", async () => {
    const { fail } = await opening();
    await type("acme");
    await fail();
    expect(dialog()!.textContent).toContain("Search could not be loaded");
    expect(box()!.value).toBe("acme");
    await act(async () => { [...dialog()!.querySelectorAll("button")].find((button) => button.textContent === "Try again")!.click(); });
    await wait();
    expect(box()!.getAttribute("role")).toBe("combobox");
    expect(box()!.value).toBe("acme");
  });
  it("opened again, it starts empty", async () => {
    const { arrive } = await opening();
    await type("acme");
    await press("Escape");
    await arrive();
    await press("k", opener, { ctrlKey: true });
    expect(box()!.value).toBe("");
  });
});

describe("searching", () => {
  it("waits for a pause and for two characters before it asks", async () => {
    await openIt();
    await type("a");
    await wait(1000);
    expect(reads).toHaveLength(0);
    expect(said("quick-search-status")).toContain("at least 2 characters");
    await type("ac");
    await wait(100);
    await type("acm");
    await wait(249);
    expect(reads).toHaveLength(0);
    await wait(1);
    expect(reads.length).toBeGreaterThan(0);
    expect(new Set(reads.map((read) => /%(.*?)%/.exec(read.or)![1]))).toEqual(new Set(["acm"]));
  });
  it("asks for nothing until the company's menu settings are known", async () => {
    stage.settings = { hiddenNav: [], loaded: false };
    await openIt();
    await type("acme");
    await wait(1000);
    expect(reads).toHaveLength(0);
  });
  it("ignores a late answer to an earlier search", async () => {
    await openIt();
    await type("first");
    await wait(250);
    const first = [...reads];
    await type("second");
    await wait(250);
    const second = reads.slice(first.length);
    expect(first.every((read) => read.signal.aborted)).toBe(true);
    await answer({ jobs: [{ id: "new", job_no: "J-NEW", customer: "" }] }, second);
    await answer({ jobs: [{ id: "old", job_no: "J-OLD", customer: "" }] }, first);
    expect(options().map((option) => option.textContent)).toEqual(["J-NEW"]);
  });
  it("one category failing is named, and the rest still show", async () => {
    await openIt();
    await type("acme");
    await wait(250);
    await answer({ ...FOUND, invoices: new Error("refused") });
    expect(options()).toHaveLength(3);
    expect(said("quick-search-failed")).toBe("Invoices could not be searched just now. Try again in a moment.");
  });
  it("workshop: only jobs and delivery notes are asked for", async () => {
    stage.user = { ...stage.user, activeRole: "workshop" };
    await openIt();
    await type("acme");
    await wait(250);
    expect(reads.map((read) => read.table)).toEqual(["jobs", "delivery_notes"]);
  });
});

describe("the keyboard", () => {
  const searched = async () => { await openIt(); await type("acme"); await wait(250); await answer(FOUND); };
  const chosen = () => options().findIndex((option) => option.getAttribute("aria-selected") === "true");

  it("the arrows move through every category and round again, with the focus still in the box", async () => {
    await searched();
    expect(chosen()).toBe(0);
    await press("ArrowDown");
    expect(chosen()).toBe(1);
    expect(box()!.getAttribute("aria-activedescendant")).toBe(options()[1].id);
    await press("ArrowDown");
    await press("ArrowDown");
    expect(chosen()).toBe(0);
    await press("ArrowUp");
    expect(chosen()).toBe(2);
    expect(document.activeElement).toBe(box());
  });
  it("Enter goes to the chosen record and closes", async () => {
    await searched();
    await press("ArrowDown");
    await press("Enter");
    expect(stage.push).toHaveBeenCalledWith("/jobs?job=j1");
    expect(dialog()).toBeNull();
  });
  it("Enter does nothing while the answer on screen belongs to an earlier search", async () => {
    await searched();
    await type("acme ltd");
    await press("Enter");
    expect(stage.push).not.toHaveBeenCalled();
  });
  it("a tap opens a record as well", async () => {
    await searched();
    await act(async () => { options()[0].click(); });
    expect(stage.push).toHaveBeenCalledWith("/quotes?quote=q1");
  });
  it.each([
    ["suppliers", "/suppliers", { name: "Steel Ltd" }, "You're already on the Suppliers page. Look for Steel Ltd in the list."],
  ])("%s, already on that page: it stays open and says to look in the list there; from another page it goes there", async (table, page, row, words) => {
    const before = window.location.pathname;
    window.history.replaceState(null, "", page);
    stage.settings = { hiddenNav: ["sales-orders:on"], loaded: true };
    try {
      await openIt();
      await type("steel");
      await wait(250);
      await answer({ [table]: [{ id: "r1", ...row }] });
      await press("Enter");
      expect(dialog()).not.toBeNull();
      expect(said("quick-search-status")).toBe(words);
      expect(document.activeElement).toBe(box());
      expect(stage.push).not.toHaveBeenCalled();
      await type("steel l"); // another search: it is not said any more
      expect(said("quick-search-status")).toBe("Searching...");
      await type("steel");
      await wait(250);
      await answer({ [table]: [{ id: "r1", ...row }] });
      expect(said("quick-search-status")).toBe("1 result");
      window.history.replaceState(null, "", "/dashboard");
      await act(async () => { options()[0].click(); });
      expect(stage.push).toHaveBeenCalledWith(page);
      expect(dialog()).toBeNull();
    } finally { window.history.replaceState(null, "", before); }
  });
  it("a sales order opens itself, from any page: it no longer says to look for it in the list", async () => {
    stage.settings = { hiddenNav: ["sales-orders:on"], loaded: true };
    await openIt();
    await type("so-1");
    await wait(250);
    await answer({ sales_orders: [{ id: "s1", so_number: "SO-1", customer: "Acme" }] });
    expect(options()[0].textContent).not.toContain("Opens the");
    await press("Enter");
    expect(stage.push).toHaveBeenCalledWith("/sales-orders?order=s1");
    expect(dialog()).toBeNull();
  });
  it("a delivery note opens that note, not just its page", async () => {
    await openIt();
    await type("dn-1");
    await wait(250);
    await answer({ delivery_notes: [{ id: "d1", dn_number: "DN-1", customer: "Acme" }] });
    await press("Enter");
    expect(stage.push).toHaveBeenCalledWith("/delivery-notes?note=d1");
    expect(dialog()).toBeNull();
  });
  it("is a labelled combobox and listbox", async () => {
    await searched();
    const list = document.querySelector('[role="listbox"]')!;
    expect(box()!.getAttribute("role")).toBe("combobox");
    expect(box()!.getAttribute("aria-expanded")).toBe("true");
    expect(box()!.getAttribute("aria-controls")).toBe(list.id);
    for (const group of list.querySelectorAll('[role="group"]')) expect(document.getElementById(group.getAttribute("aria-labelledby")!)).not.toBeNull();
  });
});

describe("where it is wired in", () => {
  const read = (file: string) => readFileSync(path.resolve(__dirname, "../..", file), "utf8");
  it("the frame mounts it once, and the search itself is downloaded only when opened", () => {
    expect(read("components/dashboard-shell.tsx").match(/<QuickSearch \/>/g)).toHaveLength(1);
    const launcher = read("components/quick-search.tsx");
    expect(launcher).toContain('import("@/components/quick-search-palette")');
    expect(launcher).not.toMatch(/from "@\/components\/quick-search-palette"/);
    expect(launcher).not.toMatch(/from "@\/lib\/quick-search"/);
  });
  it("the menu has its button, and the top bar's box no longer answers Ctrl+K", () => {
    expect(read("components/sidebar.tsx").match(/data-testid="quick-search-button"/g)).toHaveLength(1);
    expect(read("components/global-search.tsx")).toContain('if (event.key !== "/" || !isSearchShortcut(event)) return;');
  });
});
