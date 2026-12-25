// @vitest-environment jsdom
/**
 * BOUNDARY (module 2, Weekly hours): the real day sheet on made-up answers: how often it reads, what it shows first, and what a slow, late or
 * failed read leaves on the screen.
 * Must not be changed: each case is something the page promises; a case is not loosened to get a change through.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_TIME_SETTINGS } from "@/lib/time-sheet";
import { TimeDataTruncatedError } from "@/lib/time-data";

type Call = { args: unknown[]; ok: (value: unknown) => void; fail: (error: unknown) => void };
const { h, asked } = vi.hoisted(() => { const h = {
  date: "", user: null as string | null,
  days: [] as Call[], jobs: [] as Call[], people: [] as Call[], hasTime: true as boolean | null,
  offline: { offline: false, syncedAt: null, pending: 0, pendingItems: [], pendingPhotos: [], conflicts: [], rejected: [] } as Record<string, unknown>,
  listeners: new Set<() => void>(),
  sync: null as null | ((value: unknown) => void),
  queued: 0,
};
const asked = (list: Call[]) => (...args: unknown[]) => new Promise((ok, fail) => list.push({ args, ok, fail }));
return { h, asked }; });

vi.mock("@/lib/supabase", () => ({ isSupabaseConfigured: true, supabase: { rpc: async () => ({ data: null, error: null }), from: () => ({}) } }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: () => undefined }),
  useSearchParams: () => ({ get: (key: string) => (key === "date" ? h.date || null : key === "user" ? h.user : null) }),
}));
vi.mock("@/lib/use-user", () => {
  const value = { user: { id: "sam" }, profile: { id: "sam", organization_id: "org-a", full_name: "Sam Example" }, hasAnyRole: (roles: string[]) => roles.includes("admin") || roles.includes("office") };
  return { useUser: () => value };
});
vi.mock("@/lib/org-settings", async (original) => ({ ...(await original<object>()), useColumnVisibility: () => ({ isVisible: () => true }) }));
vi.mock("@/components/column-toggle", () => ({ ColumnToggle: () => null }));
vi.mock("@/lib/company-people", () => ({ loadCompanyPeople: asked(h.people) }));
vi.mock("@/lib/time-data", async (original) => ({ ...(await original<object>()), loadTimeData: asked(h.days), loadStartableJobsResult: asked(h.jobs) }));
vi.mock("@/lib/time-features", async (original) => ({ ...(await original<object>()), databaseHasTime: async () => h.hasTime, timeOpsAllowed: async () => ({ ok: true }) }));
vi.mock("@/lib/time-day-flags", async (original) => ({ ...(await original<object>()), databaseHasDayFlags: async () => false }));
vi.mock("@/lib/offline/scope", async (original) => {
  const { useSyncExternalStore } = await import("react");
  return {
    ...(await original<object>()),
    useOfflineStatus: () => useSyncExternalStore((cb) => { h.listeners.add(cb); return () => h.listeners.delete(cb); }, () => h.offline, () => h.offline),
    currentOfflineStatus: () => h.offline,
    offlineScope: () => ({ userId: "sam", orgId: "org-a" }),
    queueOffline: async () => { h.queued += 1; return true; },
  };
});
vi.mock("@/lib/offline/sync", async (original) => ({ ...(await original<object>()), syncNow: () => new Promise((resolve) => { h.sync = resolve; }) }));

import { DaySheet } from "@/components/time/day-sheet";
import { CLOCK_CHECK_MS } from "@/components/time/clock-card";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
const NOW = new Date("2026-11-23T10:30:00Z");
const day = (events: unknown[] = []) => ({ events, labour: [], settings: DEFAULT_TIME_SETTINGS, bankHolidays: new Map(), jobs: {} });
const clockIn = { id: "e1", user_id: "sam", action: "in", at: "2026-11-23T08:00:00Z", source: "clock" };

let root: Root;
let host: HTMLElement;
const settle = () => act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); });
const draw = async () => { act(() => root.render(createElement(DaySheet))); await settle(); };
const waiting = async (pending: number) => { h.offline = { ...h.offline, pending }; act(() => h.listeners.forEach((l) => l())); await settle(); };
const clockText = () => host.querySelector("[data-testid=clock-state]")?.textContent ?? "";
const clockInButton = () => host.querySelector<HTMLButtonElement>("[data-testid=clock-in]");

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  h.date = ""; h.user = null; h.hasTime = true; h.queued = 0; h.sync = null;
  for (const list of [h.days, h.jobs, h.people]) list.length = 0;
  h.offline = { ...h.offline, offline: false, pending: 0 };
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers(); });

describe("the day sheet reads each thing once", () => {
  it("opening it reads the day, the jobs and the names once each, all at the same time", async () => {
    await draw();
    expect([h.days.length, h.jobs.length, h.people.length]).toEqual([1, 1, 1]);
  });

  it("another day reads only that day, and never shows the last day's records under the new date", async () => {
    await draw();
    await act(async () => { h.days[0].ok(day([clockIn])); h.jobs[0].ok({ jobs: [], truncated: false }); });
    expect(host.querySelector("[data-testid=day-totals]")).not.toBeNull();
    h.date = "2026-11-20";
    await draw();
    expect([h.days.length, h.jobs.length, h.people.length]).toEqual([2, 1, 1]);
    expect(host.querySelector("[data-testid=day-totals]")).toBeNull();
    expect(host.textContent).toContain("Loading…");
  });

  it("reads the day again once everything waiting on the device has been sent, and not before", async () => {
    h.offline = { ...h.offline, pending: 2 };
    await draw();
    await waiting(1);
    expect(h.days).toHaveLength(1);
    await waiting(0);
    expect(h.days).toHaveLength(2);
    await waiting(0);
    expect(h.days).toHaveLength(2);
  });

  it("after a clock action: one reload when the queue emptied, one when the pass ended with it still waiting", async () => {
    await draw();
    await act(async () => { h.days[0].ok(day()); });
    await act(async () => { clockInButton()!.click(); });
    await settle();
    expect(h.queued).toBe(1);
    await waiting(1);
    await waiting(0);
    await act(async () => { h.sync!({}); });
    await act(async () => { await vi.advanceTimersByTimeAsync(5); });
    expect(h.days).toHaveLength(2);

    await act(async () => { h.days[1].ok(day()); });
    await act(async () => { clockInButton()!.click(); });
    await settle();
    await waiting(1);
    await act(async () => { h.sync!({}); });
    await act(async () => { await vi.advanceTimersByTimeAsync(5); });
    expect(h.days).toHaveLength(3);
  });
});

describe("the clock card", () => {
  it("shows the person's own clock as soon as the day is in, without the names or the job list", async () => {
    await draw();
    expect(clockText()).toBe("Checking whether you are clocked in…");
    expect(clockInButton()!.disabled).toBe(true);
    await act(async () => { h.days[0].ok(day([clockIn])); });
    expect(clockText()).toContain("Clocked in since");
    expect(host.querySelector("[data-testid=clock-out]")).not.toBeNull();
  });

  it("a read that takes too long doesn't stop anyone clocking in", async () => {
    await draw();
    await act(async () => { await vi.advanceTimersByTimeAsync(CLOCK_CHECK_MS); });
    expect(clockInButton()!.disabled).toBe(false);
    expect(clockText()).not.toBe("Not clocked in");
  });

  it("with no signal the button works straight away", async () => {
    h.offline = { ...h.offline, offline: true };
    await draw();
    expect(clockInButton()!.disabled).toBe(false);
  });

  it("a failed read is never shown as not clocked in, nor as a day without hours", async () => {
    await draw();
    await act(async () => { h.days[0].fail(new Error("statement broke")); });
    expect(clockText()).toBe("Couldn't check whether you are clocked in");
    expect(clockInButton()!.disabled).toBe(false);
    expect(host.querySelector("[data-testid=day-totals]")).toBeNull();
    expect(host.textContent).not.toContain("No clock records on this day.");
  });
});

describe("late and failed reads", () => {
  it("an answer for the day that was left never lands on the new day", async () => {
    await draw();
    h.date = "2026-11-20";
    await draw();
    await act(async () => { h.days[1].ok(day()); });
    await act(async () => { h.days[0].ok(day([clockIn])); });
    expect(host.textContent).toContain("No clock records on this day.");
  });

  for (const inFirst of [true, false]) it(`a clock action still being sent for the day that was left doesn't touch the new day (${inFirst ? "already shown" : "still being read"})`, async () => {
    await draw();
    await act(async () => { h.days[0].ok(day()); });
    await act(async () => { clockInButton()!.click(); });
    await settle();
    await waiting(1);
    h.date = "2026-11-20";
    await draw();
    if (inFirst) await act(async () => { h.days[1].ok(day()); });
    await act(async () => { h.sync!({}); });
    await act(async () => { await vi.advanceTimersByTimeAsync(5); });
    if (inFirst) expect(host.querySelector("[data-testid=day-totals]")).not.toBeNull();
    else await act(async () => { h.days[1].ok(day()); });
    expect(host.querySelector("[data-testid=day-totals]")).not.toBeNull();
    expect(host.textContent).not.toContain("Loading…");
    // Back on the day the action was for: it is read afresh.
    const before = h.days.length;
    h.date = "";
    await draw();
    expect(h.days).toHaveLength(before + 1);
  });

  it("a clock action still being sent when another person is opened leaves that person's list of jobs alone", async () => {
    await draw();
    await act(async () => { h.days[0].ok(day()); h.jobs[0].ok({ jobs: [], truncated: false }); h.people[0].ok({ sam: "Sam Example", ann: "Ann Example" }); });
    await act(async () => { clockInButton()!.click(); });
    await settle();
    await waiting(1);
    h.user = "ann";
    await draw();
    expect(h.jobs.map((call) => call.args[1])).toEqual(["sam", "ann"]);
    await act(async () => { h.sync!({}); });
    await act(async () => { await vi.advanceTimersByTimeAsync(5); });
    expect(h.jobs.map((call) => call.args[1])).toEqual(["sam", "ann"]);
    expect(h.days.map((call) => (call.args[1] as { userId: string }).userId)).toEqual(["sam", "ann"]);
  });

  it("a cut-off read takes the hours off the page", async () => {
    await draw();
    await act(async () => { h.days[0].fail(new TimeDataTruncatedError()); });
    expect(host.textContent).toContain("Hours are unavailable for this selection.");
    expect(host.querySelector("[data-testid=day-totals]")).toBeNull();
  });

  it("a failed job list is said beside the picker and the day is still shown", async () => {
    await draw();
    await act(async () => { h.days[0].ok(day()); h.jobs[0].fail(new Error("statement broke")); });
    expect(host.querySelector("[data-testid=day-totals]")).not.toBeNull();
    expect(host.querySelector("[data-testid=startable-jobs-failed]")?.textContent).toContain("Retry");
  });

  it("a database without the hours tables says so", async () => {
    h.hasTime = false;
    await draw();
    await act(async () => { h.days[0].fail({ code: "42P01", message: "missing" }); });
    expect(host.querySelector("[data-testid=day-sheet]")).toBeNull();
  });
});
