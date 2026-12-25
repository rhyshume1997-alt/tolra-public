// @vitest-environment jsdom
/**
 * BOUNDARY (module 2, Jobs): the real Job Board page on a small in-memory database, for how it loads and draws: what is read when, how many
 * rows are on the screen, which rows are drawn again, and what is kept for a return visit.
 * Must not be changed: counts, Select all and the ticks always cover every listed job; what has not been read never shows as nothing.
 */
import { act, createElement, type ComponentType, useInsertionEffect } from "react";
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

vi.mock("@/components/machine-picker", async () => {
  const { createElement: element } = await import("react");
  return { MachinePicker: ({ jobId }: { jobId: string }) => { h.drawn.set(jobId, (h.drawn.get(jobId) ?? 0) + 1); return element("i", { "data-picker": jobId }); } };
});

vi.mock("@/components/job-problems", async (original) => ({
  ...(await original<typeof import("@/components/job-problems")>()),
  ProblemTag: ({ jobId }: { jobId: string }) => { h.rows.set(jobId, (h.rows.get(jobId) ?? 0) + 1); return null; },
}));

import Screen from "@/app/(dashboard)/jobs/page";
import { rowToJob } from "@/lib/jobs/row-to-job";
import { useDrawnRows } from "@/lib/jobs/use-drawn-rows";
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
  Object.assign(h, { person: "user", holdLive: false, heldLive: [], holdFiles: false, heldFiles: [], files: [], exported: [], running: [], inspectionsFail: false, drawn: new Map(), rows: new Map(), org: "org-a", name: "Sam", jobs: [job(1), job(2)], calls: [], holdJobs: false, heldJobs: [], holdFinish: false, heldFinish: [], server: "up", synced: null });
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

  it("a job is in the page once, as a card; no table is drawn", async () => {
    onAPhone();
    h.jobs = many(3);
    await open();
    expect(listed()).toEqual(["id-1", "id-2", "id-3"]);
    expect(host.querySelector("table")).toBeNull();
    expect(offscreen()).toBe(true);
  });

  it("a tap on another filter draws a few cards first and a page of them straight after; opening the board, a link and a wide screen start with 20", async () => {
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
    expect(await show("archived", true)).toEqual([6, 100]);
    expect(await show("all", true, "id-3")).toEqual([20, 100]);
    expect(await show("open", false)).toEqual([20, 100]);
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
