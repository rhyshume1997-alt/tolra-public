// @vitest-environment jsdom
/**
 * BOUNDARY (module 2, Machine Schedule): the real page on a small in-memory database, for what a person sees and can press when they come back to it,
 * after a change made on it, as another person or company, and when the schedule can't be read.
 * Must not be changed: each case is something the page promises; a case is not loosened to get a change through.
 */
import { Profiler, StrictMode, act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;
type Answer = { data: unknown; error: { message: string; code: string } | null };

const h = vi.hoisted(() => ({
  org: "org-a",
  user: "sam",
  machines: [] as Record<string, unknown>[],
  bookings: [] as Record<string, unknown>[],
  jobs: [] as Record<string, unknown>[],
  /** Open runs, as machines_in_use() answers. */
  inUse: [] as Record<string, unknown>[],
  calls: [] as string[],
  /** The three requests of each read of the schedule on its way: answered by the server when asked, and they arrive when let go. */
  holdReads: false,
  heldReads: [] as (() => void)[],
  /** Saves on their way: made on the server, and answered, when let go. */
  holdSaves: false,
  heldSaves: [] as (() => void)[],
  server: "up" as "up" | "error" | "no signal",
  toasts: [] as string[],
}));

vi.mock("@/lib/supabase", () => {
  const DOWN: Record<string, Answer> = {
    "no signal": { data: null, error: { message: "TypeError: Failed to fetch", code: "" } },
    error: { data: null, error: { message: "statement broke", code: "XX000" } },
  };
  type Query = { range: [number, number] | null; insert: Row | null; update: Row | null; id: unknown };
  const query = (answer: (q: Query) => Promise<Answer>) => {
    const q: Query = { range: null, insert: null, update: null, id: null };
    const chain: unknown = new Proxy({}, {
      get(_target, key) {
        if (key === "then") return (ok: (value: Answer) => unknown, bad: (reason: unknown) => unknown) => answer(q).then(ok, bad);
        if (key === "range") return (from: number, to: number) => { q.range = [from, to]; return chain; };
        if (key === "insert" || key === "update") return (row: Row) => { q[key] = row; return chain; };
        if (key === "eq") return (_column: string, value: unknown) => { q.id = value; return chain; };
        return () => chain;
      },
    });
    return chain;
  };
  const save = async (name: string, change: () => unknown): Promise<Answer> => {
    h.calls.push(name);
    if (h.holdSaves) await new Promise<void>((resolve) => h.heldSaves.push(resolve));
    return h.server === "up" ? { data: change(), error: null } : DOWN[h.server];
  };
  const from = (table: string) => query(async ({ range, insert, update, id }) => {
    if (insert) return save(`insert ${table}`, () => { const row = { id: `new-${h.machines.length}`, ...insert }; h.machines = [...h.machines, row]; return row; });
    if (update) return save(`update ${table}`, () => { h.machines = h.machines.map((row) => (row.id === id ? { ...row, ...update } : row)); return h.machines.find((row) => row.id === id); });
    if (!range?.[0]) h.calls.push(table); // further pages are the same read
    const rows = { machines: h.machines, machine_bookings: h.bookings, jobs: h.jobs }[table] ?? [];
    const answer: Answer = h.server === "up" ? { data: (range ? rows.slice(range[0], range[1] + 1) : rows).map((row) => ({ ...row })), error: null } : DOWN[h.server];
    if (h.holdReads && ["machines", "machine_bookings", "jobs"].includes(table)) await new Promise<void>((resolve) => h.heldReads.push(resolve));
    return answer;
  });
  const rpc = (name: string, args: Row = {}) => query(async () => {
    if (name === "save_machine_booking") {
      return save(name, () => {
        const row = { id: args.p_id ?? `new-${h.bookings.length}`, machine_id: args.p_machine, job_id: args.p_job, job_no: args.p_job_no, description: args.p_description, start_at: args.p_start, estimated_hours: args.p_hours, hours_done: args.p_hours_done, status: args.p_status, notes: args.p_notes };
        h.bookings = args.p_id ? h.bookings.map((old) => (old.id === args.p_id ? row : old)) : [...h.bookings, row];
        return row;
      });
    }
    if (name === "delete_machine_booking") return save(name, () => { h.bookings = h.bookings.filter((row) => row.id !== args.p_id); return null; });
    h.calls.push(name);
    if (h.server !== "up") return DOWN[h.server];
    return { data: name === "machines_in_use" ? h.inUse : [], error: null };
  });
  return {
    isSupabaseConfigured: true,
    supabase: { from, rpc, auth: { getSession: async () => ({ data: { session: null }, error: null }), getUser: async () => ({ data: { user: null }, error: null }) } },
  };
});
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push() {}, replace() {}, refresh() {} }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/schedule",
}));
vi.mock("@/lib/use-user", () => {
  // The same object until something about the person changes, as the real provider gives.
  const people = new Map<string, unknown>();
  const useUser = () => {
    const key = `${h.org}|${h.user}`;
    if (!people.has(key)) {
      people.set(key, {
        user: { id: h.user }, profile: { id: h.user, role: "admin", organization_id: h.org }, activeRole: "admin", hiddenSections: [], session: null,
        loading: false, hasRole: (role: string) => role === "admin", hasAnyRole: (roles: string[]) => roles.includes("admin"),
      });
    }
    return people.get(key);
  };
  return { useUser, useMaybeUser: useUser };
});
vi.mock("@/lib/audit", async (original) => ({ ...(await original<typeof import("@/lib/audit")>()), auditEvent: async () => undefined }));
vi.mock("@/lib/supabase-business", async (original) => ({ ...(await original<typeof import("@/lib/supabase-business")>()), getCurrentOrganizationId: async () => h.org }));
vi.mock("sonner", () => {
  const say = (message: string) => { h.toasts.push(message); };
  return { toast: Object.assign(say, { success: say, error: say, info: say, warning: say, dismiss() {} }) };
});

