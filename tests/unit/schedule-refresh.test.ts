// @vitest-environment jsdom
/**
 * BOUNDARY (module 2, Machine Schedule): what the page asks the server for and when (lib/schedule-refresh, lib/schedule-run-plan,
 * lib/schedule-rows, lib/machine-schedule fetchSchedule), and that a refresh with no news leaves what is drawn alone.
 * Must not be changed: each case is something the page promises; a case is not loosened to get a change through.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Answer = { data: unknown; error: { message: string; code?: string } | null };
type Asked = { name: string; columns: string; filters: string[]; signal?: AbortSignal; answer: (value: Answer) => void };
const h = vi.hoisted(() => ({
  asked: [] as Asked[],
  /** Answers by name; without one the request waits to be answered by the test. */
  ready: {} as Record<string, (columns: string, filters: string[]) => Answer>,
  profile: { id: "sam", organization_id: "org-a" },
  /** The read begun at the tap or the refresh, for the page that takes it. */
  begun: null as unknown,
}));

vi.mock("@/lib/supabase", () => {
  const request = (name: string) => {
    const mine: Asked = { name, columns: "", filters: [], answer: () => undefined };
    const chain: unknown = new Proxy({}, {
      get(_target, key) {
        if (key === "then") {
          return (ok: (value: Answer) => unknown, bad: (reason: unknown) => unknown) => {
            h.asked.push(mine);
            const ready = h.ready[name];
            return (ready ? Promise.resolve(ready(mine.columns, mine.filters)) : new Promise<Answer>((resolve) => { mine.answer = resolve; })).then(ok, bad);
          };
        }
        return (...args: unknown[]) => {
          if (key === "select") mine.columns = String(args[0]);
          else if (key === "abortSignal") mine.signal = args[0] as AbortSignal;
          else mine.filters.push(`${String(key)}:${args.map(String).join("|")}`);
          return chain;
        };
      },
    });
    return chain;
  };
  return { isSupabaseConfigured: true, supabase: { from: request, rpc: request } };
});
vi.mock("@/lib/confirmed-reads", async (original) => ({ ...(await original<object>()), takePageRead: () => { const mine = h.begun; h.begun = null; return mine; } }));
vi.mock("@/lib/use-user", () => ({ useUser: () => ({ profile: h.profile }) }));

import { MachineGantt } from "@/components/machine-gantt";
import { SCHEDULE_BOOKING_COLUMNS, SCHEDULE_JOB_COLUMNS, fetchSchedule } from "@/lib/machine-schedule";
import { clearScheduleCache, readScheduleCache, writeScheduleCache } from "@/lib/schedule-cache";
import { askSchedule, earlyRead } from "@/lib/schedule-early-read";
import { openingRange, useScheduleRefresh } from "@/lib/schedule-refresh";
import { useScheduleRows } from "@/lib/schedule-rows";
import { PLAN_REREAD_MS, useRunPlan } from "@/lib/schedule-run-plan";
import { keepRecord, keepRows } from "@/lib/schedule-same-rows";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
const NOW = new Date(2026, 11, 22, 10, 0, 0);
const machineRow = { id: "m-1", name: "Haas", type: "Mill", hours_per_day: 8, working_days: [1, 2, 3, 4, 5], active: true };
const bookingRow = { id: "b-1", machine_id: "m-1", job_id: "j-1", job_no: "J-1", description: "Part", start_at: "2026-12-23T08:00:00Z", estimated_hours: 4, hours_done: 0, status: "booked", notes: null, day_plan: [{ date: "2026-12-23", start: "08:00", end: "12:00" }] };
const jobRow = { id: "j-1", job_no: "J-1", description: "Part", customer: "Acme", date_required: "2027-01-10", setup_time_hr: 1, run_time_hr: 3, job_time_quoted_hr: null, quote_id: null, finished_at: null, status: "on_track" };
const liveRun = { run_id: "r-1", machine_id: "m-1", machine_name: "Haas", job_id: "j-1", job_no: "J-1", booking_id: null, operator_id: "ann", operator_name: "Ann", started_at: "2026-12-22T08:00:00Z", stale: false };
const ok = (data: unknown): Answer => ({ data, error: null });
const LIVE = ["company_people", "machine_runs", "machines_in_use", "paused_machines"];
const serverUp = () => {
  h.ready = {
    machines: () => ok([{ ...machineRow }]), machine_bookings: () => ok([structuredClone(bookingRow)]), jobs: () => ok([{ ...jobRow }]),
    machines_in_use: () => ok([{ ...liveRun }]), machine_runs: () => ok([]), company_people: () => ok([{ user_id: "ann", display_name: "Ann" }]), paused_machines: () => ok([]),
  };
};
const names = () => h.asked.map((a) => a.name).sort();

