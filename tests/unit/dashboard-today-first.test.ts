// @vitest-environment jsdom
/**
 * BOUNDARY (module 7, Dashboard): the real Dashboard page over a stand-in database that can hold back any answer.
 * Inputs: made-up rows; which reads are held or failing. Outputs: pass/fail that Today is on screen without waiting for the sections below, that
 * those load without scrolling, that a return visit shows the kept figures marked as updating, and how many requests a visit costs.
 * Must not change: the sections below never hold up Today, and a held or failed read is never shown as 0.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import DashboardPage from "@/app/(dashboard)/dashboard/page";
import { clearDashboardCache } from "@/lib/dashboard-cache";

const h = vi.hoisted(() => ({ role: "admin", org: "org-a", hidden: [] as string[], asked: [] as string[], args: {} as Record<string, any>, failing: [] as string[], held: new Map<string, Array<() => void>>(), hold: (() => false) as (name: string) => boolean, tables: {} as Record<string, any[]>, rpc: {} as Record<string, any> }));

vi.mock("@/lib/supabase", () => {
  const answer = (name: string, value: unknown) => {
    h.asked.push(name);
    return new Promise((resolve) => { if (h.hold(name)) h.held.set(name, [...(h.held.get(name) ?? []), () => resolve(value)]); else resolve(value); });
  };
  const from = (table: string) => {
    const b: any = new Proxy({}, { get: (_t, prop) => (prop === "then" ? (done: any, failed: any) => answer(table, { data: h.tables[table] ?? [], count: (h.tables[table] ?? []).length, error: null }).then(done, failed) : prop === "maybeSingle" ? () => answer(table, { data: null, error: null }) : () => b) });
    return b;
  };
  return { supabase: { from, rpc: (fn: string, args?: unknown) => { h.args[fn] = args; return answer(`rpc:${fn}`, h.failing.includes(fn) ? { data: null, error: { code: "57014", message: "timeout" } } : { data: h.rpc[fn] ?? [], error: null }); } } };
});
vi.mock("@/lib/use-user", () => ({ useUser: () => ({ profile: { organization_id: h.org, full_name: "Sam Sample" }, user: { id: "user" }, activeRole: h.role, hasAnyRole: (roles: string[]) => roles.includes(h.role) }) }));
vi.mock("@/lib/use-destinations", () => ({ useCanOpen: () => () => false }));
vi.mock("@/lib/org-settings", async (original) => ({ ...(await original<object>()), useColumnVisibility: () => ({ isVisible: (key: string) => !h.hidden.includes(key), loaded: true }) }));
vi.mock("@/lib/company", async (original) => ({ ...(await original<object>()), useCompanyProfile: () => ({ profile: { vatRegistered: true, defaultVatRate: 20 }, loading: false }) }));
vi.mock("@/lib/db-features", async (original) => ({ ...(await original<object>()), databaseHas068: async () => true }));
vi.mock("@/components/column-toggle", () => ({ ColumnToggle: () => null }));
vi.mock("@/components/time/unrecognised-network-banner", () => ({ UnrecognisedNetworkBanner: () => null }));
vi.mock("@/components/ai-helper/dashboard-link", () => ({ AiHelperDashboardLink: () => null }));

/** What only the sections below Today need. */
const BELOW = ["credit_notes", "invoice_payments", "overview_owed_snapshots", "job_inspections", "machine_runs", "machine_bookings", "machines", "attendance_events", "rpc:dashboard_open_quotes", "rpc:time_week_status"];

