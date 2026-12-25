// @vitest-environment jsdom
/**
 * BOUNDARY (module 2, Jobs): the real Job Board page on a small in-memory database, for how it loads and draws: what is read when, how many
 * rows are on the screen, which rows are drawn again, and what is kept for a return visit.
 * Must not be changed: counts, Select all and the ticks always cover every listed job; what has not been read never shows as nothing.
 */
import { act, createElement, type ComponentType, useInsertionEffect, use, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;
type Answer = { data: unknown; error: { message: string; code: string } | null };

const h = vi.hoisted(() => ({
  org: "org-a",
  person: "user",
  name: "Sam",
  /** The live reads wait until let go. */
  holdLive: false,
  heldLive: [] as (() => void)[],
  /** The files read waits until let go. */
  holdFiles: false,
  heldFiles: [] as (() => void)[],
  files: [] as Record<string, unknown>[],
  /** The rows the last Word or PDF export was given. */
  exported: [] as Record<string, unknown>[],
  running: [] as Record<string, unknown>[],
  inspectionsFail: false,
  /** How often each job's machine picker was drawn. */
  drawn: new Map<string, number>(),
  /** What each job's picker was last given: how many paused machines, and how it is opened. */
  pickers: new Map<string, { paused: number; open: () => void }>(),
  pausedMachines: [] as Record<string, unknown>[],
  /** How often each job's row itself was drawn (every row has one ProblemTag). */
  rows: new Map<string, number>(),
  jobs: [] as Record<string, unknown>[],
  calls: [] as string[],
  /** The jobs reads on their way: each was answered by the server when it was asked, and arrives when let go. */
  holdJobs: false,
  heldJobs: [] as (() => void)[],
  holdFinish: false,
  heldFinish: [] as (() => void)[],
  server: "up" as "up" | "error" | "no signal",
  /** The outsourced jobs past their due-back date, as the board is told of them; null: the real reading of them. */
  overdue: null as null | Record<string, unknown>[],
  synced: null as null | ((event: { sessionGone: boolean; quiet: boolean; idle?: boolean }) => void),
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
    if (table === "job_files" && h.holdFiles) await new Promise<void>((resolve) => h.heldFiles.push(resolve));
    if (h.server !== "up") return DOWN[h.server];
    if (table === "jobs" && patch) {
      const moved = h.jobs.filter((row) => row.stage === "material");
      for (const row of moved) Object.assign(row, patch);
      return { data: moved.map((row) => ({ id: row.id })), error: null };
    }
    if (table === "job_inspections" && h.inspectionsFail) return DOWN.error;
    if (table === "job_files") return { data: h.files.slice(range?.[0] ?? 0, (range?.[1] ?? Infinity) + 1), error: null };
    if (table === "machines") return { data: [machine], error: null };
    if (table === "job_machines") return { data: h.jobs.slice(range?.[0] ?? 0, (range?.[1] ?? Infinity) + 1).map((row) => ({ job_id: row.id, machine_id: "m-1", estimated_hours: 1, booking_id: null, position: 0, machines: { name: "Mill 1" } })), error: null };
    return { data: [], error: null };
  });
  const rpc = (name: string, args: Row = {}) => query(async () => {
    h.calls.push(name);
    if (h.server !== "up") return DOWN[h.server];
    if (name === "machines_in_use") {
      if (h.holdLive) await new Promise<void>((resolve) => h.heldLive.push(resolve));
      return { data: h.running.map((run) => ({ ...run })), error: null };
    }
    if (name === "paused_machines") return { data: h.pausedMachines, error: null };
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
    const key = `${h.org}|${h.person}|${h.name}`;
    if (!people.has(key)) {
      people.set(key, {
        user: { id: "user" }, profile: { id: h.person, role: "admin", organization_id: h.org, full_name: h.name }, activeRole: "admin", hiddenSections: [], session: null,
        loading: false, hasRole: (role: string) => role === "admin", hasAnyRole: (roles: string[]) => roles.includes("admin"),
      });
    }
    return people.get(key);
  };
  return { useUser, useMaybeUser: useUser };
});
vi.mock("@/lib/audit", async (original) => ({ ...(await original<typeof import("@/lib/audit")>()), auditEvent: async () => undefined }));
vi.mock("@/lib/export-records", async (original) => ({
  ...(await original<typeof import("@/lib/export-records")>()),
  exportRows: async (_format: string, _name: string, rows: Row[]) => { h.exported = rows; },
}));
vi.mock("@/lib/offline/sync", async (original) => ({
  ...(await original<typeof import("@/lib/offline/sync")>()),
  onSyncComplete: (listener: NonNullable<typeof h.synced>) => { h.synced = listener; return () => { h.synced = null; }; },
}));

vi.mock("@/lib/jobs/use-outsourced-jobs", async (original) => {
  const actual = await original<typeof import("@/lib/jobs/use-outsourced-jobs")>();
  return { ...actual, useOutsourcedJobs: ((...from) => { const own = actual.useOutsourcedJobs(...from); return h.overdue ? { ...own, availability: "ready", overdue: h.overdue } : own; }) as typeof actual.useOutsourcedJobs };
});

vi.mock("@/components/machine-picker", async () => {
  const { createElement: element } = await import("react");
  return { MachinePicker: ({ jobId, paused, onOpenChange }: { jobId: string; paused: Map<string, unknown>; onOpenChange: (open: boolean) => void }) => { h.pickers.set(jobId, { paused: paused.size, open: () => onOpenChange(true) }); h.drawn.set(jobId, (h.drawn.get(jobId) ?? 0) + 1); return element("i", { "data-picker": jobId }); } };
});

vi.mock("@/components/job-problems", async (original) => ({
  ...(await original<typeof import("@/components/job-problems")>()),
  ProblemTag: ({ jobId }: { jobId: string }) => { h.rows.set(jobId, (h.rows.get(jobId) ?? 0) + 1); return null; },
}));

import Screen from "@/app/(dashboard)/jobs/page";
import { settleConfirmedReads, startConfirmedRead } from "@/lib/confirmed-reads";
import { loadPageRead, earlyReadsFor, startEarlyRead } from "@/lib/early-read";
import { jobsBoardCacheIsPart, noteJobsBoardChange, readJobsBoardCache, writeJobsBoardCache } from "@/lib/jobs/board-cache";
import { boardStartsAtTop, earlyRead as boardEarlyRead } from "@/lib/jobs/board-early-read";
import { FIRST_LOOK_ROWS } from "@/lib/jobs/board-rows";
import { rowToJob } from "@/lib/jobs/row-to-job";
import { JOBS_CHECK_WAIT_MS, JOBS_OPENING_CARDS, JOBS_PAGE_SIZE, useDrawnRows } from "@/lib/jobs/use-drawn-rows";
import { useBoardJobs } from "@/lib/jobs/use-board-jobs";
import { USUAL_VIEW } from "@/lib/jobs/use-board-view";
import { forgetKeptLists } from "@/lib/kept-lists";
import { writeKeptView } from "@/lib/kept-view";
import { type OutboxOp, discardPending, enqueue } from "@/lib/offline/outbox";
import { setOfflineScope } from "@/lib/offline/scope";
import { memoryBackend, setOfflineBackend } from "@/lib/offline/store";

const job = (n: number, extra: Row = {}): Row => ({
  id: `id-${n}`, job_no: `J-${n}`, customer: "Acme", description: `Part ${n}`, stage: "machining", started_at: "2026-12-10T09:00:00Z", finished_at: null, inspected_at: null,
  date_required: "2099-02-01", ...extra,
});

let root: Root | null = null;
let host: HTMLElement;
const settle = async (turns = 15) => { await act(async () => { for (let i = 0; i < turns; i += 1) await new Promise((resolve) => setTimeout(resolve, 0)); }); };
const open = async (screen: ComponentType = Screen) => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root!.render(createElement(screen)); });
  await settle();
};
const leave = async () => { await act(async () => { root?.unmount(); }); root = null; host.remove(); };
const letGo = async (held: (() => void)[]) => { for (const go of held.splice(0)) go(); await settle(25); };
/** Every jobs read on its way arrives, and so do the ones asked for because of it. */
const jobsArrive = async () => { h.holdJobs = false; await letGo(h.heldJobs); };

