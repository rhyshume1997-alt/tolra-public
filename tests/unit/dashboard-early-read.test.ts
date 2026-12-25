// @vitest-environment jsdom
/**
 * BOUNDARY (module 7, Dashboard): the dashboard's first screen when its reads were begun before the page was there (lib/dashboard/early-read.ts).
 * Inputs: the real page and the real early and confirmed reads over a stand-in database that can hold back or fail any answer. Outputs: pass/fail
 * that each view asks early only what its own page asks (no money outside the owner's view), that nothing is asked for twice, that what is in is on
 * the first frame, that a read made for another person, view or day, or before an invoice or payment was changed, is not used, and that the Whole floor
 * starts when its card is on the screen.
 * Must not change: figures are compared with the ones the page gets by itself. No network, no Supabase.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ role: "admin", org: "org-a", hidden: [] as string[], asked: [] as string[], signals: new Set<AbortSignal>(), failing: new Set<string>(), hold: (() => false) as (name: string) => boolean, held: [] as Array<{ name: string; go: () => void }>, tables: {} as Record<string, unknown[]>, rpc: {} as Record<string, unknown> }));
vi.mock("@/lib/supabase", () => {
  /** A query as supabase-js makes it: one object that every method hands back, asked once somebody waits for it. */
  const query = (name: string, answer: () => unknown) => {
    const made: any = {
      abortSignal: (signal: AbortSignal) => { h.signals.add(signal); return made; },
      then: (done: any, failed: any) => {
        h.asked.push(name);
        return new Promise((resolve) => { if (h.hold(name)) h.held.push({ name, go: () => resolve(answer()) }); else resolve(answer()); }).then(done, failed);
      },
    };
    for (const step of ["select", "eq", "neq", "in", "is", "or", "not", "gte", "lt", "lte", "ilike", "order", "range", "limit", "maybeSingle"]) made[step] = () => made;
    return made;
  };
  const failure = { data: null, count: null, error: { code: "57014", message: "timeout" } };
  return {
    isSupabaseConfigured: true,
    supabase: {
      from: (table: string) => query(table, () => (h.failing.has(table) ? failure : { data: h.tables[table] ?? [], count: (h.tables[table] ?? []).length, error: null })),
      rpc: (fn: string) => query(`rpc:${fn}`, () => (h.failing.has(fn) ? failure : { data: h.rpc[fn] ?? [], error: null })),
    },
  };
});
vi.mock("@/lib/use-user", () => ({ useUser: () => ({ profile: { id: "ann", organization_id: h.org, full_name: "Sam Sample" }, user: { id: "ann" }, activeRole: h.role, hasAnyRole: (roles: string[]) => roles.includes(h.role) }) }));
vi.mock("@/lib/use-destinations", () => ({ useCanOpen: () => () => false }));
vi.mock("@/lib/org-settings", async (original) => ({ ...(await original<object>()), useColumnVisibility: () => ({ isVisible: (key: string) => !h.hidden.includes(key), loaded: true }) }));
vi.mock("@/lib/company", async (original) => ({ ...(await original<object>()), useCompanyProfile: () => ({ profile: { vatRegistered: true, defaultVatRate: 20 }, loading: false }) }));
vi.mock("@/lib/db-features", async (original) => ({ ...(await original<object>()), databaseHas068: async () => true }));
vi.mock("@/components/column-toggle", () => ({ ColumnToggle: () => null }));
vi.mock("@/components/time/unrecognised-network-banner", () => ({ UnrecognisedNetworkBanner: () => null }));
vi.mock("@/components/ai-helper/dashboard-link", () => ({ AiHelperDashboardLink: () => null }));
vi.mock("@/lib/approval-count", () => ({ useApprovalCount: () => 0 }));