describe("the owner's dashboard", () => {
  let host: HTMLElement; let root: ReturnType<typeof createRoot> | null = null;
  beforeAll(() => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    class Observer { observe() {} unobserve() {} disconnect() {} }
    (globalThis as any).ResizeObserver = Observer;
    (globalThis as any).IntersectionObserver = Observer;
  });
  beforeEach(() => {
    clearDashboardCache();
    Object.assign(h, { role: "admin", org: "org-a", hidden: [], asked: [], args: {}, failing: [], held: new Map(), hold: () => false, tables: {} });
    h.rpc = {
      dashboard_open_quotes: { open_count: 2, open_pence: 35000, accepted_count: 1 }, dashboard_quotes_sent: { count: 2 }, dashboard_quotes_won: { count: 0, undated: 0 },
      dashboard_quote_outcomes: { accepted: 1, sent: 2, expired: 0, rejected: 0, expired_sent: 0 }, dashboard_rfqs_to_quote: { outstanding: 3 },
      dashboard_money_owed: { to_confirm: 0, invoices: 2, owed_pence: 150000, not_due: 150000, late_1_30: 0, late_31_60: 0, late_60_plus: 0 },
    };
  });
  const close = () => { act(() => root?.unmount()); root = null; host?.remove(); };
  afterEach(close);
  const wait = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 40)); });
  const open = async () => {
    host = document.createElement("div"); document.body.append(host); root = createRoot(host);
    await act(async () => { root!.render(createElement(DashboardPage)); });
    await wait();
  };
  const text = (el: Element | null | undefined) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
  const byId = (id: string) => text(host.querySelector(`[data-testid="${id}"]`));
  const tile = (label: string) => text([...host.querySelectorAll("[data-kpi-label]")].find((el) => text(el) === label)?.nextElementSibling);
  const release = async (name: string) => { await act(async () => { for (const go of h.held.get(name) ?? []) go(); h.held.delete(name); await new Promise((resolve) => setTimeout(resolve, 20)); }); };

  it("Today and Money owed are on screen while every read of the sections below is still out", async () => {
    h.hold = (name) => BELOW.includes(name);
    await open();
    expect(byId("leak-count-rfqs-to-quote")).toBe("3");
    expect(byId("leak-count-jobs-late")).toBe("0");
    expect(byId("overview-today-figure")).toBe("Nothing needs you right now.");
    expect(tile("Money owed")).toBe("£1,500");
    // Below, a dash until its own read is in, never 0; nobody has scrolled, and it has been asked for.
    for (const label of ["Open quotes", "£ per machine hour"]) expect(tile(label), label).toBe("—");
    expect(byId("overview-people-figure")).toBe("— Loading…");
    for (const name of BELOW.filter((n) => n !== "attendance_events")) expect(h.asked, name).toContain(name);
    await release("rpc:dashboard_open_quotes");
    expect(tile("Open quotes")).toBe("2");
  });

  it("nothing below is asked for until Today has answered, when none of it is near the screen", async () => {
    h.hold = (name) => name === "rpc:dashboard_money_owed";
    await open();
    for (const name of BELOW) expect(h.asked, name).not.toContain(name);
    expect(tile("Money owed")).toBe("—");
    await release("rpc:dashboard_money_owed");
    await wait();
    for (const name of BELOW) expect(h.asked, name).toContain(name);
    expect(tile("Money owed")).toBe("£1,500");
    expect(byId("overview-people-figure")).toBe("0 on the floor now");
  });

  it("the list is not called all clear while the dashboard's own part of it is still out", async () => {
    h.hold = (name) => name === "rpc:dashboard_money_owed";
    await open();
    expect(byId("needs-attention")).toContain("Loading...");
    expect(byId("needs-attention")).not.toContain("Nothing needs checking");
  });

  it("a visit costs at most 40 requests, 13 of them for Today, and a hidden section costs none", async () => {
    await open();
    expect(h.asked.length).toBeLessThanOrEqual(40);
    const today = h.asked.findIndex((name) => BELOW.includes(name));
    expect(today).toBeLessThanOrEqual(13);
    close(); clearDashboardCache();
    h.asked = []; h.hidden = ["team-week", "machine-load", "cutting-time", "per-machine-hour", "jobs-vs-estimate"];
    await open();
    for (const name of ["rpc:time_week_status", "attendance_events", "machines", "machine_bookings", "machine_runs"]) expect(h.asked, name).not.toContain(name);
  });

  it("a return visit shows the kept figures at once and says they are being updated, only to the same company", async () => {
    await open();
    expect(byId("dashboard-updating")).toBe("");
    close();
    h.rpc.dashboard_money_owed = { ...h.rpc.dashboard_money_owed, owed_pence: 160000, not_due: 160000 };
    h.hold = () => true;
    await open();
    expect(tile("Money owed")).toBe("£1,500");
    expect(tile("Open quotes")).toBe("2");
    expect(byId("dashboard-updating")).toBe("Updating the dashboard…");
    h.hold = () => false;
    for (let round = 0; round < 6; round += 1) for (const name of [...h.held.keys()]) await release(name);
    await wait();
    expect(tile("Money owed")).toBe("£1,600");
    expect(byId("dashboard-updating")).toBe("");
    close();
    h.org = "org-b"; h.hold = () => true;
    await open();
    expect(tile("Money owed")).toBe("—");
    expect(byId("dashboard-updating")).toBe("");
  });

  describe("Retry on a panel that failed", () => {
    const moneyReads = () => h.asked.filter((name) => name === "rpc:dashboard_money_owed").length;
    const retry = async () => {
      const button = [...host.querySelectorAll("button")].find((el) => text(el) === "Retry")!;
      await act(async () => { button.click(); });
      await wait();
    };
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-06-30T20:00:00Z") });
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      h.failing = ["jobs_awaiting_despatch_or_invoice"];
    });
    afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

    it("the same day: that panel is read again, and the figures beside it are left alone", async () => {
      await open();
      h.failing = [];
      await retry();
      expect(byId("needs-attention")).toContain("Nothing needs checking right now.");
      expect(moneyReads()).toBe(1);
    });

    it("the next morning, still the same visit: every figure on screen is counted by the new day, and stays there until it is", async () => {
      await open();
      expect(h.args.dashboard_money_owed).toEqual({ p_today: "2026-06-30" });
      vi.setSystemTime(new Date("2026-07-01T07:00:00Z"));
      h.failing = [];
      h.hold = (name) => name === "rpc:dashboard_money_owed";
      h.rpc.dashboard_money_owed = { ...h.rpc.dashboard_money_owed, not_due: 0, late_1_30: 150000 };
      await retry();
      expect(h.args.dashboard_money_owed).toEqual({ p_today: "2026-07-01" });
      expect(h.args.dashboard_quotes_sent).toEqual({ p_since: "2026-07-01" });
      expect(tile("Money owed")).toBe("£1,500");
      await release("rpc:dashboard_money_owed");
      expect(byId("needs-attention")).toContain("Nothing needs checking right now.");
      expect(moneyReads()).toBe(2);
    });
  });

  it("changing from the owner's view to the office view asks for no money", async () => {
    await open();
    h.asked = []; h.role = "office";
    await act(async () => { root!.render(createElement(DashboardPage)); });
    await wait();
    expect(h.asked).toContain("rpc:dashboard_open_quotes");
    for (const name of ["rpc:dashboard_money_owed", "invoice_payments", "credit_notes", "overview_owed_snapshots", "machine_runs", "rpc:time_week_status"]) expect(h.asked, name).not.toContain(name);
  });

  it("the office and the workshop get their kept figures back too", async () => {
    for (const [role, words] of [["office", "Open quotes"], ["workshop", "Jobs running"]]) {
      h.role = role; h.hold = () => false;
      await open();
      const first = tile(words);
      expect(first, role).toMatch(/^\d+$/);
      expect(byId("needs-attention"), role).toContain("Nothing needs checking right now.");
      close();
      h.hold = () => true;
      await open();
      expect(tile(words), role).toBe(first);
      expect(byId("needs-attention"), role).toContain("Nothing needs checking right now.");
      expect(byId("dashboard-updating"), role).not.toBe("");
      close();
    }
  });
});
