/**
 * BOUNDARY (module 7, Shell): lists read before the tap that opens them (lib/read-ahead.ts), with pretend pages and a pretend clock.
 * Outputs: proof of every limit: only the pages handed in, once per sign-in, a few at most, one at a time, only while the page is calm (the likeliest
 * once the phone menu is open excepted) and it is allowed; after a refresh two at most, and only for the menu; stopped by a press; nothing while any
 * tab switches company, nothing with save data, on 2g, offline, hidden or in a support session.
 * Must not change: the limits are what makes reading ahead cost a company next to nothing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase", () => ({ supabase: null, isSupabaseConfigured: false }));
const board = vi.hoisted(() => ({ reads: 0, read: [] as string[] }));
vi.mock("@/lib/early-read-pages", () => {
  const read = { question: () => "q", ask: () => ({ answer: Promise.resolve() }), ahead: { needed: () => true, read: async ({ path }: { path: string }) => { board.reads += 1; board.read.push(path); } } };
  return { EARLY_READ_PAGES: Object.fromEntries(["/orders", "/quotes", "/invoices", "/jobs", "/notes"].map((path) => [path, async () => read])) };
});
vi.mock("@/lib/ready-pages", async (original) => ({ ...(await original<typeof import("@/lib/ready-pages")>()), warmPage: (path: string) => { warmed.push(path); } }));
const warmed = vi.hoisted(() => [] as string[]);

import { ORGANIZATION_SWITCH_KEY } from "@/lib/access-recheck";
import { earlyReadsFor, type EarlyVisit, type PageRead } from "@/lib/early-read";
import { forgetKeptLists } from "@/lib/kept-lists";
import { setSupportSession } from "@/lib/offline/store";
import { CALM_MS, createReadAhead, READ_AHEAD_PAGES, readAhead, RESUME_MS } from "@/lib/read-ahead";

const SAM = { owner: "org-a:sam", orgId: "org-a", userId: "sam", role: "admin" };

describe("lib/read-ahead", () => {
  let read: string[] = [];
  let ready: string[] = [];
  let signals: AbortSignal[] = [];
  let kept = new Set<string>();
  let calm = 10_000;
  let allowed = true;
  let askedFor: string[] = [];
  let person: typeof SAM | null = SAM;
  /** The reads on their way, when they are held. */
  let hold = false;
  let held: (() => void)[] = [];
  const page = { question: () => "all", ask: () => ({ answer: Promise.resolve() }), ahead: {
    needed: ({ path }: EarlyVisit) => !kept.has(path),
    read: async ({ path }: EarlyVisit, signal: AbortSignal) => { read.push(path); signals.push(signal); if (hold) await new Promise<void>((resolve) => held.push(resolve)); },
  } } satisfies PageRead;
  const make = (load: (path: string) => Promise<PageRead | null> = async () => page) =>
    createReadAhead({ person: () => person, load, allowed: (orgId) => { askedFor.push(orgId); return allowed; }, calmFor: () => calm, whenIdle: (run) => run(), pageReady: (path) => { ready.push(path); } });
  const after = (ms: number) => vi.advanceTimersByTimeAsync(ms);

  beforeEach(() => { vi.useFakeTimers(); Object.assign(board, { reads: 0, read: [] }); askedFor = []; read = []; ready = []; signals = []; kept = new Set(); calm = 10_000; allowed = true; person = SAM; hold = false; held = []; });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it("reads the pages it was given, in order, one at a time, and each once per sign-in", async () => {
    hold = true;
    const ahead = make();
    ahead.begin(["/a", "/b"]);
    await after(0);
    expect(read).toEqual(["/a"]);
    await after(60_000);
    expect(read).toEqual(["/a"]);
    held.shift()!();
    await after(0);
    expect(read).toEqual(["/a", "/b"]);
    held.shift()!();
    await after(0);
    ahead.begin(["/a", "/b"]);
    await after(60_000);
    expect(read).toEqual(["/a", "/b"]);
    ahead.forget();
    ahead.begin(["/a"]);
    await after(0);
    expect(read).toEqual(["/a", "/b", "/a"]);
  });

  it("leaves a page that is kept already, one without such a read, and one that fails", async () => {
    kept.add("/kept");
    const ahead = make(async (path) => (path === "/none" ? { ...page, ahead: undefined } : path === "/bad" ? { ...page, ahead: { ...page.ahead, read: async () => { throw new Error("no answer"); } } } : page));
    ahead.begin(["/kept", "/none", "/bad", "/last"]);
    await after(50);
    expect(read).toEqual(["/last"]);
    expect(ready).toEqual(["/kept", "/bad", "/last"]);
  });

  it("reads READ_AHEAD_PAGES lists at most", async () => {
    make().begin(Array.from({ length: READ_AHEAD_PAGES + 3 }, (_, i) => `/p${i}`));
    await after(1_000);
    expect(read).toHaveLength(READ_AHEAD_PAGES);
  });

  it("waits until the open page's own requests are done, and gives up on a page that never goes quiet", async () => {
    calm = CALM_MS - 1;
    const ahead = make();
    ahead.begin(["/a"]);
    await after(1_000);
    expect(read).toEqual([]);
    calm = CALM_MS;
    await after(200);
    expect(read).toEqual(["/a"]);
    calm = 0;
    ahead.begin(["/b"]);
    await after(600_000);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a press stops it at once, request included, and it goes on after a while; a page stopped twice is left", async () => {
    hold = true;
    const ahead = make();
    ahead.begin(["/a", "/b"]);
    await after(0);
    ahead.pressed();
    expect(signals[0].aborted).toBe(true);
    await after(RESUME_MS - 1);
    expect(read).toEqual(["/a"]);
    await after(1);
    expect(read).toEqual(["/a", "/a"]);
    ahead.pressed();
    await after(RESUME_MS);
    expect(read).toEqual(["/a", "/a", "/b"]);
  });

  it("the pages told to go now don't wait for a quiet moment, until the person presses something", async () => {
    calm = 0;
    hold = true;
    const ahead = make();
    ahead.begin(["/a", "/b", "/c"], 300, ["/a", "/b"]);
    await after(299);
    expect(read).toEqual([]);
    await after(1);
    expect(read).toEqual(["/a"]);
    held.shift()!();
    await after(0);
    expect(read).toEqual(["/a", "/b"]);
    ahead.pressed();
    await after(RESUME_MS + 1_000);
    expect(read).toEqual(["/a", "/b"]);
    calm = CALM_MS;
    await after(200);
    expect(read).toEqual(["/a", "/b", "/b"]);
  });

  it("another list of pages stops the one that is being read when it is not on it, and reads only its own", async () => {
    hold = true;
    const ahead = make();
    ahead.begin(["/a", "/b"]);
    await after(0);
    ahead.begin(["/c"]);
    expect(signals[0].aborted).toBe(true);
    await after(0);
    held.splice(0).forEach((go) => go());
    await after(5_000);
    expect(read).toEqual(["/a", "/c"]);
  });

  it("whether it may is asked for the person's company, and once more when the page's code is in", async () => {
    let code!: (page: PageRead) => void;
    make(() => new Promise((done) => { code = done; })).begin(["/a"]);
    await after(0);
    expect(new Set(askedFor)).toEqual(new Set(["org-a"]));
    allowed = false;
    code(page);
    await after(1_000);
    expect(read).toEqual([]);
    expect(ready).toEqual([]);
  });

  it("nothing without a person, or while it isn't allowed", async () => {
    person = null;
    make().begin(["/a"]);
    await after(1_000);
    person = SAM;
    allowed = false;
    make().begin(["/a"]);
    await after(1_000);
    expect(read).toEqual([]);
  });

  describe("on this device", () => {
    let nav: Record<string, unknown>;
    let hidden = false;
    let listeners: Record<string, () => void>;
    let opened: { name: string; type: string } | null;
    /** The page that led to this document. */
    let referrer = "";
    const fresh = () => { forgetKeptLists(); board.reads = 0; board.read = []; warmed.length = 0; earlyReadsFor(SAM); };
    const run = async (menu: string[] = ["/jobs", "/dashboard"]) => {
      fresh();
      readAhead(menu, "idle");
      await after(5_000);
      return board.reads;
    };
    beforeEach(() => {
      nav = { onLine: true, userActivation: { hasBeenActive: true } };
      hidden = false;
      listeners = {};
      opened = { name: "https://app.example/login?next=1", type: "navigate" };
      const add = (name: string, listener: () => void) => { listeners[name] = listener; };
      vi.stubGlobal("navigator", nav);
      vi.stubGlobal("window", { location: { pathname: "/dashboard" }, addEventListener: add });
      referrer = "https://app.example/jobs";
      vi.stubGlobal("document", { addEventListener: add, get referrer() { return referrer; }, get visibilityState() { return hidden ? "hidden" : "visible"; } });
      vi.stubGlobal("performance", { now: () => 1_000_000, getEntriesByType: (type: string) => (type === "navigation" && opened ? [opened] : []) });
      setSupportSession(false);
    });

    it("reads a page of this person's menu, and no other", async () => {
      expect(await run()).toBe(1);
      expect(warmed).toEqual(["/jobs"]);
      expect(await run(["/schedule"])).toBe(0);
    });

    const MENU = ["/dashboard", "/notes", "/orders", "/quotes", "/invoices", "/jobs"];
    const menuOpened = async (next: string[] = [], menu = MENU) => { readAhead(menu, { opened: { next, after: 300 } }); await after(5_000); return board.read; };

    it("the phone menu: jobs, invoices and quotes first, then the pages used last, then the others", async () => {
      fresh();
      expect(await menuOpened(["/notes", "/jobs", "/elsewhere"])).toEqual(["/jobs", "/invoices", "/quotes", "/notes", "/orders"]);
      fresh();
      expect(await menuOpened([], ["/jobs", "/notes"])).toEqual(["/jobs", "/notes"]);
    });

    it.each([
      ["refreshed", { name: "https://app.example/dashboard", type: "reload" }],
      ["opened again with the sign-in still there", { name: "https://app.example/dashboard", type: "navigate" }],
      ["refreshed on the choice of view", { name: "https://app.example/select-role", type: "reload" }],
      ["opened on the choice of view from the menu, by somebody who is in already", { name: "https://app.example/select-role", type: "navigate" }],
      ["opened in a browser that can't say", null],
    ])("an app %s reads nothing ahead on the Dashboard, and two of the likeliest at most once the phone menu opens", async (_how, how) => {
      opened = how;
      expect(await run(MENU)).toBe(0);
      expect(await menuOpened(["/notes"])).toEqual(["/jobs", "/invoices"]);
      expect(await menuOpened(["/notes"])).toEqual(["/jobs", "/invoices"]);
      fresh();
      vi.stubGlobal("window", { location: { pathname: "/jobs" }, addEventListener: () => {} });
      expect(await menuOpened()).toEqual(["/invoices"]);
    });

    it.each([
      ["the sign-in page, refreshed before signing in", { name: "https://app.example/login", type: "reload" }],
      ["the second step", { name: "https://app.example/mfa", type: "navigate" }],
      ["the choice of view, after the choice of company", { name: "https://app.example/select-role", type: "navigate" }],
    ])("a document opened on %s is a new sign-in: the round of the menu", async (_page, how) => {
      referrer = "https://app.example/choose-company";
      opened = how;
      expect(await run(MENU)).toBe(5);
    });

    it("not the page that is open", async () => {
      vi.stubGlobal("window", { location: { pathname: "/jobs" }, addEventListener: () => {} });
      expect(await run()).toBe(0);
    });

    it.each([
      ["save data", () => { nav.connection = { saveData: true, effectiveType: "4g" }; }],
      ["2g", () => { nav.connection = { effectiveType: "2g" }; }],
      ["slow 2g", () => { nav.connection = { effectiveType: "slow-2g" }; }],
      ["offline", () => { nav.onLine = false; }],
      ["a hidden tab", () => { hidden = true; }],
      ["a support session", () => setSupportSession(true)],
      ["another tab switching away from this company", () => {
        const announced = JSON.stringify({ at: Date.now(), leaving: "org-a" });
        vi.stubGlobal("window", { location: { pathname: "/dashboard" }, addEventListener: () => {}, localStorage: { getItem: (key: string) => (key === ORGANIZATION_SWITCH_KEY ? announced : null) } });
      }],
    ])("never with %s", async (_name, make) => {
      make();
      expect(await run()).toBe(0);
      setSupportSession(false);
    });

    it("the empty page itself is asked for only once the person has pressed something: that request keeps a sign-in going", async () => {
      nav.userActivation = { hasBeenActive: false };
      expect(await run()).toBe(1);
      expect(warmed).toEqual([]);
      delete nav.userActivation;
      expect(await run()).toBe(1);
      expect(warmed).toEqual([]);
    });
  });
});
