// @vitest-environment jsdom
/**
 * BOUNDARY (module 2, Jobs): the real Job Board page on a small in-memory database, for what a person sees and can press when they come back
 * to the board, while a slow read is on its way, after a change, from a link to one job, and with no signal.
 * Must not be changed: each case is a defect found in the review of PR #876; a case is not loosened to get a change through.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;
type Answer = { data: unknown; error: { message: string; code: string } | null };

const h = vi.hoisted(() => ({
  org: "org-a",
  name: "Sam",
  jobs: [] as Record<string, unknown>[],
  calls: [] as string[],
  /** The jobs reads on their way: each was answered by the server when it was asked, and arrives when let go. */
  holdJobs: false,
  heldJobs: [] as (() => void)[],
  holdFinish: false,
  heldFinish: [] as (() => void)[],
  server: "up" as "up" | "error" | "no signal",
  synced: null as null | ((event: { sessionGone: boolean; quiet: boolean }) => void),
}));

vi.mock("@/lib/supabase", () => {
  const DOWN: Record<string, Answer> = {
    "no signal": { data: null, error: { message: "TypeError: Failed to fetch", code: "" } },
    error: { data: null, error: { message: "statement broke", code: "XX000" } },
  };
  const query = (answer: (q: { range: [number, number] | null; patch: Row | null; select: string }) => Promise<Answer>) => {
    const q = { range: null as [number, number] | null, patch: null as Row | null, select: "" };
    const chain: unknown = new Proxy({}, {
      get(_target, key) {
        if (key === "then") return (ok: (value: Answer) => unknown, bad: (reason: unknown) => unknown) => answer(q).then(ok, bad);
        if (key === "range") return (from: number, to: number) => { q.range = [from, to]; return chain; };
        if (key === "select") return (columns = "") => { q.select = columns; return chain; };
        if (key === "update") return (patch: Row) => { q.patch = patch; return chain; };
        return () => chain;
      },
    });
    return chain;
  };
  const machine = { id: "m-1", name: "Mill 1", active: true };
  const from = (asked: string) => query(async ({ range, patch, select }) => {
    // The run facts are read from the unfinished jobs, each with its runs: that is the read of the runs, not of the board's jobs.
    const table = asked === "jobs" && select.includes("machine_runs(") ? "machine_runs" : asked;
    h.calls.push(range ? `${table}:${range[0]}` : table);
    if (table === "jobs" && range && !patch) {
      const answer: Answer = h.server === "up" ? { data: h.jobs.slice(range[0], range[1] + 1).map((row) => ({ ...row })), error: null } : DOWN[h.server];
      if (h.holdJobs) await new Promise<void>((resolve) => h.heldJobs.push(resolve));
      return answer;
    }
    if (h.server !== "up") return DOWN[h.server];
    if (table === "jobs" && patch) {
      const moved = h.jobs.filter((row) => row.stage === "material");
      for (const row of moved) Object.assign(row, patch);
      return { data: moved.map((row) => ({ id: row.id })), error: null };
    }
    if (table === "machines") return { data: [machine], error: null };
    if (table === "job_machines") return { data: h.jobs.map((row) => ({ job_id: row.id, machine_id: "m-1", estimated_hours: 1, booking_id: null, position: 0, machines: { name: "Mill 1" } })), error: null };
    return { data: [], error: null };
  });
  const rpc = (name: string, args: Row = {}) => query(async () => {
    h.calls.push(name);
    if (h.server !== "up") return DOWN[h.server];
    const row = h.jobs.find((job) => job.id === args.p_job);
    if (name === "finish_job" && row) {
      const changed = !row.finished_at;
      if (changed) row.finished_at = args.p_finished_at;
      if (h.holdFinish) await new Promise<void>((resolve) => h.heldFinish.push(resolve));
      return { data: { changed }, error: null };
    }
    if (name === "start_machine_run" && row) {
      row.started_at = "2026-12-20T09:00:00Z";
      return { data: { started_at: row.started_at, runs: [{ machine_id: "m-1" }], machines: ["m-1"] }, error: null };
    }
    return { data: [], error: null };
  });
  return {
    isSupabaseConfigured: true,
    supabase: { from, rpc, auth: { getSession: async () => ({ data: { session: null }, error: null }), getUser: async () => ({ data: { user: null }, error: null }) } },
  };
});
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push() {}, replace() {}, refresh() {} }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/jobs",
}));
vi.mock("@/lib/use-user", () => {
  // The same object until something about the person changes, as the real provider gives.
  const people = new Map<string, unknown>();
  const useUser = () => {
    const key = `${h.org}|${h.name}`;
    if (!people.has(key)) {
      people.set(key, {
        user: { id: "user" }, profile: { id: "user", role: "admin", organization_id: h.org, full_name: h.name }, activeRole: "admin", hiddenSections: [], session: null,
        loading: false, hasRole: (role: string) => role === "admin", hasAnyRole: (roles: string[]) => roles.includes("admin"),
      });
    }
    return people.get(key);
  };
  return { useUser, useMaybeUser: useUser };
});
vi.mock("@/lib/audit", async (original) => ({ ...(await original<typeof import("@/lib/audit")>()), auditEvent: async () => undefined }));
vi.mock("@/lib/offline/sync", async (original) => ({
  ...(await original<typeof import("@/lib/offline/sync")>()),
  onSyncComplete: (listener: NonNullable<typeof h.synced>) => { h.synced = listener; return () => { h.synced = null; }; },
}));