let root: Root;
let host: HTMLElement;
let page: ReturnType<typeof useScheduleRows> & ReturnType<typeof useScheduleRefresh>;
let draws = 0;
function Page({ chart = true }: { chart?: boolean }) {
  const rows = useScheduleRows();
  const live = useScheduleRefresh({ loadRows: rows.loadRows, readRows: rows.readRows, nothingKept: rows.loading });
  page = { ...rows, ...live };
  draws += 1;
  return rows.loading || !chart ? null : createElement(MachineGantt, { machines: rows.machines, bookings: [], now: live.now, liveLeftOf: () => null, onSelect: () => undefined, runs: live.runs, people: live.people, onRangeChange: rows.updating ? undefined : live.onRangeChange });
}
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(0); for (let i = 0; i < 40; i++) await Promise.resolve(); });
const open = async () => { act(() => root.render(createElement(Page))); await settle(); };
const event = async (kind: "focus" | "visibilitychange") => { await act(async () => { (kind === "focus" ? window : document).dispatchEvent(new Event(kind)); }); await settle(); };

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  h.asked = [];
  h.begun = null;
  serverUp();
  clearScheduleCache();
  draws = 0;
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.restoreAllMocks(); vi.useRealTimers(); });

describe("the first visit", () => {
  it("asks for live use beside the schedule, for the window the timeline opens with, and only once", async () => {
    delete h.ready.jobs;
    await open();
    expect(names()).toEqual([...LIVE, "jobs", "machine_bookings", "machines"].sort());
    const { start, end } = openingRange();
    const window = h.asked.find((a) => a.name === "machine_runs")!.filters.join();
    expect(window).toContain(end.toISOString());
    expect(window).toContain(start.toISOString());
    expect(page.inUse).toEqual([]);
    await act(async () => { h.asked.find((a) => a.name === "jobs")!.answer(ok([jobRow])); });
    await settle();
    expect(page.inUse).toHaveLength(1);
    expect(h.asked).toHaveLength(7);
  });

  it("an early failure is said on the page, not lost", async () => {
    h.ready.machines_in_use = () => ({ data: null, error: { message: "statement broke" } });
    await open();
    expect(page.liveError).toBeTruthy();
    expect(h.asked).toHaveLength(7);
  });

  it("live use that arrived long before the schedule is asked for again", async () => {
    delete h.ready.jobs;
    await open();
    vi.setSystemTime(NOW.getTime() + 20_000);
    await act(async () => { h.asked.find((a) => a.name === "jobs")!.answer(ok([jobRow])); });
    await settle();
    expect(names().filter((name) => name === "machines_in_use")).toHaveLength(2);
  });
});

describe("a schedule read begun before the page was drawn", () => {
  const jobReads = () => names().filter((name) => name === "jobs").length;

  it("is the page's first read; a Retry asks as ever", async () => {
    h.begun = askSchedule();
    await settle();
    await open();
    expect(page).toMatchObject({ loading: false, updating: false, error: null });
    expect(page.jobs).toHaveLength(1);
    expect(jobReads()).toBe(1);
    expect(readScheduleCache("org-a", "sam")?.bookings).toHaveLength(1);
    h.begun = askSchedule();
    await act(async () => { await page.loadRows(() => undefined); });
    expect(jobReads()).toBe(3);
  });

  it("a change made since it began: its rows are never shown or kept", async () => {
    h.ready.machine_bookings = () => ok([]);
    h.begun = askSchedule();
    await settle();
    clearScheduleCache();
    serverUp();
    await open();
    expect(page.bookings).toHaveLength(1);
    expect(jobReads()).toBe(2);
    expect(readScheduleCache("org-a", "sam")?.bookings).toHaveLength(1);
  });

  it("it failed: the page asks once itself and says what that brings", async () => {
    h.ready.jobs = () => ({ data: null, error: { message: "statement broke" } });
    h.begun = askSchedule();
    (h.begun as ReturnType<typeof askSchedule>).answer.catch(() => undefined);
    await settle();
    const before = jobReads();
    await open();
    expect(page.error).toBeTruthy();
    expect(jobReads()).toBe(before * 2);
  });
});