import DashboardPage from "@/app/(dashboard)/dashboard/page";
import { dropConfirmedReads, settleConfirmedReads, startConfirmedRead } from "@/lib/confirmed-reads";
import { createDashboardReads } from "@/lib/dashboard/dashboard-reads";
import { earlyRead } from "@/lib/dashboard/early-read";
import { stoppable } from "@/lib/dashboard/queries";
import { clearDashboardCache } from "@/lib/dashboard-cache";
import { earlyReadsFor, startEarlyRead } from "@/lib/early-read";
import { noteModule4Change } from "@/lib/invoices/invoice-cache";
import { deviceViewStorageKey, orgSettingsStorageKey } from "@/lib/org-settings";
import { supabase } from "@/lib/supabase";

const OWNER = "org-a:ann";
const person = (role = h.role) => ({ owner: OWNER, orgId: "org-a", userId: "ann", role });
const MONEY = ["invoices", "invoice_payments", "credit_notes", "overview_owed_snapshots", "rpc:dashboard_money_owed"];
const AMOUNTS = [...MONEY, "rpc:dashboard_open_quotes", "rpc:dashboard_quotes_sent", "rpc:dashboard_quotes_won", "rpc:dashboard_quote_outcomes", "quote_line_items"];

let host: HTMLElement; let root: ReturnType<typeof createRoot> | null = null;
beforeAll(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  class Observer { observe() {} unobserve() {} disconnect() {} }
  Object.assign(globalThis, { ResizeObserver: Observer, IntersectionObserver: Observer });
});
beforeEach(() => {
  clearDashboardCache(); dropConfirmedReads(); earlyReadsFor(null); window.localStorage.clear(); window.history.replaceState(null, "", "/customers");
  Object.assign(h, { role: "admin", org: "org-a", hidden: [], asked: [], signals: new Set(), failing: new Set(), hold: () => false, held: [], tables: { jobs: [{ id: "j1", job_no: "J-1", started_at: "2026-01-01", finished_at: null, inspected_at: null, date_required: "2020-01-01", status: null, stage: null }], job_problems: [{ id: "p1", job_id: "j1", reason: "material", note: null, reported_at: "2026-01-02T09:00:00Z", jobs: { job_no: "J-1", customer: "Acme Ltd", status: null, finished_at: null } }] } });
  h.rpc = {
    dashboard_open_quotes: { open_count: 2, open_pence: 35000, accepted_count: 1 }, dashboard_quotes_sent: { count: 2 }, dashboard_quotes_won: { count: 0, undated: 0 },
    dashboard_quote_outcomes: { accepted: 1, sent: 2, expired: 0, rejected: 0, expired_sent: 0 }, dashboard_rfqs_to_quote: { outstanding: 3 },
    dashboard_money_owed: { to_confirm: 0, invoices: 2, owed_pence: 150000, not_due: 100000, late_1_30: 50000, late_31_60: 0, late_60_plus: 0 },
  };
});
const close = () => { act(() => root?.unmount()); root = null; host?.remove(); };
afterEach(() => { close(); vi.useRealTimers(); vi.restoreAllMocks(); });
const wait = (ms = 40) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
const mount = () => { host = document.createElement("div"); document.body.append(host); root = createRoot(host); };
const open = async () => { mount(); await act(async () => { root!.render(createElement(DashboardPage)); }); await wait(); };
/** The very first frame, before anything the page starts by itself can have run. */
const firstFrame = (look: () => void) => {
  mount();
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = false;
  try { flushSync(() => root!.render(createElement(DashboardPage))); look(); } finally { (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true; }
};
const release = async (name?: string) => { await act(async () => { for (const one of h.held.splice(0)) if (!name || one.name === name) one.go(); else h.held.push(one); await new Promise((resolve) => setTimeout(resolve, 20)); }); };
const text = (el: Element | null | undefined) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
const byId = (id: string) => text(host.querySelector(`[data-testid="${id}"]`));
const tile = (label: string) => text([...host.querySelectorAll("[data-kpi-label]")].find((el) => text(el) === label)?.nextElementSibling);
const times = (name: string) => h.asked.filter((one) => one === name).length;
/** Begun while the person is being confirmed, as at a refresh or behind the choice of view. */
const begin = async (who = person(), letIn: { owner: string; role: string } | null = { owner: OWNER, role: h.role }) => {
  startConfirmedRead("/dashboard", who);
  await vi.waitFor(() => expect(h.asked.length).toBeGreaterThan(0));
  await wait(10);
  settleConfirmedReads(letIn);
};

describe("what each view asks before its page is there", () => {
  const askEarly = async (role: string) => { h.role = role; h.asked = []; await earlyRead.ask({ ...person(role), path: "/dashboard", params: new URLSearchParams() }, new AbortController().signal).answer; return [...h.asked]; };
  const askPage = async (role: string) => { h.role = role; h.asked = []; await open(); const asked = [...h.asked]; close(); clearDashboardCache(); return asked; };

  it.each(["admin", "office", "workshop", "viewer"])("%s: nothing the page would not ask, and nothing twice", async (role) => {
    const early = await askEarly(role);
    const page = await askPage(role);
    expect(early.length).toBeGreaterThan(0);
    for (const name of early) expect(page, name).toContain(name);
    for (const name of new Set(early)) expect(early.filter((one) => one === name).length, name).toBeLessThanOrEqual(page.filter((one) => one === name).length);
  });

  it("the owner's is the whole of Today", async () => {
    const early = await askEarly("admin");
    for (const name of ["rpc:dashboard_money_owed", "rpc:dashboard_rfqs_to_quote", "quotes", "invoices", "jobs"]) expect(early, name).toContain(name);
    expect(early.length).toBeLessThanOrEqual(13);
  });

  it("no view but the owner's asks for money, and the office for no amount at all before it is known what they may open", async () => {
    for (const role of ["office", "workshop", "viewer"]) for (const name of AMOUNTS) expect(await askEarly(role), `${role} ${name}`).not.toContain(name);
    for (const role of ["workshop", "viewer"]) for (const name of ["quotes", "purchase_orders", "rfqs"]) expect(await askEarly(role), `${role} ${name}`).not.toContain(name);
  });

  it("no view, or one the dashboard does not know, starts nothing", () => {
    const visit = (role: string | null) => ({ ...person(), role, path: "/dashboard", params: new URLSearchParams() });
    expect(earlyRead.question(visit(null))).toBeNull();
    expect(earlyRead.question(visit("other"))).toBeNull();
    expect(earlyRead.question(visit("admin"))).not.toBe(earlyRead.question(visit("office")));
  });

  it("a tile this device knows to be hidden is not read, for this person in this company only", async () => {
    const hide = (keys: string[], org = "org-a") => window.localStorage.setItem(orgSettingsStorageKey("ann", org)!, JSON.stringify({ hiddenNav: [], hiddenColumns: { dashboard: keys } }));
    const all = ["leaks", "needs-attention", "money-owed", "money-by-age", "quote-pipeline"];
    hide(all, "org-b");
    expect(await askEarly("admin")).toContain("rpc:dashboard_money_owed");
    hide(all);
    expect(await askEarly("admin")).toEqual([]);
    hide(["leaks", "quote-pipeline"]);
    expect(await askEarly("admin")).not.toContain("rpc:dashboard_rfqs_to_quote");
    window.localStorage.clear();
    window.localStorage.setItem(deviceViewStorageKey("ann", "org-a")!, JSON.stringify({ dashboard: ["delivery-notes", "needs-attention"] }));
    expect(await askEarly("workshop")).not.toContain("delivery_notes");
  });
});

describe("the page takes them over", () => {
  it("what is in already is on the first frame, with nothing asked for again; the sections below follow", async () => {
    await open();
    const [figure, rfqs] = [byId("overview-today-figure"), byId("leak-count-rfqs-to-quote")];
    expect(rfqs).toBe("3");
    expect(host.textContent).toContain("Job J-1 has a problem");
    close(); clearDashboardCache(); h.asked = [];
    await begin();
    const early = [...h.asked];
    firstFrame(() => {
      expect(byId("overview-today-figure")).toBe(figure);
      expect(byId("leak-count-rfqs-to-quote")).toBe("3");
      expect(host.textContent).toContain("Job J-1 has a problem");
      expect(byId("overview-today")).not.toContain("Loading");
      expect(byId("dashboard-updating")).toBe("");
      expect(host.querySelector('[data-testid="overview-money"]')).toBeNull();
    });
    await wait(60);
    for (const name of new Set(early)) if (!["jobs", "invoices", "record_archive_state", "delivery_notes"].includes(name)) expect(times(name), name).toBe(early.filter((one) => one === name).length);
    expect(times("rpc:dashboard_money_owed")).toBe(1);
    expect(tile("Money owed")).toBe("£1,500");
    expect(tile("Open quotes")).toBe("2");
    for (const id of ["money", "work", "machines", "people"]) expect(host.querySelector(`[data-testid="overview-${id}"]`), id).not.toBeNull();
  });

  it.each(["admin", "workshop"])("%s: what is nearly in is waited for, so the page is drawn once, with its figures", async (role) => {
    h.role = role;
    h.hold = () => true;
    await begin();
    await open();
    expect([host.textContent!.includes("Good "), host.textContent!.includes("—")]).toEqual([true, false]);
    h.hold = () => false;
    const drawn: string[] = [];
    const sections: string[] = [];
    const watch = new MutationObserver(() => {
      drawn.push(tile(role === "admin" ? "Money owed" : "Jobs running"));
      sections.push([...host.querySelectorAll("section[id]")].map((one) => one.id).join(" "));
    });
    watch.observe(host, { childList: true, subtree: true, characterData: true });
    // React's own timing, not act's, which draws everything in one go.
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = false;
    try {
      for (const one of h.held.splice(0)) one.go();
      await vi.waitFor(() => { if (role === "admin") expect(host.querySelector("#people")).not.toBeNull(); expect(drawn.some(Boolean)).toBe(true); });
      for (const one of h.held.splice(0)) one.go();
      await new Promise((resolve) => setTimeout(resolve, 60));
    } finally { (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true; }
    await wait(10);
    watch.disconnect();
    expect(drawn.length).toBeGreaterThan(0);
    expect(new Set(drawn.filter(Boolean))).toEqual(new Set([role === "admin" ? "£1,500" : "1"]));
    if (role === "admin") expect([...new Set(sections.filter(Boolean))]).toEqual(["today", "today money work machines people"]); // Today first, then the rest
  });

  it.each(["admin", "workshop"])("%s: a return visit shows the kept figures from the first frame, whatever is on its way", async (role) => {
    h.role = role;
    const figure = () => (role === "admin" ? byId("leak-count-rfqs-to-quote") : tile("Jobs running"));
    await open();
    const before = figure();
    expect(before).toMatch(/\d/);
    close();
    h.asked = [];
    h.hold = () => true;
    await begin();
    firstFrame(() => { expect(figure()).toBe(before); expect(byId("dashboard-updating")).not.toBe(""); });
  });

  it("what is on its way is waited for, a dash until then, and is kept for the next visit", async () => {
    h.hold = (name) => name === "rpc:dashboard_money_owed";
    await begin();
    await open();
    expect(host.querySelector('[data-testid="overview-today"]')).toBeNull();
    await wait(150);
    expect(host.querySelector('[data-testid="overview-today"]')).not.toBeNull();
    expect(tile("Money owed")).toBe("—");
    h.hold = () => false;
    await release();
    expect(tile("Money owed")).toBe("£1,500");
    expect(times("rpc:dashboard_money_owed")).toBe(1);
    close();
    h.hold = () => true;
    await open();
    expect(tile("Money owed")).toBe("£1,500");
    expect(byId("dashboard-updating")).not.toBe("");
  });

  it("the one a tap in the menu began is taken just the same", async () => {
    earlyReadsFor(person());
    startEarlyRead("/dashboard");
    await vi.waitFor(() => expect(h.asked).toContain("rpc:dashboard_money_owed"));
    await wait(10);
    firstFrame(() => { expect(byId("overview-today")).not.toContain("Loading"); });
    await wait();
    expect(times("rpc:dashboard_money_owed")).toBe(1);
  });

  it("a tile the early read left out is asked for by the page itself", async () => {
    window.localStorage.setItem(orgSettingsStorageKey("ann", "org-a")!, JSON.stringify({ hiddenColumns: { dashboard: ["leaks", "quote-pipeline"] } }));
    await begin();
    expect(h.asked).not.toContain("rpc:dashboard_rfqs_to_quote");
    await open();
    expect(byId("leak-count-rfqs-to-quote")).toBe("3");
    expect(times("rpc:dashboard_money_owed")).toBe(1);
  });

  it.each([
    ["nobody was let in", null], ["another person was", { owner: "org-a:bob", role: "admin" }], ["it was another company", { owner: "org-b:ann", role: "admin" }], ["it is another view", { owner: OWNER, role: "office" }],
  ])("not when %s: the page asks for everything itself", async (_why, letIn) => {
    await begin(person("admin"), letIn);
    expect([...h.signals].every((signal) => signal.aborted)).toBe(true);
    h.asked = [];
    await open();
    expect(times("rpc:dashboard_money_owed")).toBe(1);
    expect(tile("Money owed")).toBe("£1,500");
  });

  it("not when it was begun yesterday", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-06-30T22:59:58Z") }); // 23:59:58 in London
    await begin();
    vi.setSystemTime(new Date("2026-06-30T23:00:01Z"));
    h.asked = [];
    await open();
    expect(times("rpc:dashboard_money_owed")).toBe(1);
  });

  it.each(["a tap in the menu", "a refresh"])("begun by %s, not when a payment was saved after it began: the page reads again, with that payment", async (how) => {
    if (how === "a refresh") await begin();
    else {
      earlyReadsFor(person());
      startEarlyRead("/dashboard");
      await vi.waitFor(() => expect(h.asked).toContain("rpc:dashboard_money_owed"));
      await wait(10);
    }
    expect(times("rpc:dashboard_money_owed")).toBe(1);
    h.rpc.dashboard_money_owed = { ...(h.rpc.dashboard_money_owed as object), owed_pence: 90000 };
    noteModule4Change("org-a");
    await open();
    expect([...h.signals].map((signal) => signal.aborted)).toEqual([true]);
    expect(times("rpc:dashboard_money_owed")).toBe(2);
    expect(tile("Money owed")).toBe("£900");
  });

  it("for one visit only: the next one reads again", async () => {
    await begin();
    await open();
    close();
    h.rpc.dashboard_money_owed = { ...(h.rpc.dashboard_money_owed as object), owed_pence: 160000 };
    h.hold = () => true;
    await open();
    expect(tile("Money owed")).toBe("£1,500"); // the last visit's, marked as such
    expect(byId("dashboard-updating")).not.toBe("");
    h.hold = () => false;
    await release();
    expect(times("rpc:dashboard_money_owed")).toBe(2);
    expect(tile("Money owed")).toBe("£1,600");
  });

  it("another company while the page is open gets reads of its own", async () => {
    await begin();
    await open();
    expect(times("rpc:dashboard_money_owed")).toBe(1);
    h.org = "org-b";
    h.rpc.dashboard_money_owed = { ...(h.rpc.dashboard_money_owed as object), owed_pence: 700 };
    await act(async () => { root!.render(createElement(DashboardPage)); });
    await wait();
    expect(times("rpc:dashboard_money_owed")).toBe(2);
    expect(tile("Money owed")).toBe("£7");
  });

  it("a list that could not be read says so, and Retry asks again", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    h.failing.add("jobs_awaiting_despatch_or_invoice");
    await begin();
    await open();
    expect(byId("needs-attention")).toContain("Couldn't load this list.");
    h.failing.clear();
    await act(async () => { [...host.querySelectorAll("button")].find((el) => text(el) === "Retry")!.click(); });
    await wait();
    expect(byId("needs-attention")).not.toContain("Couldn't load this list.");
    expect(times("rpc:jobs_awaiting_despatch_or_invoice")).toBe(3); // begun early, by the page before it said so, and by Retry
  });

  const everything = ["dashboard_money_owed", "dashboard_rfqs_to_quote", "jobs", "delivery_notes", "machines", "machine_bookings", "invoices", "machine_runs"];
  it.each([["admin", "before"], ["admin", "after"], ["workshop", "before"], ["workshop", "after"], ["office", "before"]])("%s: reads begun early that failed %s the page was there are asked once more by the page, and no failure is shown or kept", async (role, when) => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    h.role = role;
    everything.forEach((name) => h.failing.add(name));
    if (when === "after") h.hold = () => true;
    await begin();
    const early = [...h.asked];
    const shown: string[] = [];
    const look = () => shown.push(host.textContent ?? "");
    if (when === "before") h.failing.clear(); // the server is back
    mount();
    const watch = new MutationObserver(look);
    watch.observe(host, { childList: true, subtree: true, characterData: true });
    await act(async () => { root!.render(createElement(DashboardPage)); });
    if (when === "after") {
      h.hold = () => false;
      await act(async () => { for (const one of h.held.splice(0)) one.go(); h.failing.clear(); }); // the server is back straight after these answers
    }
    await wait(60);
    watch.disconnect();
    look();
    expect(shown.filter((one) => /Couldn't load|Retry/.test(one))).toEqual([]);
    if (role === "admin") expect([tile("Money owed"), byId("leak-count-rfqs-to-quote"), tile("Open jobs"), times("rpc:dashboard_money_owed")]).toEqual(["£1,500", "3", "1", 2]);
    if (role === "workshop") expect(tile("Jobs running")).toBe("1");
    if (role !== "workshop") expect(host.textContent).toContain("Job J-1 has a problem");
    expect(times(early[0])).toBeGreaterThan(1);
    close();
    h.hold = () => true;
    await open();
    expect(host.textContent).not.toMatch(/Couldn't load|Retry/); // what was kept for the next visit
  });

  it("one count alone that failed early is asked once more too", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    h.failing.add("dashboard_rfqs_to_quote");
    await begin();
    h.failing.clear();
    await open();
    expect([byId("leak-count-rfqs-to-quote"), times("rpc:dashboard_rfqs_to_quote"), times("rpc:dashboard_money_owed")]).toEqual(["3", 2, 1]);
  });

  it("a failure that stays is said after the page has asked once itself, and is not asked again until Retry", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    h.failing.add("dashboard_money_owed");
    await begin();
    expect(times("rpc:dashboard_money_owed")).toBe(1);
    await open();
    await wait(60);
    expect([tile("Money owed"), times("rpc:dashboard_money_owed")]).toEqual(["—", 2]);
  });

  it("a shared read begun early that failed is asked once more by whoever joins it, and by all of them together", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const reads = createDashboardReads(supabase!);
    h.hold = () => true;
    const early = reads.activeJobs();
    reads.begunEarly();
    const joined = Promise.all([reads.activeJobs(), reads.activeJobs()]);
    await vi.waitFor(() => expect(h.held).toHaveLength(1));
    h.failing.add("jobs");
    h.held.splice(0)[0].go();
    h.failing.clear();
    await vi.waitFor(() => expect(h.held).toHaveLength(1));
    h.hold = () => false;
    await release();
    expect(await early).toBeNull();
    expect((await joined).map((rows) => rows?.length)).toEqual([1, 1]);
    expect(times("jobs")).toBe(2);
  });

  it("a part is worked out once, is in hand when it is there, and is gone when the reads are asked again; one that failed is tried again", async () => {
    const reads = createDashboardReads(supabase!);
    const work = vi.fn(async () => "figures");
    expect(reads.inHand("part")).toBeNull();
    await Promise.all([reads.part("part", work), reads.part("part", work)]);
    expect([work.mock.calls.length, reads.inHand("part"), reads.inHand("other")]).toEqual([1, "figures", null]);
    reads.forget();
    expect(reads.inHand("part")).toBeNull();
    await reads.part("part", work);
    expect(work).toHaveBeenCalledTimes(2);
    await expect(reads.part("bad", async () => { throw new Error("boom"); })).rejects.toThrow("boom");
    expect(await reads.part("bad", async () => "now")).toBe("now");
  });

  it.each(["workshop", "viewer"])("%s: the figures are on the first frame", async (role) => {
    h.role = role;
    await begin();
    firstFrame(() => { expect(tile("Jobs running")).toBe("1"); expect(host.textContent).not.toContain("Loading..."); });
    await wait();
    expect(times("delivery_notes")).toBe(2); // the count and the list, once each
  });

  describe("the workshop's Whole floor", () => {
    const usual = (globalThis as any).IntersectionObserver;
    /** A screen that shows whatever is watched, as soon as it is watched. */
    beforeEach(() => {
      h.role = "workshop";
      (globalThis as any).IntersectionObserver = class {
        constructor(private readonly seen: (entries: unknown[]) => void) {}
        observe(target: Element) { queueMicrotask(() => act(() => this.seen([{ target, isIntersecting: true }]))); }
        unobserve() {} disconnect() {}
      };
    });
    afterEach(() => { (globalThis as any).IntersectionObserver = usual; });
    const floor = () => [host.querySelector("#whole-floor") !== null, times("rpc:machines_in_use")];

    it("starts when its card is on the screen, though the page was first held back and the figures are still on their way", async () => {
      h.hold = (name) => !["rpc:machines_in_use", "machines"].includes(name);
      await begin();
      await open();
      expect(floor()).toEqual([false, 0]); // held back for a moment: there is no card yet
      await wait(200);
      expect(tile("Jobs running")).not.toMatch(/\d/);
      expect(floor()).toEqual([true, 1]);
    });

    it("starts too when its tile is switched on while the figures are still on their way", async () => {
      h.hold = (name) => !["rpc:machines_in_use", "machines"].includes(name);
      h.hidden = ["whole-floor"];
      await open();
      expect(floor()).toEqual([false, 0]);
      h.hidden = [];
      await act(async () => { root!.render(createElement(DashboardPage)); });
      await wait();
      expect(floor()).toEqual([true, 1]);
    });
  });

  it("opened any other way (Back), every section is there from the first frame, so the page is as long as it was left", () => {
    firstFrame(() => { for (const id of ["today", "money", "work", "machines", "people"]) expect(host.querySelector(`[data-testid="overview-${id}"]`), id).not.toBeNull(); });
  });
});

describe("a read that is stopped", () => {
  it("never answers, says nothing in the console, and can only read", async () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => undefined);
    h.failing.add("dashboard_money_owed");
    h.hold = () => true;
    const stop = new AbortController();
    const asked = earlyRead.ask({ ...person(), path: "/dashboard", params: new URLSearchParams() }, stop.signal);
    const answered = vi.fn();
    void asked.answer.then(answered, answered);
    await wait(10);
    expect([...h.signals]).toEqual([stop.signal]);
    stop.abort();
    h.hold = () => false;
    await release();
    expect(answered).not.toHaveBeenCalled();
    expect(said).not.toHaveBeenCalled();
    expect(Object.keys(stoppable(supabase!, stop.signal).from("jobs"))).toEqual(["select"]);
  });
});
