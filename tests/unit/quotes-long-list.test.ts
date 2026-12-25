// @vitest-environment jsdom
/**
 * BOUNDARY (module 3, Quotes): the real Quotes page, mounted over made-up quotes with a stand-in Supabase client (nothing leaves the test).
 * Inputs: the quotes, the view chosen before, how wide the window is, and answers that can be held back. Output: pass / fail only.
 * Proves what a person sees on a long list: 100 cards at a time in the usual order, the full number in every heading, the table's own bar
 * under them, no cards built on a computer showing the table, cards on a phone in every view, ticks and exports that still cover every
 * filtered quote, and a "Follow up" strip that leaves out answered quotes without a second wait.
 * Must not change: `resize` tells the page as a browser does, and a held answer holds the rows as they were when they were asked for.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;

const fake = vi.hoisted(() => {
  const state = {
    tables: {} as Record<string, Record<string, unknown>[]>,
    held: new Set<string>(),
    waiting: [] as Array<() => void>,
    reads: [] as string[],
    exported: [] as Array<{ format: string; refs: unknown[] }>,
  };
  const from = (table: string) => {
    let range: [number, number] | null = null;
    let one = false;
    const run = async () => {
      state.reads.push(table);
      let rows = structuredClone(state.tables[table] ?? []);
      if (range) rows = rows.slice(range[0], range[1] + 1);
      if (state.held.has(table)) await new Promise<void>((go) => state.waiting.push(go));
      return { data: one ? (rows[0] ?? null) : rows, error: null };
    };
    const builder: Record<string, unknown> = new Proxy({}, {
      get: (_target, key: string) => {
        if (key === "then") return (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => run().then(ok, bad);
        return (...args: unknown[]) => {
          if (key === "range") range = args as [number, number];
          if (key === "single" || key === "maybeSingle") one = true;
          return builder;
        };
      },
    });
    return builder;
  };
  const supabase = {
    from,
    rpc: async () => ({ data: null, error: null }),
    auth: { getUser: async () => ({ data: { user: { id: "u" } } }), getSession: async () => ({ data: { session: null } }) },
  };
  return { state, supabase };
});
const db = fake.state;

vi.mock("@/lib/supabase", () => ({ supabase: fake.supabase, isSupabaseConfigured: true }));
vi.mock("@/lib/use-user", () => {
  const useUser = () => ({ user: { id: "u" }, profile: { id: "u", role: "office", organization_id: "org-a" }, activeRole: "office", hiddenSections: [], loading: false, hasRole: () => true, hasAnyRole: () => true });
  return { useUser, useMaybeUser: useUser };
});
vi.mock("next/navigation", () => ({ useRouter: () => ({ push() {}, replace() {} }), usePathname: () => "/quotes", useSearchParams: () => new URLSearchParams() }));
vi.mock("@/lib/export-records", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  exportSpreadsheet: async (format: string, _title: string, _columns: unknown, rows: Array<{ ref: string }>) => { fake.state.exported.push({ format, refs: rows.map((row) => row.ref) }); },
}));

import QuotesPage from "@/app/(dashboard)/quotes/page";
import { clearArchiveCache } from "@/lib/archive";
import { forgetKeptLists } from "@/lib/kept-lists";
import { clearSalesCache } from "@/lib/quotes/sales-cache";

/** The window: its width decides every width query, and whoever listens is told when it changes. */
const screen = { width: 1280, listeners: new Set<() => void>() };
const wideEnough = (media: string) => {
  const at = /min-width:\s*([\d.]+)(px|rem)/.exec(media);
  return at ? screen.width >= Number(at[1]) * (at[2] === "rem" ? 16 : 1) : false;
};
async function resize(width: number) {
  await act(async () => { screen.width = width; for (const told of [...screen.listeners]) told(); });
}

let root: Root | null = null;
const settle = (ms = 20) => act(async () => { await new Promise((done) => setTimeout(done, ms)); });
async function open() {
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root!.render(createElement(QuotesPage)));
  await settle();
}
async function leave() {
  await act(async () => root?.unmount());
  root = null;
  document.body.innerHTML = "";
}
async function release(table: string) {
  db.held.delete(table);
  for (let i = 0; i < 5; i += 1) {
    db.waiting.splice(0).forEach((go) => go());
    await settle();
  }
}
const button = (label: string) => [...document.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent ?? "").trim() === label);
async function press(label: string) {
  const found = button(label);
  if (!found) throw new Error(`There is no "${label}" to press`);
  await act(async () => { found.click(); });
}

const texts = (selector: string) => [...document.querySelectorAll(selector)].map((el) => el.textContent);
const cards = () => texts("section[aria-label$=' quotes'] [data-slot='card-title']");
const headings = () => texts("section[aria-label$=' quotes'] h2");
const bars = () => texts("[data-testid='quotes-pagination']");
const tableRows = () => document.querySelectorAll("table[aria-label='Quotes'] tbody tr").length;