describe("a refresh", () => {
  it("one return reads once, whichever of the two events comes first", async () => {
    await open();
    h.asked = [];
    await event("visibilitychange");
    await event("focus");
    expect(h.asked).toHaveLength(7);
    await event("focus");
    expect(h.asked).toHaveLength(14);
    expect(page.returns).toBe(2);
  });

  it("with no news every list stays the very same, and only the clock is drawn", async () => {
    await open();
    const before = { ...page };
    draws = 0;
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    await settle();
    for (const key of ["machines", "bookings", "jobs", "inUse", "paused", "runs", "people"] as const) expect(page[key], key).toBe(before[key]);
    expect(page.now.getTime()).toBe(NOW.getTime() + 60_000);
    expect(draws).toBe(1);
  });

  it("news in one list changes that list alone", async () => {
    await open();
    const before = { ...page };
    h.ready.machine_bookings = () => ok([{ ...structuredClone(bookingRow), day_plan: [{ date: "2026-12-23", start: "09:00", end: "13:00" }] }]);
    await event("focus");
    expect(page.bookings).not.toBe(before.bookings);
    expect(page.bookings[0].dayPlan?.[0].start).toBe("09:00");
    expect(page.jobs).toBe(before.jobs);
  });

  it("a failed one leaves everything as it is and says so", async () => {
    await open();
    const before = { ...page };
    for (const name of Object.keys(h.ready)) h.ready[name] = () => ({ data: null, error: { message: "statement broke" } });
    await event("focus");
    expect([page.bookings, page.inUse]).toEqual([before.bookings, before.inUse]);
    expect(page.liveError).toContain("The bookings couldn't be refreshed.");
  });
});

describe("the check every minute", () => {
  const isMark = (columns: string) => columns === "updated_at";
  const minute = async () => { await act(async () => { await vi.advanceTimersByTimeAsync(60_000); }); await settle(); };
  const jobReads = () => h.asked.filter((a) => a.name === "jobs" && !isMark(a.columns)).length;
  let mark = { at: "2026-12-22T09:00:00Z", count: 1 };
  let job: Record<string, unknown>;
  beforeEach(() => {
    mark = { at: "2026-12-22T09:00:00Z", count: 1 };
    job = { ...jobRow };
    h.ready.jobs = (columns) => (isMark(columns) ? { ...ok([{ updated_at: mark.at }]), count: mark.count } as Answer : ok([{ ...job }]));
  });

  it("downloads the jobs again only once one has been changed, added or deleted; the bookings and live use every time", async () => {
    await open();
    await minute(); // the first check has nothing to compare with
    h.asked = [];
    await minute();
    expect(jobReads()).toBe(0);
    expect(names()).toEqual([...LIVE, "jobs", "machine_bookings", "machines"].sort());
    expect(page.jobs).toHaveLength(1);
    job = { ...jobRow, description: "Other part" };
    mark = { ...mark, at: "2026-12-22T10:03:00Z" };
    await minute();
    expect(jobReads()).toBe(1);
    expect(page.jobs[0].description).toBe("Other part");
    mark = { ...mark, count: 0 };
    await minute();
    expect(jobReads()).toBe(2);
    await minute();
    expect(jobReads()).toBe(2);
  });

  it("coming back to the page always reads them, and the next check goes on from those", async () => {
    await open();
    await minute();
    job = { ...jobRow, description: "Imported" }; // changed outside Tolra: the check can't see it
    h.asked = [];
    await event("focus");
    expect(jobReads()).toBe(1);
    expect(page.jobs[0].description).toBe("Imported");
    await minute();
    expect(jobReads()).toBe(1);
    expect(page.jobs[0].description).toBe("Imported");
  });

  it("reads them every ten minutes whatever the check says, and every time when the check can't tell", async () => {
    await open();
    await minute();
    h.asked = [];
    for (let n = 0; n < 9; n += 1) await minute();
    expect(jobReads()).toBe(0);
    await minute();
    expect(jobReads()).toBe(1);
    h.ready.jobs = (columns) => (isMark(columns) ? { data: null, error: { message: "column does not exist", code: "42703" } } : ok([{ ...job }]));
    await minute();
    await minute();
    expect(jobReads()).toBe(3);
    expect(page.liveError).toBeNull();
  });
});

