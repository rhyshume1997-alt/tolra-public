// @vitest-environment jsdom
/**
 * BOUNDARY (module 2, Weekly hours): "This week" on made-up answers: what a return visit shows, what can be pressed meanwhile, and which week,
 * person and company a kept week belongs to.
 * Must not be changed: each case is something the page promises; a case is not loosened to get a change through.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_TIME_SETTINGS } from "@/lib/time-sheet";
import { forgetKeptLists } from "@/lib/kept-lists";
import { WEEK_CACHE_TTL_MS, beginWeekRead, clearWeekCache, readWeekCache, weekCacheKey } from "@/lib/time-week-cache";

type Call = { args: unknown[]; ok: (value: unknown) => void; fail: (error: unknown) => void };
const h = vi.hoisted(() => ({
  week: "2026-11-23", org: "org-a", me: "sam", weeks: [] as Call[], rpcs: [] as string[], saved: null as null | ((value: unknown) => void),
}));

vi.mock("@/lib/supabase", () => ({ isSupabaseConfigured: true, supabase: { rpc: async (name: string) => { h.rpcs.push(name); return { data: null, error: null }; } } }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: () => undefined }), useSearchParams: () => ({ get: (key: string) => (key === "week" ? h.week : null) }) }));
vi.mock("@/lib/use-user", () => ({ useUser: () => ({ user: { id: h.me }, profile: { id: h.me, organization_id: h.org }, hasAnyRole: () => true }) }));
vi.mock("@/lib/org-settings", async (original) => ({ ...(await original<object>()), useColumnVisibility: () => ({ isVisible: () => true }) }));
vi.mock("@/components/column-toggle", () => ({ ColumnToggle: () => null }));
vi.mock("@/components/time/sync-rejections-notice", () => ({ SyncRejectionsNotice: () => null }));
vi.mock("@/components/time/network-unverified-notice", () => ({ NetworkUnverifiedNotice: () => null }));
vi.mock("@/lib/company-people", () => ({ loadCompanyPeople: async () => ({ ann: "Ann Example", bob: "Bob Example" }) }));
vi.mock("@/lib/time-features", async (original) => ({ ...(await original<object>()), databaseHasTime: async () => true }));
vi.mock("@/lib/time-week", async (original) => ({ ...(await original<object>()), loadWeek: (...args: unknown[]) => new Promise((ok, fail) => h.weeks.push({ args, ok, fail })) }));
vi.mock("@/lib/time-day-flags", async (original) => ({ ...(await original<object>()), saveDayFlags: () => new Promise((ok) => { h.saved = ok; }) }));

import { WeekReview } from "@/components/time/week-review";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
const person = (userId: string, paid: number) => ({
  userId, dayFlags: null,
  status: { user_id: userId, revision: "r1", state: "not_approved", approved_at: null, approved_by: null },
  week: { daysWorked: 1, attendance: paid, breakDeduction: 0, paid, labour: 0, flags: [], days: [] },
});
const answer = (...people: unknown[]) => ({ people, data: { settings: DEFAULT_TIME_SETTINGS, jobs: {} }, dayFlagsPresent: false });

let root: Root | null = null;
let host: HTMLElement;
const settle = () => act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); });
const open = async () => {
  root ??= createRoot(host);
  act(() => root!.render(createElement(WeekReview)));
  await settle();
};
const leave = () => { act(() => root?.unmount()); root = null; };
const land = async (i: number, value: unknown) => { await act(async () => { h.weeks[i].ok(value); }); await settle(); };
const rows = () => [...host.querySelectorAll("[data-testid^=week-row-]")].map((row) => row.getAttribute("data-testid"));
const locked = () => Boolean(host.querySelector("[data-testid=week-table]")?.closest("[inert]"));
const exportButton = () => [...host.querySelectorAll("button")].find((b) => b.textContent === "Export CSV") as HTMLButtonElement;

beforeEach(() => { h.week = "2026-11-23"; h.org = "org-a"; h.me = "sam"; h.weeks.length = 0; h.rpcs.length = 0; clearWeekCache(); vi.spyOn(console, "error").mockImplementation(() => undefined); host = document.body.appendChild(document.createElement("div")); });
afterEach(() => { leave(); host.remove(); vi.restoreAllMocks(); });

describe("coming back to a week", () => {
  it("shows it at once, locked and without exports until the fresh read is in", async () => {
    await open();
    expect(rows()).toEqual([]);
    await land(0, answer(person("ann", 480)));
    expect(locked()).toBe(false);
    leave();
    await open();
    expect(rows()).toEqual(["week-row-ann"]);
    expect(locked()).toBe(true);
    expect(exportButton().disabled).toBe(true);
    await land(1, answer(person("ann", 450), person("bob", 60)));
    expect(rows()).toEqual(["week-row-ann", "week-row-bob"]);
    expect(locked()).toBe(false);
    expect(exportButton().disabled).toBe(false);
  });

  it("a failed fresh read takes the kept week away: old hours never look current", async () => {
    await open();
    await land(0, answer(person("ann", 480)));
    leave();
    await open();
    await act(async () => { h.weeks[1].fail(new Error("statement broke")); });
    await settle();
    expect(rows()).toEqual([]);
    expect(host.textContent).not.toContain("Nobody has recorded time this week.");
    leave();
    await open();
    expect(rows()).toEqual([]);
  });

  it("another person or company starts empty", async () => {
    await open();
    await land(0, answer(person("ann", 480)));
    leave();
    h.org = "org-b";
    await open();
    expect(rows()).toEqual([]);
    leave();
    h.org = "org-a"; h.me = "kim";
    await open();
    expect(rows()).toEqual([]);
  });
});

describe("changing week", () => {
  it("never leaves the last week's people under the new week's heading, and a late answer for it is not shown", async () => {
    await open();
    h.week = "2026-11-16";
    await open();
    await land(1, answer(person("bob", 60)));
    await land(0, answer(person("ann", 480)));
    expect(rows()).toEqual(["week-row-bob"]);
    h.week = "2026-11-09";
    await open();
    expect(rows()).toEqual([]);
    expect(host.textContent).toContain("Loading…");
  });

  for (const inFirst of [true, false]) it(`ticks still being saved for the week that was left don't touch the new week (${inFirst ? "already shown" : "still being read"})`, async () => {
    await open();
    await land(0, answer({ ...person("ann", 480), dayFlags: { anySuggested: true, days: [{ date: "2026-11-28", source: "suggested", flags: {} }], totals: {} } }));
    act(() => host.querySelector<HTMLButtonElement>("[data-testid=save-suggested-ticks]")!.click());
    await settle();
    h.week = "2026-11-30";
    await open();
    if (inFirst) await land(1, answer(person("bob", 60)));
    await act(async () => { h.saved!(null); });
    await settle();
    if (!inFirst) await land(1, answer(person("bob", 60)));
    expect(rows()).toEqual(["week-row-bob"]);
    expect(locked()).toBe(false);
    expect(h.weeks).toHaveLength(2);
    // Back on the week the ticks were saved for: it is read afresh, not taken from before the save.
    h.week = "2026-11-23";
    await open();
    expect(h.weeks).toHaveLength(3);
    expect(rows()).toEqual([]);
  });

  it("ticks saved for the week still on screen are read again", async () => {
    await open();
    await land(0, answer({ ...person("ann", 480), dayFlags: { anySuggested: true, days: [{ date: "2026-11-28", source: "suggested", flags: {} }], totals: {} } }));
    act(() => host.querySelector<HTMLButtonElement>("[data-testid=save-suggested-ticks]")!.click());
    await settle();
    await act(async () => { h.saved!(null); });
    await settle();
    expect(h.weeks).toHaveLength(2);
  });
});

describe("lib/time-week-cache", () => {
  const week = { people: [], settings: DEFAULT_TIME_SETTINGS, jobs: {}, names: {} };
  const key = weekCacheKey("org-a", "sam", "2026-11-23", null);

  it("keeps nothing without a company and a person", () => {
    expect(weekCacheKey(null, "sam", "2026-11-23", null)).toBeNull();
    expect(weekCacheKey("org-a", null, "2026-11-23", null)).toBeNull();
    beginWeekRead(null).keep(week);
    expect(readWeekCache(null)).toBeNull();
  });

  it("everyone's week and one person's are separate", () => {
    beginWeekRead(key).keep(week);
    expect(readWeekCache(weekCacheKey("org-a", "sam", "2026-11-23", "ann"))).toBeNull();
    expect(readWeekCache(key)).toBe(week);
  });

  it("a read that started before a change is not kept, and 30 minutes is the limit", () => {
    const early = beginWeekRead(key);
    clearWeekCache();
    early.keep(week);
    expect(readWeekCache(key)).toBeNull();
    beginWeekRead(key).keep(week, 1_000);
    expect(readWeekCache(key, 1_000 + WEEK_CACHE_TTL_MS)).toBe(week);
    expect(readWeekCache(key, 1_001 + WEEK_CACHE_TTL_MS)).toBeNull();
  });

  it("signing out forgets every one", () => {
    beginWeekRead(key).keep(week);
    forgetKeptLists();
    expect(readWeekCache(key)).toBeNull();
  });
});