import Screen from "@/app/(dashboard)/schedule/page";
import { earlyReadsFor, loadPageRead, openedByTap, startEarlyRead } from "@/lib/early-read";
import { currentOfflineStatus, loadOfflineSnapshot, setOfflineScope } from "@/lib/offline/scope";
import { memoryBackend, setOfflineBackend } from "@/lib/offline/store";
import { SCHEDULE_CACHE_TTL_MS, clearScheduleCache, readScheduleCache } from "@/lib/schedule-cache";

/** A Tuesday, 10:00. */
const NOW = new Date(2026, 11, 22, 10, 0, 0);
const at = (day: number, hour: number) => new Date(2026, 11, day, hour).toISOString();
const machine = (id: string, name: string): Row => ({ id, name, type: "Mill", hours_per_day: 8, working_days: [1, 2, 3, 4, 5], active: true });
const booking = (n: number, extra: Row = {}): Row => ({ id: `b-${n}`, machine_id: "m-1", job_id: `id-${n}`, job_no: `J-${n}`, description: `Part ${n}`, start_at: at(22 + n, 8), estimated_hours: 4, hours_done: 0, status: "booked", notes: "", day_plan: null, ...extra });
const job = (n: number, extra: Row = {}): Row => ({ id: `id-${n}`, job_no: `J-${n}`, description: `Part ${n}`, customer: "Acme", date_required: "2099-02-01", finished_at: null, ...extra });

let root: Root | null = null;
let host: HTMLElement;
const settle = async (turns = 15) => { await act(async () => { for (let i = 0; i < turns; i += 1) await new Promise((resolve) => setTimeout(resolve, 0)); }); };
const open = async () => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root!.render(createElement(Screen)); });
  await settle();
};
const leave = async () => { await act(async () => { root?.unmount(); }); root = null; host.remove(); };
const letGo = async (held: (() => void)[]) => { for (const go of held.splice(0)) go(); await settle(25); };
/** Every read of the schedule on its way arrives, and so do the ones asked for because of it. */
const scheduleArrives = async () => { h.holdReads = false; await letGo(h.heldReads); };
const saveIsAnswered = async () => { h.holdSaves = false; await letGo(h.heldSaves); };
/** Coming back to the window: what the 60 second refresh does, at once. */
const refresh = async () => { await act(async () => { window.dispatchEvent(new Event("focus")); }); await settle(25); };