describe("who is on what", () => {
  it("shows as soon as it is read, without waiting for a long schedule; a schedule that failed is still said", async () => {
    await open();
    delete h.ready.jobs;
    h.ready.machines_in_use = () => ok([]);
    h.asked = [];
    await event("focus");
    expect(page.inUse).toEqual([]);
    await act(async () => { h.asked.find((a) => a.name === "jobs")!.answer({ data: null, error: { message: "statement broke" } }); });
    await settle();
    expect(page.liveError).toContain("The bookings couldn't be refreshed.");
  });
});

describe("keepRows", () => {
  it("any difference gives the new rows: a value, a missing field, the order, the length", () => {
    const shown = [{ id: "a", days: [1, 2] }, { id: "b", days: [3] }];
    expect(keepRows(shown, structuredClone(shown))).toBe(shown);
    for (const read of [[{ id: "a", days: [1, 9] }, shown[1]], [{ id: "a" }, shown[1]], [shown[1], shown[0]], [shown[0]]] as (typeof shown)[]) expect(keepRows(shown, read)).toBe(read);
    const people = { ann: "Ann" } as Record<string, string | null>;
    expect(keepRecord(people, { ann: "Ann" })).toBe(people);
    expect(keepRecord(people, { ann: null })).toEqual({ ann: null });
    expect(keepRecord(people, { bob: "Ann" })).toEqual({ bob: "Ann" });
  });
});

describe("fetchSchedule", () => {
  it("asks only for the columns the schedule uses, page by page in the same order", async () => {
    const data = await fetchSchedule();
    const read = (name: string) => h.asked.find((a) => a.name === name)!;
    expect([read("jobs").columns, read("machine_bookings").columns]).toEqual([SCHEDULE_JOB_COLUMNS, SCHEDULE_BOOKING_COLUMNS]);
    expect(read("jobs").filters.join()).toContain("order:created_at|[object Object],order:id,range:0|999");
    expect(data.jobs[0]).toEqual({ id: "j-1", jobNo: "J-1", description: "Part", customer: "Acme", dateRequired: "2027-01-10", estimatedHours: 4, quoteId: undefined, finishedAt: "", cancelled: false });
    expect(data.bookings[0]).toMatchObject({ id: "b-1", startAt: bookingRow.start_at, estimatedHours: 4, status: "booked", dayPlan: bookingRow.day_plan });
  });

  it("a database without one of the columns is read whole; any other failure is a failure", async () => {
    const missing: Answer = { data: null, error: { message: "column does not exist", code: "42703" } };
    h.ready.jobs = (columns) => (columns === "*" ? ok([jobRow]) : missing);
    expect((await fetchSchedule()).jobs).toHaveLength(1);
    h.ready.jobs = () => ({ data: null, error: { message: "statement broke", code: "XX000" } });
    await expect(fetchSchedule()).rejects.toMatchObject({ code: "XX000" });
  });

  /** A company with `count` jobs, answered page by page as the database does. */
  const jobsOnServer = (count: number) => {
    const every = Array.from({ length: count }, (_, i) => ({ ...jobRow, id: `j-${i + 1}`, job_no: `J-${i + 1}` }));
    h.ready.jobs = (_columns, filters) => {
      const [from, to] = filters.find((one) => one.startsWith("range:"))!.slice(6).split("|").map(Number);
      return ok(every.slice(from, to + 1));
    };
  };
  const jobPages = () => h.asked.filter((a) => a.name === "jobs").map((a) => Number(a.filters.join().match(/range:(\d+)/)![1]));

  it("the pages the last look had are asked for together; the rows and their order are those of a read that knows nothing", async () => {
    for (const count of [3, 999, 1_000, 1_001, 2_400]) {
      jobsOnServer(count);
      const plain = await fetchSchedule();
      expect(plain.jobs.map((one) => one.id)).toEqual(Array.from({ length: count }, (_, i) => `j-${i + 1}`));
      for (const expectJobs of [0, 5, 1_001, 2_400, 9_000]) expect(await fetchSchedule({ expectJobs }), `${count} jobs, ${expectJobs} expected`).toEqual(plain);
    }
    delete h.ready.jobs; // nothing answers: what is asked for is asked for at once
    h.asked = [];
    void fetchSchedule({ expectJobs: 2_400 });
    await settle();
    expect(jobPages()).toEqual([0, 999, 1_998]);
  });

  it("the read of a tap goes by this person's last look in this company, and its signal is on every request", async () => {
    const visit = (userId: string) => ({ owner: `org-a:${userId}`, orgId: "org-a", userId, role: "admin", path: "/schedule", params: new URLSearchParams() });
    jobsOnServer(2_400);
    writeScheduleCache("org-a", "sam", await fetchSchedule());
    delete h.ready.jobs;
    const stop = new AbortController();
    for (const [userId, pages] of [["sam", [0, 999, 1_998]], ["ann", [0, 999]]] as const) {
      h.asked = [];
      void earlyRead.ask(visit(userId), stop.signal);
      await settle();
      expect(jobPages(), userId).toEqual(pages);
      expect(names()).toEqual([...pages.map(() => "jobs"), "machine_bookings", "machines"]);
      expect(h.asked.every((a) => a.signal === stop.signal)).toBe(true);
    }
  });
});