/** The quotes as the database gives them: number 1 is the oldest. */
const quote = (n: number, status: string, over: Row = {}): Row => ({
  id: `q${n}`, quote_ref: `QUO-${String(n).padStart(4, "0")}`, customer: n % 2 ? "Acme" : "Bolt and Co", total_value: n, status, description: "Part",
  created_at: new Date(Date.UTC(2026, 0, 1, 12) + n * 3_600_000).toISOString(), valid_until: "2099-01-01", vat_enabled: false, version: 1, ...over,
});
const quotes = (count: number, statusOf: (n: number) => string) => Array.from({ length: count }, (_, i) => quote(i + 1, statusOf(i + 1)));
/** Every card in the order the page has always used: drafts, then sent (the two open statuses), each newest first. */
const inOrder = (rows: Row[]) => ["draft", "sent"].flatMap((status) => rows.filter((row) => row.status === status).map((row) => row.quote_ref).reverse());

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
  Object.assign(db, { tables: {}, held: new Set(), waiting: [], reads: [], exported: [] });
  Object.assign(screen, { width: 1280, listeners: new Set() });
  window.localStorage.clear();
  window.matchMedia = ((media: string) => ({
    media,
    get matches() { return wideEnough(media); },
    addEventListener: (_type: string, told: () => void) => { screen.listeners.add(told); },
    removeEventListener: (_type: string, told: () => void) => { screen.listeners.delete(told); },
  })) as unknown as typeof window.matchMedia;
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 404 })));
  clearSalesCache();
  forgetKeptLists();
  clearArchiveCache();
});
afterEach(async () => { await leave(); vi.unstubAllGlobals(); });