/** The cards as a person reads them: "id-1: Running". */
const cards = () => [...host.querySelectorAll<HTMLElement>("[data-job-id]")].map((card) => `${card.dataset.jobId}: ${card.querySelector('[data-testid="job-status"] > :first-child')?.textContent}`);
const buttons = (words: RegExp, within: ParentNode = document) => [...within.querySelectorAll("button")].filter((button) => words.test(button.textContent ?? ""));
const usable = (element: Element | null) => Boolean(element) && !element!.closest("[inert]");
const press = async (button: HTMLButtonElement | undefined) => {
  if (!button || button.disabled || !usable(button)) throw new Error(`Can't be pressed: ${button?.textContent ?? "no such button"}`);
  await act(async () => { button.click(); });
  await settle();
};

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
  Object.assign(h, { person: "user", holdLive: false, heldLive: [], holdFiles: false, heldFiles: [], files: [], exported: [], running: [], inspectionsFail: false, pickers: new Map(), pausedMachines: [], drawn: new Map(), rows: new Map(), org: "org-a", name: "Sam", jobs: [job(1), job(2)], calls: [], holdJobs: false, heldJobs: [], holdFinish: false, heldFinish: [], server: "up", overdue: null, synced: null });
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

/** Export, then a format, as a keyboard opens and picks from the menu. */
const exportAs = async (format: string) => {
  const key = async (target: Element | undefined | null) => { await act(async () => { target!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); }); await settle(); };
  await key(buttons(/^Export/, host)[0]);
  await key([...document.querySelectorAll('[role="menuitem"]')].find((item) => item.textContent === format));
};

const many = (count: number) => Array.from({ length: count }, (_, i) => job(i + 1));
const listed = () => [...host.querySelectorAll<HTMLElement>("[data-job-id]")].map((card) => card.dataset.jobId);
const pressed = (words: RegExp) => buttons(words, host).map((button) => button.getAttribute("aria-pressed"));
const reads = (name: string) => h.calls.filter((call) => call === name || call.startsWith(`${name}:`)).length;
const comeBack = async (...events: ("focus" | "visible")[]) => {
  await act(async () => { for (const event of events) if (event === "focus") window.dispatchEvent(new Event("focus")); else document.dispatchEvent(new Event("visibilitychange")); });
  await settle();
};
const run = (n: number) => ({ run_id: `run-${n}`, machine_id: "m-1", machine_name: "Mill 1", job_id: `id-${n}`, job_no: `J-${n}`, booking_id: "booking-1", operator_id: null, operator_name: "Dave", started_at: new Date(Date.now() - 600_000).toISOString(), stale: false });