describe("the plan for runs without a booking", () => {
  let plan: ReturnType<typeof useRunPlan> = null;
  function Plan({ runs, returns }: { runs: { run_id: string; job_id: string }[]; returns: number }) { plan = useRunPlan(runs, returns); return null; }
  const draw = async (runs: { run_id: string; job_id: string }[], returns = 0) => { act(() => root.render(createElement(Plan, { runs, returns }))); await settle(); };
  const reads = () => h.asked.filter((a) => a.name === "job_machines").length;
  beforeEach(() => {
    h.ready.job_machines = () => ok([{ id: "p-1", job_id: "j-1", machine_id: "m-1", estimated_hours: 6 }]);
  });

  it("is not read again for the same runs, but is on a return, for new runs and every five minutes", async () => {
    await draw([{ run_id: "r-1", job_id: "j-1" }]);
    expect(plan?.get("j-1:m-1")).toEqual({ planHours: 6, hoursDone: 0 });
    await draw([{ run_id: "r-1", job_id: "j-1" }]);
    expect(reads()).toBe(1);
    await draw([{ run_id: "r-1", job_id: "j-1" }], 1);
    expect(reads()).toBe(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(PLAN_REREAD_MS); });
    expect(reads()).toBe(3);
    delete h.ready.job_machines;
    await draw([{ run_id: "r-2", job_id: "j-1" }], 1);
    expect(reads()).toBe(4);
    expect(plan).toBeNull(); // a new run never shows the old run's figures
  });

  it("a read that failed is tried again within a minute, then not again once answered", async () => {
    h.ready.job_machines = () => ({ data: null, error: { message: "Failed to fetch" } });
    await draw([{ run_id: "r-1", job_id: "j-1" }]);
    expect(plan).toBeNull();
    h.ready.job_machines = () => ok([{ id: "p-1", job_id: "j-1", machine_id: "m-1", estimated_hours: 6 }]);
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(plan?.get("j-1:m-1")).toEqual({ planHours: 6, hoursDone: 0 });
    const asked = reads();
    await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
    expect(reads()).toBe(asked);
  });

  it("no such runs: nothing is asked for", async () => {
    await draw([]);
    expect(reads()).toBe(0);
  });
});