describe("the cards of a long list", () => {
  it("1,482 quotes: 100 cards in the usual order, the full number in each heading, and the table's bar under them", async () => {
    const rows = quotes(1482, (n) => (n % 25 === 0 ? "draft" : "sent"));
    db.tables = { quotes: rows };
    await open();
    expect(cards()).toEqual(inOrder(rows).slice(0, 100));
    expect(headings()).toEqual(["Drafts (59)", "Sent (1423)"]);
    expect(bars()).toEqual(["Showing 100 of 1,482 quotesShow 100 moreShow all"]);
    const last = [...document.querySelectorAll("section[aria-label$=' quotes']")].at(-1)!;
    expect(last.compareDocumentPosition(document.querySelector("[data-testid='quotes-pagination']")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("a status with no card drawn yet is left out until Show more reaches it; Show all draws the rest and the bar goes", async () => {
    const rows = quotes(220, (n) => (n <= 130 ? "draft" : "sent"));
    db.tables = { quotes: rows };
    await open();
    expect(headings()).toEqual(["Drafts (130)"]);
    await press("Show 100 more");
    expect(cards()).toEqual(inOrder(rows).slice(0, 200));
    expect(headings()).toEqual(["Drafts (130)", "Sent (90)"]);
    expect(bars()).toEqual(["Showing 200 of 220 quotesShow 20 moreShow all"]);
    await press("Show all");
    expect(cards()).toEqual(inOrder(rows));
    expect(bars()).toEqual([]);
  });

  it("100 quotes or fewer: every card and no bar", async () => {
    const rows = quotes(100, (n) => (n % 2 ? "draft" : "sent"));
    db.tables = { quotes: rows };
    await open();
    expect(cards()).toEqual(inOrder(rows));
    expect(headings()).toEqual(["Drafts (50)", "Sent (50)"]);
    expect(bars()).toEqual([]);
  });

  it("Select all, the Customer box and the export cover every filtered quote, not just the drawn ones", async () => {
    const rows = quotes(260, () => "sent");
    db.tables = { quotes: rows };
    await open();
    await press("Select all 260 filtered");
    expect(document.querySelector("[role='toolbar'] [role='status']")?.textContent).toBe("260 selected of 260 filtered records260 rows are ticked. Bulk actions apply to all of them, including any not on screen.");
    expect([...document.querySelectorAll<HTMLInputElement>("section input[type='checkbox']")].map((box) => box.checked)).toEqual(Array(100).fill(true));
    await act(async () => { document.querySelector("section input[type='checkbox']")!.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    expect(document.querySelector("[role='toolbar'] [role='status']")?.textContent).toBe("259 selected of 260 filtered records259 rows are ticked. Bulk actions apply to all of them, including any not on screen.");

    const who = document.querySelector<HTMLSelectElement>("[role='group'][aria-label='Look up by date and name'] select")!;
    expect([...who.options].map((option) => option.textContent)).toEqual(["All customers", "Acme (130)", "Bolt and Co (130)"]);
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(who, "acme"); who.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(headings()).toEqual(["Sent (130)"]);
    expect(bars()).toEqual(["Showing 100 of 130 quotesShow 30 moreShow all"]);

    await act(async () => { button("Export")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
    await act(async () => { [...document.querySelectorAll<HTMLElement>("[role='menuitem']")].find((item) => item.textContent === "CSV")!.click(); });
    expect(db.exported).toEqual([{ format: "csv", refs: rows.filter((row) => row.customer === "Acme").map((row) => row.quote_ref).reverse() }]);
  });
});

describe("which of the table and the cards is built", () => {
  const rows = quotes(150, () => "sent");
  beforeEach(() => { db.tables = { quotes: rows }; });
  const remember = (view: string) => window.localStorage.setItem("view-mode:u:quotes", view);

  it("the List view on a computer has the table and no cards; below 768px the cards, with the same one bar; the table alone again when wider", async () => {
    remember("list");
    await open();
    expect([tableRows(), cards().length, bars().length]).toEqual([100, 0, 1]);
    await resize(767);
    expect(cards()).toEqual(inOrder(rows).slice(0, 100));
    expect(document.querySelector("section[aria-label='Sent quotes']")!.parentElement!.className).toContain("md:hidden");
    expect(bars()).toEqual(["Showing 100 of 150 quotesShow 50 moreShow all"]);
    await press("Show 50 more");
    expect([cards().length, bars().length]).toEqual([150, 0]);
    await resize(768);
    expect([tableRows(), cards().length, bars().length]).toEqual([150, 0, 0]);
  });

  it.each(["cards", "list"])("a phone shows the cards in the %s view", async (view) => {
    remember(view);
    screen.width = 390;
    await open();
    expect(cards()).toEqual(inOrder(rows).slice(0, 100));
    expect(bars()).toEqual(["Showing 100 of 150 quotesShow 50 moreShow all"]);
  });

  it("coming back to the List view on a computer never builds the cards, not even for the first draw", async () => {
    remember("list");
    await open();
    await leave();
    const sections = (nodes: NodeList) => [...nodes].filter((node) => node instanceof Element && (node.matches("section[aria-label$=' quotes']") || node.querySelector("section[aria-label$=' quotes']")));
    const seen: Node[] = [];
    const watch = new MutationObserver((changes) => { for (const change of changes) seen.push(...sections(change.addedNodes), ...sections(change.removedNodes)); });
    watch.observe(document.body, { childList: true, subtree: true });
    await open();
    watch.disconnect();
    expect([tableRows(), seen.length]).toEqual([100, 0]);
  });

  it("printing from the List view has the cards on the page, as paper is narrower than 768px, and they go again afterwards", async () => {
    remember("list");
    await open();
    await act(async () => { window.dispatchEvent(new Event("beforeprint")); });
    expect(cards()).toEqual(inOrder(rows).slice(0, 100));
    await act(async () => { window.dispatchEvent(new Event("afterprint")); });
    expect(cards()).toEqual([]);
  });
});

describe("who has replied is asked with the quotes, not after them", () => {
  const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
  const chased = () => document.querySelector("[data-testid='followup-stale']")?.textContent ?? "";
  const replies = () => db.reads.filter((table) => table === "inbound_emails" || table === "inbound_email_record_links").sort();
  beforeEach(() => {
    db.tables = {
      quotes: [quote(1, "sent", { sent_at: daysAgo(10) }), quote(2, "sent", { sent_at: daysAgo(10) }), quote(3, "sent", { sent_at: daysAgo(10) })],
      inbound_emails: [{ id: "m1", linked_quote_id: "q1", received_at: daysAgo(3), kind: "reply" }],
    };
  });

  it("both reads have started while the quotes are still on their way, and the strip leaves out the answered quote", async () => {
    db.held.add("quotes");
    await open();
    expect(replies()).toEqual(["inbound_email_record_links", "inbound_emails"]);
    await release("quotes");
    expect(chased()).toMatch(/^Awaiting reply 7\+ days: 2 /);
    expect(replies()).toEqual(["inbound_email_record_links", "inbound_emails"]);
  });

  it("a change saved while they run asks them again with the quotes", async () => {
    db.held.add("quotes");
    await open();
    clearSalesCache("org-a");
    db.tables.inbound_email_record_links = [{ record_id: "q2", inbound_emails: { received_at: daysAgo(2), kind: "reply" } }];
    await release("quotes");
    expect(replies()).toEqual(["inbound_email_record_links", "inbound_email_record_links", "inbound_emails", "inbound_emails"]);
    expect(chased()).toMatch(/^Awaiting reply 7\+ days: 1 /);
  });
});