describe("what is read when", () => {
  it("the rows show with their run before inspections and reworks are asked for; the files are asked for beside the jobs", async () => {
    h.holdLive = true;
    h.running = [run(1)];
    await open();
    expect(listed()).toEqual(["id-1", "id-2"]);
    expect([reads("job_files"), reads("job_inspections"), reads("job_rework")]).toEqual([1, 0, 0]);
    const withTheRows = reads("machine_bookings"); // the planned machines' bookings, read with the plan
    h.holdLive = false;
    await letGo(h.heldLive);
    expect(host.querySelector('[data-testid="job-in-use"]')?.textContent).toContain("Mill 1");
    expect([reads("job_files"), reads("job_inspections"), reads("job_rework")]).toEqual([1, 1, 1]);
    expect(reads("machine_bookings")).toBe(withTheRows + 1); // the running job's booked hours
  });

  it("a slow answer about who is on what holds the later reads back for a moment only", async () => {
    h.holdLive = true;
    await open();
    expect([reads("job_inspections"), reads("job_rework")]).toEqual([0, 0]);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 1600)); });
    await settle();
    expect([reads("job_inspections"), reads("job_rework")]).toEqual([1, 1]);
  });

  it("the drawing names are on the board, for a Word or PDF export too, while who is on what is still on its way", async () => {
    h.jobs = [job(1), job(2)];
    h.files = [{ id: "f-1", job_id: "id-1", kind: "drawing", file_name: "bracket-a.pdf" }];
    h.holdLive = true;
    await open();
    expect(cardText("id-1")).toContain("bracket-a.pdf");
    await exportAs("Word");
    expect(h.exported.map((row) => row.Drawings)).toEqual(["bracket-a.pdf", ""]);
  });

  it("files and inspections that are not in yet show as a dash, not as None or Not inspected", async () => {
    h.jobs = [job(1, { finished_at: "2026-12-20T10:00:00Z" })];
    h.holdLive = true;
    h.holdFiles = true;
    await open();
    const said = (heading: string) => host.querySelectorAll("[data-job-id] td")[[...host.querySelectorAll("th")].findIndex((cell) => cell.textContent === heading)]?.textContent?.trim();
    expect([said("Drawings"), said("Attachments"), said("Inspection")]).toEqual(["\u2014", "\u2014", "\u2014"]);
    h.holdLive = false;
    h.holdFiles = false;
    await letGo([...h.heldFiles.splice(0), ...h.heldLive.splice(0)]);
    expect([said("Drawings"), said("Attachments"), said("Inspection")]).toEqual(["None", "None", "Not inspected"]);
  });

  it("inspections that can't be read stay a dash", async () => {
    h.jobs = [job(1, { finished_at: "2026-12-20T10:00:00Z" })];
    h.inspectionsFail = true;
    await open();
    expect(host.textContent).not.toContain("Not inspected");
  });

  it("no count is given before the jobs are in", async () => {
    h.holdJobs = true;
    await open();
    expect(buttons(/^Open \(/, host)[0].textContent).toBe("Open (\u2014)");
    await jobsArrive();
    expect(buttons(/^Open \(/, host)[0].textContent).toBe("Open (2)");
  });

  it("the loading placeholder stands where the rows will be, below the tiles and the filters", async () => {
    h.holdJobs = true;
    await open();
    const loading = [...host.querySelectorAll("*")].reverse().find((node) => (node.textContent ?? "").includes("Loading jobs") || node.getAttribute("aria-label") === "Loading jobs")!;
    expect(host.querySelector('[data-testid="selection-bar"]')!.compareDocumentPosition(loading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await jobsArrive();
  });
});

describe("New job while the jobs are on their way", () => {
  const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
  const related = () => [...dialog()!.querySelectorAll("#new-job-related option")].map((option) => option.textContent);

  it.each(["nothing", "kept", "newest"] as const)("opens at once with %s on the board; the list of related jobs says it is not all of them", async (board) => {
    h.jobs = many(board === "newest" ? FIRST_LOOK_ROWS + 20 : 2);
    if (board === "kept") writeJobsBoardCache("org-a", h.jobs.map((row) => rowToJob(row)));
    h.holdJobs = true;
    await open();
    if (board === "newest") await letGo(h.heldJobs);
    expect([listed().length > 0, dialog()], board).toEqual([board !== "nothing", null]);
    await press(buttons(/New job/, host)[0]);
    expect(dialog()?.textContent, board).toContain("Machines and time estimate");
    expect(related(), board).toContain("Loading every job\u2026");
    await jobsArrive();
    expect(related(), board).toEqual(["None", ...h.jobs.map((row) => `${row.job_no} - ${row.description}`)]);
  }, 20_000);
});

describe("a board with more jobs than one answer holds", () => {
  const stat = () => buttons(/^Open \(/, host)[0].textContent;
  const loadingShown = () => [...host.querySelectorAll("*")].some((node) => node.getAttribute("aria-label") === "Loading jobs" || (node.children.length === 0 && node.textContent === "Loading jobs"));

  it("shows the newest jobs while the rest is on its way: to look at only, with nothing counted and no end of the list", async () => {
    h.jobs = many(1_200);
    h.holdJobs = true;
    await open();
    for (const go of h.heldJobs.splice(0)) go();
    await settle(25);
    expect(listed().slice(0, 2)).toEqual(["id-1", "id-2"]);
    expect(buttons(/^(Finish|Start|Play)/, host).filter(usable)).toEqual([]);
    expect(host.querySelector("[data-job-id]")!.closest("[inert]")).not.toBeNull();
    expect(stat()).toBe("Open (\u2014)");
    expect(host.textContent).not.toMatch(/1,?000|1 to 100|Show all/);
    await jobsArrive();
    expect(stat()).toBe("Open (1200)");
    expect(host.querySelector("[data-job-id]")!.closest("[inert]")).toBeNull();
  }, 20_000);

  it("outsourced jobs past their due-back date are listed once every job is in, never for the newest ones alone", async () => {
    h.jobs = many(FIRST_LOOK_ROWS + 20);
    h.overdue = [{ record: { jobId: "id-1", supplierName: "ACME Plating", dueBack: "2026-12-02" }, jobNo: "J-1" }];
    h.holdJobs = true;
    await open();
    await letGo(h.heldJobs);
    expect(listed().length).toBeGreaterThan(0);
    expect(host.querySelector('[data-testid="outsourced-panel"]')).toBeNull();
    await jobsArrive();
    expect(host.querySelector('[data-testid="outsourced-panel"]')!.textContent).toContain("J-1");
  });

  it("a filter that none of the newest jobs is in says they are loading, not that there are none", async () => {
    h.jobs = [...many(1_100), job(1_101, { finished_at: "2026-12-20T10:00:00Z", inspected_at: "2026-12-21T10:00:00Z" })];
    h.holdJobs = true;
    await open();
    for (const go of h.heldJobs.splice(0)) go();
    await settle(25);
    await act(async () => { buttons(/^Complete/, host).find((button) => usable(button))?.click(); });
    await settle();
    expect(listed()).toEqual([]);
    expect(host.textContent).not.toMatch(/No jobs/i);
    expect(loadingShown()).toBe(true);
    await jobsArrive();
    expect(listed()).toEqual(["id-1101"]);
  }, 20_000);
});

describe("a read begun at the tap that opens the board", () => {
  const tap = async () => {
    earlyReadsFor({ owner: "org-a:user", orgId: "org-a", userId: "user", role: "admin" });
    await loadPageRead("/jobs");
    window.history.replaceState(null, "", "/dashboard");
    startEarlyRead("/jobs");
    window.history.replaceState(null, "", "/jobs");
  };

  it("is the board's own read: the jobs are asked for once, and the page's other reads follow", async () => {
    await tap();
    expect(reads("jobs")).toBe(1);
    await open();
    expect(listed()).toEqual(["id-1", "id-2"]);
    expect(host.querySelector("[inert]")).toBeNull();
    expect(reads("jobs")).toBe(1);
    expect([reads("job_files"), reads("machines_in_use"), reads("job_inspections"), reads("job_rework")]).toEqual([1, 1, 1, 1]);
  });

  it("one begun while the person was being confirmed (a refresh) is the board's own read too, once they are; not before", async () => {
    const person = { owner: "org-a:user", orgId: "org-a", userId: "user", role: "admin" };
    for (const [confirmed, asked] of [[true, 1], [false, 2]] as const) {
      h.calls = [];
      startConfirmedRead("/jobs", person);
      await settle();
      if (confirmed) settleConfirmedReads({ owner: person.owner, role: person.role });
      await open();
      expect(listed()).toEqual(["id-1", "id-2"]);
      expect(reads("jobs")).toBe(asked);
      await leave();
      forgetKeptLists();
    }
  });

  it("opened by a tap, the kept board draws a screenful until the server's rows are in, and all of a page then; a slow answer doesn't hold it for long", async () => {
    window.matchMedia = ((query: string) => ({ matches: /max-width/.test(query), media: query, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
    h.jobs = many(40);
    for (const slow of [false, true]) {
      writeJobsBoardCache("org-a", h.jobs.map((row) => rowToJob(row)));
      h.holdJobs = true;
      await tap();
      await open();
      expect(listed()).toHaveLength(JOBS_OPENING_CARDS);
      if (slow) await act(async () => { await new Promise((resolve) => setTimeout(resolve, JOBS_CHECK_WAIT_MS + 50)); });
      else await jobsArrive();
      expect(listed()).toHaveLength(40);
      expect(Boolean(host.querySelector("[data-job-id]")!.closest("[inert]"))).toBe(slow);
      await jobsArrive();
      await leave();
    }
    // The rest comes a few cards at a time, never a whole page of them in one go.
    const sizes: number[] = [];
    const List = ({ tapped }: { tapped: boolean }) => { sizes.push(useDrawnRows(sections, { viewKey: "all", jumpId: null, owner: null, phone: true, tapped }).drawn[0].jobs.length); return null; };
    const sections = [{ key: "all", title: "", jobs: many(150).map((row) => rowToJob(row)) }];
    await open(() => createElement(List, { tapped: true }));
    expect(sizes).toEqual([JOBS_OPENING_CARDS, 20, 40, 60, 80, JOBS_PAGE_SIZE]);
    await leave();
    sizes.length = 0;
    await open(() => createElement(List, { tapped: false }));
    expect(sizes).toEqual([20, JOBS_PAGE_SIZE]);
    await leave();
    // Back, or any other opening with no read begun for it: the height is there at once for the browser to go to the same place.
    h.holdJobs = true;
    await open();
    expect(listed().length).toBeGreaterThanOrEqual(20);
    await jobsArrive();
  });

  it("a refresh starts with a screenful too; going back afterwards has its height at once", async () => {
    window.matchMedia = ((query: string) => ({ matches: /max-width/.test(query), media: query, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
    const person = { owner: "org-a:user", orgId: "org-a", userId: "user", role: "admin" };
    h.jobs = many(150);
    h.holdJobs = true;
    startConfirmedRead("/jobs", person);
    await settle();
    settleConfirmedReads({ owner: person.owner, role: person.role });
    for (const go of h.heldJobs.splice(0)) go(); // the newest are in before the board is drawn
    await settle();
    expect(boardStartsAtTop()).toBe(true);
    const sizes: number[] = [];
    let notes = 0;
    const First = () => {
      const [atTop] = useState(boardStartsAtTop);
      const { jobs, loading, refreshing, part } = useBoardJobs("org-a", person.owner);
      sizes.push(jobs.length);
      if (!notes++) expect([atTop, loading, refreshing, part]).toEqual([true, false, true, true]);
      return null;
    };
    await open(First);
    expect(sizes[0]).toBe(FIRST_LOOK_ROWS); // in the first draw, to look at only
    expect(boardStartsAtTop()).toBe(false);
    await jobsArrive();
    await leave();
    forgetKeptLists();

    startConfirmedRead("/jobs", person);
    await settle();
    settleConfirmedReads({ owner: "org-b:user", role: person.role }); // somebody else was let in
    expect(boardStartsAtTop()).toBe(false);
  });

  it("a slow one doesn't hold the page's other reads back for long", async () => {
    h.holdJobs = true;
    await tap();
    await open();
    expect(reads("job_files")).toBe(0);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 450)); });
    expect(reads("job_files")).toBe(1);
    await jobsArrive();
    expect(reads("job_files")).toBe(1);
  });

  it("a job changed since the tap is never undone by it: the board asks again", async () => {
    h.holdJobs = true;
    await tap();
    h.jobs = [job(1, { customer: "Changed" }), job(2)];
    noteJobsBoardChange("org-a");
    await open();
    await jobsArrive();
    expect(cardText("id-1")).toContain("Changed");
    expect(reads("jobs")).toBe(2);
  });

  it.each(["before the board was drawn", "while it was open"])("a job changed since the tap, its newest jobs in %s: they are never shown, and the placeholder stays until the jobs as they are now", async (when) => {
    const before = when === "before the board was drawn";
    h.jobs = many(FIRST_LOOK_ROWS + 20);
    h.holdJobs = true;
    await tap();
    h.jobs = [job(1, { customer: "Changed" }), ...h.jobs.slice(1)];
    if (!before) await open();
    noteJobsBoardChange("org-a");
    for (const go of h.heldJobs.splice(0, 1)) go(); // page 1 of the read begun at the tap
    await settle();
    if (before) await open();
    expect(listed()).toEqual([]);
    const seen: string[] = [];
    for (let i = 0; i < 20 && h.heldJobs.length; i += 1) {
      h.heldJobs.shift()!();
      await settle();
      if (listed().length) seen.push(cardText("id-1")!);
    }
    await jobsArrive();
    expect(listed()[0]).toBe("id-1");
    expect(host.querySelector("[inert]")).toBeNull();
    expect(seen.length).toBeGreaterThan(0);
    for (const text of seen) expect(text).toContain("Changed");
  }, 20_000);

  it("one that failed is asked again by the board before anything is said", async () => {
    h.server = "error";
    await tap();
    await settle();
    h.server = "up";
    await open();
    expect(listed()).toEqual(["id-1", "id-2"]);
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });
});

describe("the jobs read ahead", () => {
  const visit = { owner: "org-a:user", orgId: "org-a", userId: "user", role: "admin", path: "/jobs", params: new URLSearchParams() };
  const readAhead = (signal = new AbortController().signal) => boardEarlyRead.ahead!.read(visit, signal);
  const kept = () => readJobsBoardCache<{ id: string }>("org-a");

  it("are the newest 1,000, marked as a part, in one request; the board shows them inert and then reads every job itself", async () => {
    h.jobs = many(1_200);
    expect(boardEarlyRead.ahead!.needed(visit)).toBe(true);
    await readAhead();
    expect([kept()!.length, jobsBoardCacheIsPart("org-a"), h.calls]).toEqual([1_000, true, ["jobs:0"]]);
    expect(boardEarlyRead.ahead!.needed(visit)).toBe(false);
    h.holdJobs = true;
    await open();
    expect(host.querySelector("[data-job-id]")!.closest("[inert]")).not.toBeNull();
    expect(buttons(/^Open \(/, host)[0].textContent).toBe("Open (\u2014)");
    await jobsArrive();
    expect(buttons(/^Open \(/, host)[0].textContent).toBe("Open (1200)");
    expect(jobsBoardCacheIsPart("org-a")).toBe(false);
  }, 20_000);

  it("a short list is complete, not a part", async () => {
    await readAhead();
    expect([kept()!.length, jobsBoardCacheIsPart("org-a")]).toEqual([2, false]);
  });

  it.each([
    ["a job changed", () => noteJobsBoardChange("org-a")],
    ["the person left", () => forgetKeptLists()],
    ["it was stopped", (stop: AbortController) => stop.abort()],
  ])("are not kept when %s meanwhile", async (_name, meanwhile) => {
    h.holdJobs = true;
    const stop = new AbortController();
    const reading = readAhead(stop.signal);
    await new Promise((resolve) => setTimeout(resolve, 0));
    meanwhile(stop);
    for (const go of h.heldJobs.splice(0)) go();
    await reading;
    expect(kept()).toBeNull();
  });

  it("never replace what a visit read", async () => {
    h.holdJobs = true;
    const reading = readAhead();
    await new Promise((resolve) => setTimeout(resolve, 0));
    writeJobsBoardCache("org-a", [{ id: "visit" }]);
    for (const go of h.heldJobs.splice(0)) go();
    await reading;
    expect(kept()).toEqual([{ id: "visit" }]);
  });
});

describe("the sync pass as the board opens", () => {
  const pass = async (event: { quiet: boolean; idle?: boolean }) => { await act(async () => { h.synced!({ sessionGone: false, ...event }); }); await settle(); };

  it("with nothing queued it doesn't ask again who is on what: the read under way, or one just made, is the answer", async () => {
    h.holdLive = true;
    await open();
    await pass({ quiet: true, idle: true });
    h.holdLive = false;
    await letGo(h.heldLive);
    expect(reads("machines_in_use")).toBe(1);
    await pass({ quiet: true, idle: true });
    expect(reads("machines_in_use")).toBe(1);
    const later = Date.now() + 61_000;
    vi.spyOn(Date, "now").mockImplementation(() => later);
    await pass({ quiet: true, idle: true });
    expect(reads("machines_in_use")).toBe(2);
  });

  it("a pass that sent something, or any other reason to ask, still asks again after the read under way", async () => {
    h.holdLive = true;
    await open();
    await pass({ quiet: false });
    await pass({ quiet: true, idle: true });
    h.holdLive = false;
    await letGo(h.heldLive);
    expect(reads("machines_in_use")).toBe(2);
  });

  it("a read that failed is no answer: the next pass asks again", async () => {
    await open();
    h.server = "error";
    await comeBack("focus");
    h.server = "up";
    h.calls = [];
    await pass({ quiet: true, idle: true });
    expect(reads("machines_in_use")).toBe(1);
  });
});

describe("a waiting Start sent by another tab", () => {
  const scope = { userId: "user", orgId: "org-a" };
  const pass = async () => { await act(async () => { h.synced!({ sessionGone: false, quiet: true, idle: true }); }); await settle(); };

  it("leaves the queue: who is on what is asked again, so the job stays running", async () => {
    const waiting = await enqueue(scope, { kind: "run_start", v: 2, jobRef: "id-1", jobNo: "J-1", at: "2026-12-20T09:00:00Z", clientOpId: "op-1", machines: ["m-1"], bench: false, pausedAck: [], stage: "machining" } as OutboxOp);
    await open();
    expect(cardText("id-1")).toContain("Running on Mill 1");
    expect(reads("machines_in_use")).toBe(1);
    h.running = [run(1)]; // the other tab's Start is on the server now
    await discardPending(scope, waiting.id);
    await pass();
    expect(reads("machines_in_use")).toBe(2);
    expect(cardText("id-1")).toContain("Running on Mill 1");
    await pass(); // nothing has left since
    expect(reads("machines_in_use")).toBe(2);
  });
});

describe("coming back to the tab", () => {
  it("asks once for one return, whichever events the browser sends, and always asks for a focus alone", async () => {
    h.running = [run(1)];
    await open();
    h.calls = [];
    await comeBack("visible", "focus");
    expect(reads("machines_in_use")).toBe(1);
    await comeBack("focus");
    await comeBack("focus");
    expect(reads("machines_in_use")).toBe(3);
  });

  it("nothing changed: no hours are read again and no row is drawn again; a new run does both", async () => {
    h.running = [run(1)];
    await open();
    h.calls = [];
    h.drawn.clear();
    await comeBack("focus");
    expect(reads("machines_in_use")).toBe(1);
    expect(reads("machine_bookings")).toBe(0);
    expect([...h.drawn]).toEqual([]);
    h.running = [run(1), { ...run(2), run_id: "run-2b", machine_id: "m-2", machine_name: "Lathe 1" }];
    await comeBack("focus");
    expect(reads("machine_bookings")).toBe(1);
    expect(cardText("id-2")).toContain("Lathe 1");
  });

  it("hours read a while ago are read again on the return: the office may have changed the booking", async () => {
    h.running = [run(1)];
    await open();
    h.calls = [];
    const later = Date.now() + 3 * 3_600_000;
    vi.spyOn(Date, "now").mockImplementation(() => later);
    await comeBack("visible", "focus");
    expect(reads("machine_bookings")).toBe(1);
  });
});

const cardText = (id: string) => host.querySelector(`[data-job-id="${id}"]`)?.textContent ?? "";

describe("which rows are drawn again", () => {
  it("ticking one job draws only that job's row", async () => {
    h.jobs = many(5);
    await open();
    h.drawn.clear();
    await act(async () => { host.querySelector<HTMLInputElement>('input[aria-label="Select J-3"]')!.click(); });
    await settle();
    expect([...h.drawn.keys()]).toEqual(["id-3"]);
  });

  it("a finished job changes its own row; Finish still acts on what the board holds now", async () => {
    h.jobs = many(3);
    await open();
    await press(buttons(/^\s*Finish/, host.querySelector('[data-job-id="id-2"]')!)[0]);
    await press(buttons(/^Finish job$/)[0]);
    expect(cards()).toEqual(["id-1: Running", "id-2: Waiting for inspection", "id-3: Running"]);
  });
});

describe("what changes for every row at once", () => {
  const finishOf = (id: string) => buttons(/^\s*Finish/, host.querySelector(`[data-job-id="${id}"]`)!)[0];

  it("finishing one job draws that job's row again and no other; every Finish waits while it is saved", async () => {
    h.jobs = many(6);
    h.holdFinish = true;
    await open();
    await press(finishOf("id-2"));
    h.rows.clear();
    await press(buttons(/^Finish job$/)[0]);
    expect(finishOf("id-5").getAttribute("aria-disabled")).toBe("true");
    expect(host.querySelector<HTMLSelectElement>('select[aria-label="Assign J-5"]')!.disabled).toBe(true);
    h.holdFinish = false;
    await letGo(h.heldFinish);
    expect(cards()[1]).toBe("id-2: Waiting for inspection");
    expect(finishOf("id-5").getAttribute("aria-disabled")).toBeNull();
    expect(host.querySelector<HTMLSelectElement>('select[aria-label="Assign J-5"]')!.disabled).toBe(false);
    expect([...h.rows.keys()]).toEqual(["id-2"]);
  });

  it("a run started by someone else draws its own row again; the other rows' machine pickers still learn of it", async () => {
    h.jobs = many(6);
    await open();
    h.rows.clear();
    h.drawn.clear();
    h.running = [{ ...run(3), machine_id: "m-2", machine_name: "Lathe 1" }];
    await comeBack("focus");
    expect(cardText("id-3")).toContain("Lathe 1");
    expect([...h.rows.keys()]).toEqual(["id-3"]);
    expect(h.drawn.has("id-5")).toBe(true);
  });
});

describe("a long list", () => {
  it("draws a page of it; the counts, Select all and the ticks cover all of it", async () => {
    h.jobs = many(230);
    await open();
    expect(listed()).toHaveLength(100);
    expect(host.querySelector('[data-testid="jobs-pagination"]')?.textContent).toContain("Showing 100 of 230 jobs");
    expect(buttons(/^Open \(/, host)[0].textContent).toBe("Open (230)");
    await press(buttons(/^Select all 230/, host)[0]);
    expect(host.querySelector('[data-testid="selection-summary"]')?.textContent).toBe("230 selected of 230 filtered jobs.");
    await press(buttons(/^Show 100 more$/, host)[0]);
    expect(listed()).toHaveLength(200);
    await press(buttons(/^Show all$/, host)[0]);
    expect(listed()).toHaveLength(230);
    expect(host.querySelector('[data-testid="jobs-pagination"]')).toBeNull();
    expect([...host.querySelectorAll<HTMLInputElement>('input[aria-label^="Select J-"]')].every((box) => box.checked)).toBe(true);
  });

  it("a link to a job further down draws it and highlights it", async () => {
    h.jobs = many(230);
    window.history.replaceState(null, "", "/jobs?job=id-205");
    await open();
    expect(host.querySelector<HTMLElement>('[data-highlighted="true"]')?.dataset.jobId).toBe("id-205");
  });

  it("another filter starts from the first page again", async () => {
    h.jobs = many(150);
    await open();
    await press(buttons(/^Show all$/, host)[0]);
    expect(listed()).toHaveLength(150);
    await press(buttons(/^All$/, host)[0]);
    expect(listed()).toHaveLength(100);
  });
});

describe("on a phone", () => {
  const onAPhone = () => { window.matchMedia = ((query: string) => ({ matches: /max-width/.test(query), media: query, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia; };
  const offscreen = () => host.querySelector("[data-job-id]")!.parentElement!.hasAttribute("data-rows-offscreen");

  it("a closed machine picker is not told who paused each machine; an opened one is", async () => {
    onAPhone();
    h.pausedMachines = [{ machine_id: "m-1", machine_name: "Mill 1", paused_run_id: "run-9", job_id: "id-9", job_no: "J-9", operator_name: "Dave", paused_at: "2026-12-20T09:00:00Z", paused_by_name: "Dave" }];
    await open();
    expect(h.pickers.get("id-1")!.paused).toBe(0);
    await act(async () => { h.pickers.get("id-1")!.open(); });
    await settle();
    expect([h.pickers.get("id-1")!.paused, h.pickers.get("id-2")!.paused]).toEqual([1, 0]);
  });

  it("a job is in the page once, as a card; no table is drawn", async () => {
    onAPhone();
    h.jobs = many(3);
    await open();
    expect(listed()).toEqual(["id-1", "id-2", "id-3"]);
    expect(host.querySelector("table")).toBeNull();
    expect(offscreen()).toBe(true);
  });

  it("a tap on another filter draws a few cards first and the rest of a page in steps straight after; opening the board, a link and a wide screen start with 20", async () => {
    const sections = [{ key: "all", title: "", jobs: many(230).map((row) => rowToJob(row)) }];
    let steps: string[][] = [];
    const Rows = (props: { viewKey: string; jumpId: string | null; phone: boolean }) => {
      const { drawn, shown, total } = useDrawnRows(sections, { ...props, owner: null });
      const ids = drawn.flatMap((section) => section.jobs.map((item) => item.id));
      useInsertionEffect(() => { steps.push(ids); });
      return createElement("p", null, `${shown} of ${total}`);
    };
    host = document.createElement("div");
    root = createRoot(host);
    const show = async (viewKey: string, phone: boolean, jumpId: string | null = null) => {
      steps = [];
      await act(async () => { root!.render(createElement(Rows, { viewKey, phone, jumpId })); });
      expect(host.textContent).toBe("100 of 230");
      expect(steps.at(-1)).toEqual(sections[0].jobs.slice(0, 100).map((item) => item.id));
      return steps.map((ids) => ids.length);
    };
    expect(await show("open", true)).toEqual([20, 100]);
    expect(await show("archived", true)).toEqual([6, 20, 40, 60, 80, 100]);
    expect([...new Set(await show("all", true, "id-3"))]).toEqual([20, 40, 60, 80, 100]);
    expect(await show("archived", true, "id-61")).toEqual([100, 100]); // a page is drawn at once for the job, so one step settles it
    expect(await show("open", false)).toEqual([20, 100]);
  });

  it("a job opened over the board stops the drawing behind it, a step already begun included; closing it brings the rest", async () => {
    const sections = [{ key: "all", title: "", jobs: many(230).map((row) => rowToJob(row)) }];
    const drawnRows = () => Number(host.textContent);
    let slow: (() => void)[] = [];
    let gate: Promise<void> | null = null;
    const Rows = ({ viewKey, held }: { viewKey: string; held: boolean }) => {
      const { drawn } = useDrawnRows(sections, { viewKey, held, jumpId: null, phone: true, owner: null });
      const count = drawn.flatMap((section) => section.jobs).length;
      if (gate && count > 6) use(gate); // a step that is still being drawn
      return createElement("p", null, count);
    };
    host = document.createElement("div");
    root = createRoot(host);
    const show = async (viewKey: string, held: boolean) => { await act(async () => { root!.render(createElement(Rows, { viewKey, held })); }); };
    await show("open", false);
    expect(drawnRows()).toBe(100);
    gate = new Promise((resolve) => { slow.push(resolve); });
    await show("archived", false);
    expect(drawnRows()).toBe(6);
    await show("archived", true);
    gate = null;
    await act(async () => { for (const go of slow) go(); slow = []; });
    await settle();
    expect(drawnRows()).toBe(6);
    await show("archived", false);
    expect(drawnRows()).toBe(100);
  });

  it.each([["among the first rows", "id-11"], ["further down", "id-61"]])("a job opened just after a jump to one %s keeps that job's card when the highlight ends", async (_name, jumpId) => {
    const sections = [{ key: "all", title: "", jobs: many(230).map((row) => rowToJob(row)) }];
    let ids: string[] = [];
    const Rows = (props: { viewKey: string; jumpId: string | null; held: boolean }) => {
      ids = useDrawnRows(sections, { ...props, phone: true, owner: null }).drawn.flatMap((section) => section.jobs.map((item) => item.id));
      return null;
    };
    host = document.createElement("div");
    root = createRoot(host);
    const show = (viewKey: string, jump: string | null, held: boolean) => root!.render(createElement(Rows, { viewKey, jumpId: jump, held }));
    await act(async () => { show("open", null, false); });
    await act(async () => {
      flushSync(() => show("all", jumpId, false));
      flushSync(() => show("all", jumpId, true)); // opened before the steps are drawn
    });
    expect(ids).toContain(jumpId);
    await act(async () => { show("all", null, true); });
    expect(ids).toContain(jumpId);
    expect(ids).toHaveLength(100);
  });

  it("after a tap on another filter, Select all, the counts and the cards are those of the full list", async () => {
    onAPhone();
    const archived = "2020-01-01T09:00:00Z";
    h.jobs = many(60).map((row, i) => (i % 2 ? { ...row, stage: "complete", finished_at: archived, inspected_at: archived } : row));
    await open();
    await press(buttons(/^Archived \(30\)$/, host)[0]);
    expect(listed()).toEqual(h.jobs.filter((row) => row.finished_at).map((row) => row.id));
    await press(buttons(/^Select all 30/, host)[0]);
    expect(host.querySelector('[data-testid="selection-summary"]')?.textContent).toBe("30 selected of 30 filtered jobs.");
  });

  it.each([["a link", true], ["a related job on the board", false]])("cards have their real heights from the jump of %s on", async (_name, byLink) => {
    onAPhone();
    h.jobs = many(40);
    h.jobs[0].related_job_id = "id-35";
    if (byLink) window.history.replaceState(null, "", "/jobs?job=id-35");
    await open();
    if (!byLink) {
      expect(offscreen()).toBe(true);
      await press(buttons(/J-35/, host.querySelector('[data-job-id="id-1"]')!)[0]);
    }
    expect(host.querySelector<HTMLElement>('[data-highlighted="true"]')?.dataset.jobId).toBe("id-35");
    expect(offscreen()).toBe(false);
    if (byLink) return; // once is enough to see that it stays when the highlight ends
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 4100)); });
    expect(host.querySelector('[data-highlighted="true"]')).toBeNull();
    expect(offscreen()).toBe(false);
  }, 15_000);
});

describe("a return visit", () => {
  const done = { stage: "complete", finished_at: new Date(Date.now() - 86_400_000).toISOString(), inspected_at: new Date(Date.now() - 86_400_000).toISOString() };

  it("has the filter the person left, still marked as picked; no tick is kept", async () => {
    h.jobs = [job(1), job(2, done)];
    await open();
    await press(buttons(/^Complete \(/, host)[0]);
    await act(async () => { host.querySelector<HTMLInputElement>('input[aria-label="Select J-2"]')!.click(); });
    await leave();
    await open();
    expect(listed()).toEqual(["id-2"]);
    expect(pressed(/^Complete \(/)).toEqual(["true"]);
    expect(host.querySelector('[data-testid="selection-summary"]')?.textContent).toBe("0 selected of 1 filtered job.");
  });

  it("another person, another company and a link that names a filter all start from the usual view", async () => {
    h.jobs = [job(1), job(2, done)];
    await open();
    await press(buttons(/^Complete \(/, host)[0]);
    await leave();
    h.person = "someone-else";
    await open();
    expect(pressed(/^Open \(/)).toEqual(["true"]);
    await leave();
    h.person = "user";
    h.org = "org-b";
    setOfflineScope({ userId: "user", orgId: "org-b" });
    await open();
    expect(pressed(/^Open \(/)).toEqual(["true"]);
    await leave();
    h.org = "org-a";
    setOfflineScope({ userId: "user", orgId: "org-a" });
    window.history.replaceState(null, "", "/jobs?filter=overdue");
    await open();
    expect(pressed(/^Open \(/)).toEqual(["true"]);
  });

  it("a link that names a filter, pressed inside the app, shows all of its jobs, whoever was picked earlier", async () => {
    const late = { date_required: "2020-01-01" };
    h.jobs = [job(1, late), job(2, late)];
    const picked = { ...USUAL_VIEW, lookup: { name: "somebody else", from: "", to: "" } };
    writeKeptView("org-a:user", "jobs", "view", picked);
    await open();
    expect(listed()).toEqual([]);
    await leave();
    // The address changes only as the new page is put on the screen, after it was first drawn (as next/navigation does).
    const Arrive = () => { useInsertionEffect(() => { window.history.pushState(null, "", "/jobs?filter=overdue"); }, []); return createElement(Screen); };
    await open(Arrive);
    expect(listed()).toEqual(["id-1", "id-2"]);
    await leave();
    window.history.replaceState(null, "", "/jobs");
    await open();
    expect(listed()).toEqual([]); // the person's own choice is still theirs
  });

  it.each([["one job", "/jobs?job=id-1"], ["a filter", "/jobs?filter=overdue"]])("a change made after a link to %s keeps that change, and the rest as the person had it", async (_name, address) => {
    h.jobs = [job(1), job(2, done)];
    await open();
    await press(buttons(/^Complete \(/, host)[0]);
    await leave();
    window.history.replaceState(null, "", address);
    await open();
    expect(pressed(/^Complete \(/)).toEqual(["false"]);
    await press(buttons(/^Filters/, host)[0]);
    await press(buttons(/^Machine$/)[0]);
    expect(pressed(/^Complete \(/)).toEqual(["false"]); // still what the link shows
    await leave();
    window.history.replaceState(null, "", "/jobs");
    await open();
    expect(pressed(/^Complete \(/)).toEqual(["true"]);
    await press(buttons(/^Filters/, host)[0]);
    expect(buttons(/^Machine$/)[0].getAttribute("aria-pressed")).toBe("true");
  });

  it("a link to one job shows every job this time only", async () => {
    h.jobs = [job(1), job(2, done)];
    window.history.replaceState(null, "", "/jobs?job=id-2");
    await open();
    expect(listed()).toEqual(["id-1", "id-2"]);
    await leave();
    window.history.replaceState(null, "", "/jobs");
    await open();
    expect(listed()).toEqual(["id-1"]);
  });
});