/** The "Jobs on machines" table as a person reads it: "J-1: Booked". */
const bookings = () => [...host.querySelectorAll<HTMLElement>("tr")].flatMap((row) => {
  const cell = (label: string) => row.querySelector<HTMLElement>(`[data-label="${label}"]`);
  return cell("Job") ? [`${cell("Job")!.firstChild!.textContent}: ${cell("Status")!.firstChild!.textContent}`] : [];
});
const machines = () => [...host.querySelectorAll<HTMLElement>('#machines [data-label="Name"]')].map((cell) => cell.textContent);
const greyBox = () => Boolean(host.querySelector('[data-slot="skeleton"].h-96'));
const note = () => [...host.querySelectorAll('[role="status"]')].map((line) => line.textContent).join() || null;
/** The red line over the schedule when it couldn't be read. */
const problem = () => host.querySelector(".border-red-200.bg-red-50")?.textContent ?? null;
const dialogs = () => document.querySelectorAll('[role="dialog"]').length;
const buttons = (words: RegExp, within: ParentNode = document) => [...within.querySelectorAll("button")].filter((button) => words.test(button.textContent?.trim() ?? ""));
const usable = (element: Element) => !element.closest("[inert]") && !element.matches(":disabled");
const usableControls = () => [...document.querySelectorAll("button, input, select, textarea, a[href], [tabindex], [draggable='true']")].filter(usable).map((control) => control.textContent?.trim());
const press = async (button: HTMLButtonElement | undefined) => {
  if (!button || !usable(button)) throw new Error(`Can't be pressed: ${button?.textContent ?? "no such button"}`);
  await act(async () => { button.click(); });
  await settle();
};
const fill = async (control: Element | null, value: string) => {
  const box = control as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(box), "value")!.set!.call(box, value);
    box.dispatchEvent(new Event(box.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
  });
};
const rowOf = (jobNo: string) => [...host.querySelectorAll("tr")].find((row) => row.querySelector('[data-label="Job"]')?.textContent?.startsWith(jobNo))!;
const openBooking = (jobNo: string) => press(buttons(/^Update$/, rowOf(jobNo))[0]);
const remembered = () => readScheduleCache(h.org, h.user);
const asked = (name: string) => h.calls.filter((call) => call === name).length;
const LIVE = ["machines_in_use", "machine_runs", "company_people", "paused_machines"];
/** What is on the page, without the ids React numbers as it goes. */
const screen = () => host.innerHTML.replace(/radix-[^"]+/g, "radix");

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
  Object.assign(h, {
    org: "org-a", user: "sam", machines: [machine("m-1", "Haas"), machine("m-2", "Mazak")], bookings: [booking(1), booking(2)], jobs: [job(1), job(2), job(3)], inUse: [],
    calls: [], holdReads: false, heldReads: [], holdSaves: false, heldSaves: [], server: "up", toasts: [],
  });
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  window.matchMedia = ((query: string) => ({ matches: /min-width/.test(query), media: query, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  Element.prototype.scrollIntoView = () => undefined;
  window.localStorage.clear();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  setOfflineBackend(memoryBackend(new Map()));
  setOfflineScope({ userId: "sam", orgId: "org-a" });
  clearScheduleCache();
});
afterEach(async () => {
  if (root) await leave();
  setOfflineScope(null);
  setOfflineBackend(null);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("coming back to the schedule", () => {
  it("shows the last schedule at once, but nothing can be opened, booked or changed until the fresh one is in", async () => {
    h.holdReads = true;
    await open();
    expect([greyBox(), note(), bookings()]).toEqual([true, null, []]); // a first visit, as before
    await scheduleArrives();
    expect([greyBox(), note(), bookings()]).toEqual([false, null, ["J-1: Booked", "J-2: Booked"]]);
    await leave();

    h.bookings = [booking(1, { status: "running" }), booking(3)]; // changed by someone else meanwhile
    h.holdReads = true;
    h.calls = [];
    await open();
    expect([greyBox(), note(), bookings()]).toEqual([false, "Updating the list…", ["J-1: Booked", "J-2: Booked"]]);
    expect(host.querySelector("[inert]")?.className).toContain("opacity-70");
    for (const words of [/^New booking$/, /^Update$/, /^Add machine$/, /^Edit$/, /^J-1/, /^4 weeks$/]) expect(buttons(words, host).length, String(words)).toBeGreaterThan(0);
    // As before while it loads: only what is shown on the screen can be chosen.
    expect(usableControls()).toEqual(["Show / hide"]);
    expect(dialogs()).toBe(0);

    await scheduleArrives();
    expect([greyBox(), note(), bookings()]).toEqual([false, null, ["J-1: Running", "J-3: Booked"]]);
    expect(host.querySelector("[inert]")).toBeNull();
    expect(buttons(/^New booking$/, host).every(usable)).toBe(true);
    await openBooking("J-3");
    expect(dialogs()).toBe(1);
  });

  it("does nothing because of the last schedule: no save, no message, and live machine use is asked for once, after the fresh one, as before", async () => {
    // Late, past its start, and running on a machine: everything the page works out from the time.
    h.bookings = [booking(1, { status: "running", start_at: at(21, 8) }), booking(2, { start_at: at(22, 8) })];
    h.jobs = [job(1, { date_required: "2026-12-01" }), job(2)];
    await open();
    expect(bookings()).toEqual(["J-1: Running", "J-2: Booked, not started"]);
    await leave();
    h.calls = [];
    h.holdReads = true;
    await open();
    expect(bookings()).toEqual(["J-1: Running", "J-2: Booked, not started"]);
    expect(h.calls.filter((call) => call !== "organization_settings").sort()).toEqual(["jobs", "machine_bookings", "machines"]);
    await scheduleArrives();
    expect(LIVE.map(asked)).toEqual([1, 1, 1, 1]);
    expect(asked("machine_bookings")).toBe(1);
    expect(h.toasts).toEqual([]);
  });

  it("shows what the last refresh brought, not what the page was opened with", async () => {
    await open();
    h.bookings = [booking(3)];
    await refresh();
    expect(bookings()).toEqual(["J-3: Booked"]);
    await leave();
    h.holdReads = true;
    await open();
    expect([note(), bookings()]).toEqual(["Updating the list…", ["J-3: Booked"]]);
  });

  it("stays unusable while a refresh runs beside the first read, and no grey box comes back", async () => {
    await open();
    await leave();
    h.holdReads = true;
    await open();
    const first = h.heldReads.splice(0);
    h.holdReads = false;
    h.bookings = [booking(3)];
    await refresh();
    expect([greyBox(), note(), bookings(), usableControls()]).toEqual([false, "Updating the list…", ["J-3: Booked"], ["Show / hide"]]);
    await letGo(first);
    expect([greyBox(), note()]).toEqual([false, null]);
    expect(host.querySelector("[inert]")).toBeNull();
  });

  it("a schedule read after the person has left is not remembered as the last one they saw", async () => {
    h.holdReads = true;
    await open();
    await leave();
    await scheduleArrives();
    expect(remembered()).toBeNull();
    expect((await loadOfflineSnapshot<{ bookings: unknown[] }>("schedule"))?.data.bookings).toHaveLength(2); // the offline copy is kept, as before
  });
});

describe("30 minutes", () => {
  it.each([[0, false], [1, true]])("30 minutes and %i ms after it was read: grey box %s", async (extra, grey) => {
    await open();
    await leave();
    vi.setSystemTime(NOW.getTime() + SCHEDULE_CACHE_TTL_MS + extra);
    h.holdReads = true;
    await open();
    expect([greyBox(), note(), bookings().length]).toEqual(grey ? [true, null, 0] : [false, "Updating the list…", 2]);
    await scheduleArrives();
    expect([greyBox(), note(), bookings().length]).toEqual([false, null, 2]);
  });
});

describe("whose schedule it is", () => {
  it.each([["company", { org: "org-b" }], ["person", { user: "jo" }]])("another %s in the same tab starts with the grey box and their own schedule", async (_who, other) => {
    await open();
    await leave();
    Object.assign(h, other, { bookings: [booking(3)], holdReads: true });
    await open();
    expect([greyBox(), note(), host.textContent?.includes("J-1")]).toEqual([true, null, false]);
    await scheduleArrives();
    expect(bookings()).toEqual(["J-3: Booked"]);
  });

  it.each([["company", { org: "org-b" }], ["person", { user: "jo" }]])("another %s while the page is open: the old schedule is off the screen at once, and a read made for it is not used", async (_who, other) => {
    await open();
    await leave();
    h.holdReads = true;
    await open();
    expect(bookings()).toHaveLength(2);
    Object.assign(h, other, { bookings: [booking(3)] });
    await act(async () => { root!.render(createElement(Screen)); });
    expect([greyBox(), note(), host.textContent?.includes("J-1")]).toEqual([true, null, false]);
    await scheduleArrives();
    expect(bookings()).toEqual(["J-3: Booked"]);
    expect(remembered()?.bookings.map((b) => b.jobNo)).toEqual(["J-3"]);
  });
});

describe("a change made on the page", () => {
  const changes: [string, () => Promise<void>, () => unknown][] = [
    ["a job booked", async () => {
      await press(buttons(/^New booking$/)[0]);
      await fill(document.querySelector('[role="dialog"] select'), "id-3");
      await fill(document.querySelector('[role="dialog"] input[type="number"]'), "2");
      await press(buttons(/^Book job$/)[0]);
    }, () => expect(bookings()).toEqual(["J-3: Booked, not started", "J-1: Booked", "J-2: Booked"])], // it starts now, the next free moment
    ["a booking marked complete", async () => {
      await openBooking("J-1");
      await press(buttons(/^Mark complete$/)[0]);
    }, () => expect(bookings()).toEqual(["J-2: Booked"])],
    ["a booking removed", async () => {
      await openBooking("J-1");
      await press(buttons(/^Remove booking$/)[0]);
      await press(buttons(/^Yes, remove booking$/)[0]);
    }, () => expect(bookings()).toEqual(["J-2: Booked"])],
    ["a machine renamed", async () => {
      await press(buttons(/^Edit$/, host)[0]);
      await fill(document.querySelector('[role="dialog"] input[name="name"]'), "Haas VF-2");
      await press(buttons(/^Save machine$/)[0]);
    }, () => expect(machines()).toEqual(["Haas VF-2", "Mazak"])],
    ["a machine added", async () => {
      await press(buttons(/^Add machine$/, host)[0]);
      await fill(document.querySelector('[role="dialog"] input[name="name"]'), "Okuma");
      await press(buttons(/^Save machine$/)[0]);
    }, () => expect(machines()).toEqual(["Haas", "Mazak", "Okuma"])],
  ];

  it.each(changes)("%s: the last schedule goes at once, and coming back never shows it as it was", async (_what, change, changed) => {
    await open();
    expect(remembered()).not.toBeNull();
    h.holdSaves = true;
    await change();
    expect(h.heldSaves).toHaveLength(1);
    expect(remembered()).toBeNull(); // before the save is even answered
    h.holdReads = true; // a removal reads the schedule again straight away
    await saveIsAnswered();
    expect(remembered()).toBeNull();
    await leave();
    h.heldReads = [];
    await open();
    expect([greyBox(), note(), bookings()]).toEqual([true, null, []]);
    await scheduleArrives();
    changed();
  });

  it("machines added from the example list: the last (empty) schedule goes too", async () => {
    Object.assign(h, { machines: [], bookings: [], jobs: [] });
    await open();
    expect(remembered()).not.toBeNull();
    await press(buttons(/^choose from an example list$/)[0]);
    await act(async () => { document.querySelector<HTMLInputElement>('[role="dialog"] input[type="checkbox"]')!.click(); });
    await press(buttons(/^Add 1 selected$/)[0]);
    expect(machines()).toHaveLength(1);
    expect(remembered()).toBeNull();
  });

  it("a save that failed drops it as well, and the page says what it said before", async () => {
    await open();
    h.server = "error";
    await openBooking("J-1");
    await press(buttons(/^Mark complete$/)[0]);
    expect(h.toasts).toEqual(["Could not update booking"]);
    expect(bookings()).toEqual(["J-1: Booked", "J-2: Booked"]);
    expect(remembered()).toBeNull();
  });

  it("is not undone by a refresh that was already on its way: the schedule is read again", async () => {
    await open();
    h.holdReads = true;
    await refresh();
    expect(h.heldReads).toHaveLength(3);
    await openBooking("J-1");
    await press(buttons(/^Mark running$/)[0]);
    expect(bookings()).toEqual(["J-1: Running", "J-2: Booked"]);
    const before = asked("machine_bookings");
    await scheduleArrives();
    expect(bookings()).toEqual(["J-1: Running", "J-2: Booked"]);
    expect(asked("machine_bookings")).toBe(before + 1);
    expect(remembered()?.bookings.map((b) => b.status)).toEqual(["running", "booked"]);
  });

  it("answered after the person left and came back: the read that began before it is not used", async () => {
    await open();
    await openBooking("J-1");
    h.holdSaves = true;
    await press(buttons(/^Mark running$/)[0]);
    await leave();
    h.holdReads = true;
    await open(); // this read is answered by the server before the change is made
    expect(bookings()).toEqual([]);
    await saveIsAnswered();
    await scheduleArrives();
    expect(bookings()).toEqual(["J-1: Running", "J-2: Booked"]);
  });
});

describe("the schedule can't be read, or the network is down", () => {
  const visit = async (server: typeof h.server, offlineCopy: boolean, returning: boolean) => {
    setOfflineScope(offlineCopy ? { userId: "sam", orgId: "org-a" } : null);
    h.server = "up";
    await open();
    await leave();
    if (!returning) clearScheduleCache();
    h.server = server;
    h.calls = [];
    h.toasts = [];
    h.holdReads = true;
    await open();
    expect([greyBox(), note()]).toEqual(returning ? [false, "Updating the list…"] : [true, null]);
    await scheduleArrives();
    const { offline, syncedAt } = currentOfflineStatus();
    const seen = { screen: screen(), problem: problem(), shown: bookings(), usable: usableControls(), calls: [...h.calls].sort(), toasts: h.toasts, offline, syncedAt };
    await leave();
    return seen;
  };

  it.each([
    ["the server answers", "up", true, { offline: false, problem: null, shown: 2 }],
    ["the server gives an error", "error", true, { offline: false, problem: "Couldn't load the machine schedule. Retry", shown: 0 }],
    ["there is no signal, with this device's offline copy", "no signal", true, { offline: true, problem: null, shown: 2 }],
    ["there is no signal and no offline copy (a support session)", "no signal", false, { offline: false, problem: "Can't reach the server. Check your connection and try again. Retry", shown: 0 }],
  ] as const)("%s: coming back ends exactly as a first visit does", async (_what, server, offlineCopy, end) => {
    const first = await visit(server, offlineCopy, false);
    const back = await visit(server, offlineCopy, true);
    expect(back).toEqual(first);
    expect({ offline: first.offline, problem: first.problem, shown: first.shown.length }).toEqual(end);
    expect(first.usable).toContain("Add machine");
    for (const read of LIVE) expect(first.calls.filter((call) => call === read), read).toHaveLength(1);
  });

  it("an error takes the last schedule off the screen and forgets it; Retry works", async () => {
    await open();
    await leave();
    h.server = "error";
    await open();
    expect([greyBox(), note(), bookings(), machines()]).toEqual([false, null, [], []]);
    expect(problem()).toBe("Couldn't load the machine schedule. Retry");
    expect(remembered()).toBeNull();
    h.server = "up";
    await press(buttons(/^Retry$/, host)[0]);
    expect(problem()).toBeNull();
    expect(bookings()).toEqual(["J-1: Booked", "J-2: Booked"]);
  });

  it("the offline copy is never filled from the last schedule, nor the last schedule from it", async () => {
    await open();
    await leave();
    const copy = await loadOfflineSnapshot("schedule");
    const last = remembered();
    vi.setSystemTime(NOW.getTime() + 20 * 60_000);
    h.server = "no signal";
    await open();
    expect(bookings()).toEqual(["J-1: Booked", "J-2: Booked"]);
    expect(await loadOfflineSnapshot("schedule")).toEqual(copy);
    expect(remembered()).toBe(last);
    // Still counted from when the server gave it, not from the visit without signal.
    vi.setSystemTime(NOW.getTime() + SCHEDULE_CACHE_TTL_MS + 1);
    expect(remembered()).toBeNull();
  });

  it("a refresh that fails leaves the schedule on the screen, usable, as before", async () => {
    await open();
    h.server = "error";
    await refresh();
    expect(bookings()).toEqual(["J-1: Booked", "J-2: Booked"]);
    expect(host.querySelector('[data-testid="schedule-live-error"]')?.textContent).toContain("The bookings couldn't be refreshed.");
    expect(buttons(/^New booking$/, host).every(usable)).toBe(true);
    expect(remembered()).not.toBeNull();
  });
});

describe("signing out", () => {
  it("forgets the schedule, and a read already on its way does not bring it back", async () => {
    await open();
    h.holdReads = true;
    await refresh();
    clearScheduleCache(); // the page frame, at sign-out
    await leave();
    await scheduleArrives();
    expect(remembered()).toBeNull();
  });
});

describe("what is drawn first", () => {
  type Seen = { cards: number; chart: boolean; rows: number; machines: boolean; space: boolean };
  let seen: Seen[] = [];
  /** Opens the page and writes down what each step put on the screen. */
  const openInSteps = async () => {
    seen = [];
    host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
    const look = () => { if (!greyBox()) seen.push({ cards: host.querySelectorAll('[data-testid="machine-status"]').length, chart: Boolean(host.querySelector('[data-testid="day-header"]')), rows: bookings().length, machines: Boolean(host.querySelector("#machines")), space: Boolean(host.querySelector('[data-testid="schedule-space"]')) }); };
    await act(async () => { root!.render(createElement(Profiler, { id: "schedule", onRender: look }, createElement(Screen))); });
    await settle();
  };
  const screenIs = (phone: boolean) => {
    window.matchMedia = ((query: string) => ({ matches: /min-width/.test(query) !== phone, media: query, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  };
  /** The person presses the menu's link to the schedule: the read starts there, and the page takes it. */
  const tap = async () => {
    earlyReadsFor({ owner: "org-a:sam", orgId: "org-a", userId: "sam", role: "admin" });
    await loadPageRead("/schedule");
    startEarlyRead("/schedule");
    expect(openedByTap("/schedule")).toBe(true);
  };
  const ALL: Seen = { cards: 2, chart: true, rows: 2, machines: true, space: false };
  const CARDS_ONLY: Seen = { cards: 2, chart: false, rows: 0, machines: false, space: true };
  afterEach(() => earlyReadsFor(null));

  it("on a phone a tap draws the cards first and the rest straight after, without waiting for the fresh schedule and never usable before it", async () => {
    await open();
    await leave();
    screenIs(true);
    h.holdReads = true;
    await tap();
    await openInSteps();
    expect([seen[0], seen.at(-1)]).toEqual([CARDS_ONLY, ALL]);
    expect(note()).toBe("Updating the list…");
    expect(usableControls()).toEqual(["Show / hide"]);
    expect(LIVE.map(asked)).toEqual([1, 1, 1, 1]); // the visit before; none for the kept schedule
    seen = [];
    await scheduleArrives();
    expect(note()).toBeNull();
    expect(seen.every((step) => step.chart && step.machines)).toBe(true); // once drawn it stays
  });

  it.each([["with last visit's schedule kept", true], ["with nothing kept", false]])("after a tap on a phone, %s: the schedule and live use are each asked for once, and end as on any visit", async (_what, kept) => {
    await open();
    const end = screen();
    await leave();
    if (!kept) clearScheduleCache();
    screenIs(true);
    h.calls = [];
    await tap();
    await openInSteps();
    expect([seen[0], seen.at(-1)]).toEqual([CARDS_ONLY, ALL]);
    expect(LIVE.map(asked)).toEqual([1, 1, 1, 1]);
    expect(["machines", "machine_bookings", "jobs"].map(asked)).toEqual([1, 1, 1]);
    expect(screen()).toBe(end);
  });

  it("only the opening is drawn in steps: after a removal, and after a Retry, everything comes back together", async () => {
    screenIs(true);
    await tap();
    await openInSteps();
    expect(seen[0]).toEqual(CARDS_ONLY);
    await openBooking("J-1");
    await press(buttons(/^Remove booking$/)[0]);
    seen = [];
    await press(buttons(/^Yes, remove booking$/)[0]);
    expect(bookings()).toEqual(["J-2: Booked"]);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.filter((step) => step.space)).toEqual([]);

    await leave();
    h.server = "error";
    await tap();
    await openInSteps();
    expect(problem()).toMatch(/Retry$/);
    h.server = "up";
    seen = [];
    await press(buttons(/^Retry$/, host)[0]);
    expect(seen.at(-1)).toEqual({ ...ALL, rows: 1 });
    expect(seen.filter((step) => step.space)).toEqual([]);
  });

  it("in React's strict mode a tap on a phone ends with everything drawn", async () => {
    screenIs(true);
    await tap();
    host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
    await act(async () => { root!.render(createElement(StrictMode, null, createElement(Screen))); });
    await settle();
    expect(bookings()).toEqual(["J-1: Booked", "J-2: Booked"]);
    expect(machines()).toEqual(["Haas", "Mazak"]);
    expect(host.querySelector('[data-testid="schedule-space"]')).toBeNull();
  });

  it("Back, a refresh and a link to the machines draw everything at once, on a phone too", async () => {
    await open();
    await leave();
    screenIs(true);
    await openInSteps();
    expect(seen[0]).toEqual(ALL);
  });

  it("a computer draws everything at once after a tap", async () => {
    await open();
    await leave();
    await tap();
    await openInSteps();
    expect(seen[0]).toEqual(ALL);
  });
});