import Screen from "@/app/(dashboard)/jobs/page";
import { readJobsBoardCache, writeJobsBoardCache } from "@/lib/jobs/board-cache";
import { forgetKeptLists } from "@/lib/kept-lists";
import { rowToJob, type WorkshopJob } from "@/lib/jobs/row-to-job";
import { pendingEntries } from "@/lib/offline/outbox";
import { currentOfflineStatus, setOfflineScope } from "@/lib/offline/scope";
import { memoryBackend, setOfflineBackend } from "@/lib/offline/store";

const job = (n: number, extra: Row = {}): Row => ({
  id: `id-${n}`, job_no: `J-${n}`, customer: "Acme", description: `Part ${n}`, stage: "machining", started_at: "2026-12-10T09:00:00Z", finished_at: null, inspected_at: null,
  date_required: "2099-02-01", ...extra,
});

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
/** Every jobs read on its way arrives, and so do the ones asked for because of it. */
const jobsArrive = async () => { h.holdJobs = false; await letGo(h.heldJobs); };

/** The cards as a person reads them: "id-1: Running". */
const cards = () => [...host.querySelectorAll<HTMLElement>("[data-job-id]")].map((card) => `${card.dataset.jobId}: ${card.querySelector('[data-testid="job-status"] > :first-child')?.textContent}`);
const cardOf = (id: string) => host.querySelector<HTMLElement>(`[data-job-id="${id}"]`);
const buttons = (words: RegExp, within: ParentNode = document) => [...within.querySelectorAll("button")].filter((button) => words.test(button.textContent ?? ""));
const usable = (element: Element | null) => Boolean(element) && !element!.closest("[inert]");
const press = async (button: HTMLButtonElement | undefined) => {
  if (!button || button.disabled || !usable(button)) throw new Error(`Can't be pressed: ${button?.textContent ?? "no such button"}`);
  await act(async () => { button.click(); });
  await settle();
};
const finish = async (id: string) => { await press(buttons(/^\s*Finish/, cardOf(id)!)[0]); await press(buttons(/^Finish job$/)[0]); };
const note = () => host.querySelector('[role="status"][data-testid="board-updating"]')?.textContent ?? null;
const highlighted = () => [...host.querySelectorAll<HTMLElement>('[data-highlighted="true"]')].map((card) => card.dataset.jobId);
const jobsReads = () => h.calls.filter((call) => call === "jobs:0").length;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
  Object.assign(h, { org: "org-a", name: "Sam", jobs: [job(1), job(2)], calls: [], holdJobs: false, heldJobs: [], holdFinish: false, heldFinish: [], server: "up", synced: null });
  window.matchMedia = ((query: string) => ({ matches: /min-width/.test(query), media: query, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  Element.prototype.scrollIntoView = () => undefined;
  window.localStorage.clear();
  window.history.replaceState(null, "", "/jobs");
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  setOfflineBackend(memoryBackend(new Map()));
  setOfflineScope({ userId: "user", orgId: "org-a" });
  forgetKeptLists();
});
afterEach(async () => {
  if (root) await leave();
  setOfflineScope(null);
  setOfflineBackend(null);
  vi.restoreAllMocks();
});

describe("coming back to the board", () => {
  it("shows the last board at once but nothing on it can be used until the server's rows are in", async () => {
    await open();
    expect(note()).toBeNull();
    await leave();
    h.jobs[0].finished_at = "2026-12-20T10:00:00Z"; // someone else finished it meanwhile
    h.holdJobs = true;
    await open();
    expect(cards()).toEqual(["id-1: Running", "id-2: Running"]);
    expect(note()).toBe("Updating the board…");
    for (const words of [/^\s*Finish/, /^Worksheet/, /^Machines/, /^Send/, /Print Workshop Pack/, /^Export/, /^Finish Selected/]) {
      const found = buttons(words, host);
      expect(found.length, String(words)).toBeGreaterThan(0);
      expect(found.filter(usable).map((button) => button.textContent), String(words)).toEqual([]);
    }
    expect([...host.querySelectorAll('input[type="checkbox"]')].filter(usable)).toEqual([]);
    // As before there was a kept board: a new job and the filters can be used while it loads.
    expect(buttons(/New job/, host).every(usable)).toBe(true);
    expect(buttons(/^Archived/, host).every(usable)).toBe(true);

    await jobsArrive();
    expect(note()).toBeNull();
    expect(cards()).toEqual(["id-1: Waiting for inspection", "id-2: Running"]);
    expect(host.querySelector("[inert]")).toBeNull();
    await finish("id-2");
    expect(cards()).toEqual(["id-1: Waiting for inspection", "id-2: Waiting for inspection"]);
  });

  it("takes the old cards off and says so, with Retry, when the server's rows can't be read", async () => {
    await open();
    await leave();
    h.server = "error";
    await open();
    expect(cards()).toEqual([]);
    expect(note()).toBeNull();
    expect(host.textContent).toContain("Couldn't load jobs");
    expect(readJobsBoardCache("org-a")).toBeNull();
    h.server = "up";
    await press(buttons(/^Retry$/, host)[0]);
    expect(cards()).toEqual(["id-1: Running", "id-2: Running"]);
    expect(host.textContent).not.toContain("Couldn't load jobs");
  });

  it("an empty last board is not shown as \"no jobs\" while it loads", async () => {
    h.jobs = [];
    await open();
    expect(host.querySelector('[data-testid="empty-hint"]')).not.toBeNull();
    await leave();
    h.jobs = [job(1)];
    h.holdJobs = true;
    await open();
    expect(host.querySelector('[data-testid="empty-hint"]')).toBeNull();
    expect(host.textContent).toContain("Loading jobs");
    await jobsArrive();
    expect(cards()).toEqual(["id-1: Running"]);
  });

  it("another company in the same tab starts with no cards", async () => {
    await open();
    await leave();
    h.org = "org-b";
    h.jobs = [job(9)];
    h.holdJobs = true;
    await open();
    expect(cards()).toEqual([]);
    await jobsArrive();
    expect(cards()).toEqual(["id-9: Running"]);
  });
});

describe("a change to a job", () => {
  it("drops the kept board: Finish, leave, come back, and the old card is not shown", async () => {
    await open();
    await finish("id-1");
    expect(cards()).toEqual(["id-1: Waiting for inspection", "id-2: Running"]);
    await leave();
    h.holdJobs = true;
    await open();
    expect(cards()).toEqual([]);
    await jobsArrive();
    expect(cards()).toEqual(["id-1: Waiting for inspection", "id-2: Running"]);
  });

  it("drops the kept board on a Start and its move to Machining", async () => {
    h.jobs = [job(1, { started_at: null, stage: "material" })];
    await open();
    expect(cards()).toEqual(["id-1: Not started"]);
    expect(readJobsBoardCache("org-a")).not.toBeNull();
    await press(buttons(/^\s*Start$/, cardOf("id-1")!)[0]);
    expect(h.calls).toContain("start_machine_run");
    expect(h.jobs[0].stage).toBe("machining");
    expect(cards()).toEqual(["id-1: Running"]);
    expect(readJobsBoardCache("org-a")).toBeNull();
  });

  it("is not undone by a slow read that started before it: the board reads again", async () => {
    await open();
    // The board is read again while its cards are in use (here: the person's own details changed).
    h.holdJobs = true;
    h.name = "Samuel";
    await act(async () => { root!.render(createElement(Screen)); });
    await settle();
    expect(h.heldJobs).toHaveLength(1);
    await finish("id-1");
    expect(cards()).toEqual(["id-1: Waiting for inspection", "id-2: Running"]);
    const before = jobsReads();
    await jobsArrive();
    expect(cards()).toEqual(["id-1: Waiting for inspection", "id-2: Running"]);
    expect(jobsReads()).toBe(before + 1);
    expect(readJobsBoardCache<WorkshopJob>("org-a")?.find((item) => item.id === "id-1")?.finished_at).toBeTruthy();
    expect(host.textContent).not.toContain("Loading jobs");
  });

  it("is not undone when it is answered after the person left and came back", async () => {
    await open();
    h.holdFinish = true;
    h.holdJobs = true;
    // The read of the board they come back to is answered by the server before the Finish is saved.
    const running = h.jobs.map((row) => ({ ...row }));
    await finish("id-1");
    await leave();
    const saved = h.jobs;
    h.jobs = running;
    await open();
    expect(h.heldJobs).toHaveLength(1);
    h.jobs = saved;
    await letGo(h.heldFinish);
    await jobsArrive();
    expect(cards()).toEqual(["id-1: Waiting for inspection", "id-2: Running"]);
  });

  it("sent from this device's queue also makes a read already on its way too old; an idle pass does not", async () => {
    h.holdJobs = true;
    await open();
    h.synced!({ sessionGone: false, quiet: true });
    h.jobs[0].finished_at = "2026-12-20T10:00:00Z";
    h.synced!({ sessionGone: false, quiet: false });
    await jobsArrive();
    expect(cards()).toEqual(["id-1: Waiting for inspection", "id-2: Running"]);

    const before = jobsReads();
    await leave();
    h.holdJobs = true;
    await open();
    h.synced!({ sessionGone: false, quiet: true });
    await jobsArrive();
    expect(jobsReads()).toBe(before + 1);
  });
});

describe("a link to one job", () => {
  it("finds a job made since the last visit, once the server's rows are in", async () => {
    await open();
    await leave();
    h.jobs = [job(3, { started_at: null, stage: "material" }), ...h.jobs];
    window.history.replaceState(null, "", "/jobs?job=id-3");
    h.holdJobs = true;
    await open();
    expect(cards()).toEqual(["id-1: Running", "id-2: Running"]);
    expect(highlighted()).toEqual([]);
    await jobsArrive();
    expect(cards()).toEqual(["id-3: Not started", "id-1: Running", "id-2: Running"]);
    expect(highlighted()).toEqual(["id-3"]);
  });

  it("is not answered from the kept board, even when the job is on it", async () => {
    await open();
    await leave();
    window.history.replaceState(null, "", "/jobs?job=id-2");
    h.holdJobs = true;
    await open();
    expect(highlighted()).toEqual([]);
    await jobsArrive();
    expect(highlighted()).toEqual(["id-2"]);
  });
});

describe("the person's own details change while the board is open", () => {
  it("never puts the kept board back over what is on screen", async () => {
    await open();
    writeJobsBoardCache("org-a", [rowToJob(job(1, { finished_at: "2026-12-20T10:00:00Z" })), rowToJob(job(7))]);
    h.holdJobs = true;
    h.name = "Samuel";
    await act(async () => { root!.render(createElement(Screen)); });
    await settle();
    expect(h.heldJobs).toHaveLength(1);
    expect(cards()).toEqual(["id-1: Running", "id-2: Running"]);
    expect(host.querySelector("[inert]")).toBeNull();
    await jobsArrive();
    expect(cards()).toEqual(["id-1: Running", "id-2: Running"]);
  });
});

describe("the other board reads", () => {
  const LATER = ["job_inspections", "job_rework"];
  it("the ones the first rows need start beside the jobs read, and so do the files; inspections and reworks start once the rows are in", async () => {
    h.holdJobs = true;
    await open();
    expect(h.heldJobs).toHaveLength(1);
    expect(h.calls).toEqual(expect.arrayContaining(["job_machines", "job_files:0", "machines", "machines_in_use"]));
    for (const later of LATER) expect(h.calls.filter((call) => call.startsWith(later)), later).toEqual([]);
    await jobsArrive();
    expect(cards()).toEqual(["id-1: Running", "id-2: Running"]);
    for (const later of LATER) expect(h.calls.filter((call) => call.startsWith(later)).length, later).toBe(1);
  });

  it("the later ones are not left out when the jobs can't be read, and start again with Retry", async () => {
    h.server = "error";
    await open();
    expect(host.textContent).toContain("Couldn't load jobs");
    h.server = "up";
    h.calls = [];
    await press(buttons(/^Retry$/, host)[0]);
    for (const later of ["job_files:", ...LATER]) expect(h.calls.filter((call) => call.startsWith(later)).length, later).toBe(1);
  });
});

describe("no signal", () => {
  it("coming back: this device's offline copy opens, with its queued Finish, and can be worked on", async () => {
    await open();
    h.server = "no signal";
    await finish("id-1");
    await leave();
    h.holdJobs = true; // the browser keeps trying for some seconds before it says there is no signal
    await open();
    expect(cards()).toEqual([]); // never the card as it was before the Finish
    await jobsArrive();
    expect(cards()).toEqual(["id-1: Waiting for inspection", "id-2: Running"]);
    expect(host.textContent).not.toContain("Couldn't load jobs");
    expect(currentOfflineStatus().offline).toBe(true);
    await finish("id-2");
    const queued = await pendingEntries({ userId: "user", orgId: "org-a" });
    expect(queued.map((entry) => (entry.op.kind === "finish" ? entry.op.jobId : entry.op.kind))).toEqual(["id-1", "id-2"]);
  });

  it("coming back with nothing changed: the last board is shown, then the offline copy takes over and can be worked on", async () => {
    await open();
    await leave();
    h.server = "no signal";
    h.holdJobs = true;
    await open();
    expect(note()).toBe("Updating the board…");
    await jobsArrive();
    expect(note()).toBeNull();
    expect(host.querySelector("[inert]")).toBeNull();
    expect(cards()).toEqual(["id-1: Running", "id-2: Running"]);
    await finish("id-1");
    expect(cards()).toEqual(["id-1: Waiting for inspection", "id-2: Running"]);
  });

  it("with no offline copy on the device (a support session): the error with Retry, and no old cards", async () => {
    setOfflineScope(null);
    await open();
    await leave();
    h.server = "no signal";
    await open();
    expect(cards()).toEqual([]);
    expect(buttons(/^Retry$/, host).every(usable)).toBe(true);
    expect(buttons(/^Retry$/, host).length).toBeGreaterThan(0);
  });
});

describe("a job named by a link", () => {
  it("is scrolled to once: picking a filter just after does not pull the page back to it", async () => {
    const scrolled: string[] = [];
    Element.prototype.scrollIntoView = function (this: Element) { scrolled.push((this as HTMLElement).dataset.jobId ?? ""); };
    vi.spyOn(HTMLElement.prototype, "offsetParent", "get").mockReturnValue(document.body);
    const pause = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 80)); });
    window.history.replaceState(null, "", "/jobs?job=id-2");
    await open();
    await pause();
    expect(scrolled).toEqual(["id-2"]);
    await press(buttons(/^Open\b/)[0]);
    await pause();
    expect(cards()).toEqual(["id-1: Running", "id-2: Running"]);
    expect(highlighted()).toEqual(["id-2"]);
    expect(scrolled).toEqual(["id-2"]);
  });
});
