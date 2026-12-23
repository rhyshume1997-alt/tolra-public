// @vitest-environment jsdom
/**
 * BOUNDARY (module 2, Jobs): ticking and bulk Archive / Restore on the real Job Board page, on a small in-memory database.
 * Pins: Shift-click ticks the rows between, in the order on screen, in the table, the list, the cards and grouped by machine; only ticked
 * jobs still in the filtered list that have passed inspection are ever archived; the rest are left out and said so; failed ones stay ticked;
 * a role that can't archive one job can't archive many; no bulk Start. No network, made-up names only.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;

const h = vi.hoisted(() => ({
  role: "office",
  jobs: [] as Record<string, unknown>[],
  states: [] as { record_id: string; state: string }[],
  machines: [] as [job: string, machine: string][],
  saved: [] as string[],
  refuse: new Set<string>(),
  archiveFails: false,
}));

vi.mock("@/lib/supabase", () => {
  const query = (answer: (range: [number, number] | null) => unknown) => {
    let range: [number, number] | null = null;
    const chain: unknown = new Proxy({}, {
      get(_target, key) {
        if (key === "then") return (ok: (value: unknown) => unknown, bad: (reason: unknown) => unknown) => Promise.resolve(answer(range)).then(ok, bad);
        if (key === "range") return (from: number, to: number) => { range = [from, to]; return chain; };
        return () => chain;
      },
    });
    return chain;
  };
  const rows = (table: string): Row[] => {
    if (table === "jobs") return h.jobs;
    if (table === "record_archive_state") return h.states;
    if (table === "machines") return ["m-1", "m-2"].map((id) => ({ id, name: `Mill ${id.slice(2)}`, active: true }));
    if (table === "job_machines") return h.machines.map(([job_id, machine_id]) => ({ job_id, machine_id, estimated_hours: 1, booking_id: null, position: 0, machines: { name: `Mill ${machine_id.slice(2)}` } }));
    return [];
  };
  return {
    isSupabaseConfigured: true,
    supabase: {
      from: (table: string) => query((range) => (table === "record_archive_state" && h.archiveFails ? { data: null, error: { message: "no answer" } } : { data: rows(table).slice(range?.[0] ?? 0, (range?.[1] ?? 999) + 1), error: null })),
      rpc: (name: string, args: Row = {}) => query(() => {
        if (name !== "set_archive_state") return { data: [], error: null };
        if (h.refuse.has(String(args.p_id))) return { data: null, error: { message: "statement broke", code: "XX000" } };
        h.saved.push(`${args.p_table} ${args.p_id} ${args.p_state}`);
        return { data: null, error: null };
      }),
      auth: { getSession: async () => ({ data: { session: null }, error: null }), getUser: async () => ({ data: { user: null }, error: null }) },
    },
  };
});
vi.mock("next/navigation", () => ({ useRouter: () => ({ push() {}, replace() {}, refresh() {} }), useSearchParams: () => new URLSearchParams(), usePathname: () => "/jobs" }));
vi.mock("@/lib/use-user", () => {
  const people = new Map<string, unknown>();
  const useUser = () => {
    const role = h.role;
    if (!people.has(role)) {
      people.set(role, {
        user: { id: "user" }, profile: { id: "user", role, organization_id: "org-a", full_name: "Sam" }, activeRole: role, hiddenSections: [], session: null,
        loading: false, hasRole: (asked: string) => asked === role, hasAnyRole: (roles: string[]) => roles.includes(role),
      });
    }
    return people.get(role);
  };
  return { useUser, useMaybeUser: useUser };
});
vi.mock("@/lib/audit", async (original) => ({ ...(await original<typeof import("@/lib/audit")>()), auditEvent: async () => undefined }));

import Screen from "@/app/(dashboard)/jobs/page";
import { leftOutJobsNote } from "@/components/jobs/archive-selected-jobs";
import { clearArchiveCache } from "@/lib/archive";
import { clearJobsBoardCache } from "@/lib/jobs/board-cache";
import { boardRows, tickBoardRows } from "@/lib/jobs/use-board-selection";
import { setOfflineScope } from "@/lib/offline/scope";
import { memoryBackend, setOfflineBackend } from "@/lib/offline/store";
import { withTicks } from "@/lib/use-range-select";

const job = (n: number, extra: Row = {}): Row => ({ id: `id-${n}`, job_no: `J-${n}`, customer: "Acme Example", description: `Part ${n}`, stage: "machining", started_at: "2026-12-10T09:00:00Z", finished_at: null, inspected_at: null, date_required: "2099-02-01", ...extra });
const yesterday = () => new Date(Date.now() - 86_400_000).toISOString();
const passed = (n: number) => job(n, { stage: "complete", finished_at: yesterday(), inspected_at: yesterday() });

let root: Root | null = null;
let host: HTMLElement;
const settle = () => act(async () => { for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setTimeout(resolve, 0)); });
const open = async () => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root!.render(createElement(Screen)); });
  await settle();
};
const boxes = () => [...host.querySelectorAll<HTMLInputElement>('input[aria-label^="Select J-"]')];
const box = (n: number, copy = 0) => boxes().filter((entry) => entry.getAttribute("aria-label") === `Select J-${n}`)[copy];
const tick = async (entry: HTMLInputElement, shiftKey = false) => { await act(async () => { entry.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1, shiftKey })); }); };
const ticked = () => [...new Set(boxes().filter((entry) => entry.checked).map((entry) => entry.getAttribute("aria-label")!.slice(7)))];
const button = (words: RegExp, within: ParentNode = document) => [...within.querySelectorAll("button")].find((entry) => words.test(entry.textContent!.trim()));
const press = async (words: RegExp, within?: ParentNode) => {
  const found = button(words, within);
  if (!found || found.disabled) throw new Error(`Can't be pressed: ${words}`);
  await act(async () => { found.click(); });
  await settle();
};
const bar = () => host.querySelector<HTMLElement>('[data-testid="selection-bar"]')!;
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
  Object.assign(h, { role: "office", jobs: [1, 2, 3, 4, 5].map((n) => job(n)), states: [], machines: [], saved: [], refuse: new Set(), archiveFails: false });
  window.matchMedia = ((query: string) => ({ matches: /min-width/.test(query), media: query, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  Element.prototype.scrollIntoView = () => undefined;
  window.localStorage.clear();
  window.history.replaceState(null, "", "/jobs");
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  setOfflineBackend(memoryBackend(new Map()));
  setOfflineScope({ userId: "user", orgId: "org-a" });
  clearJobsBoardCache();
  clearArchiveCache();
});
afterEach(async () => {
  await act(async () => { root?.unmount(); });
  root = null;
  document.body.innerHTML = "";
  setOfflineScope(null);
  setOfflineBackend(null);
  vi.restoreAllMocks();
});

describe("Shift-click on the Job Board", () => {
  it.each([["List", "table"], ["Table", "table"], ["Cards", '[data-testid="job-card"]']])("ticks and unticks every row between, in the %s view", async (view, marker) => {
    await open();
    await press(new RegExp(`^${view}$`));
    expect(host.querySelector(marker)).not.toBeNull();
    await tick(box(2));
    expect(ticked()).toEqual(["J-2"]);
    await tick(box(4), true);
    expect(ticked()).toEqual(["J-2", "J-3", "J-4"]);
    await tick(box(3), true); // already ticked, so it unticks from the same start
    expect(ticked()).toEqual(["J-4"]);
  });

  it("after Clear selection the next Shift-click is a plain one", async () => {
    await open();
    await tick(box(1));
    await press(/^Clear selection$/);
    await tick(box(4), true);
    expect(ticked()).toEqual(["J-4"]);
  });

  it("grouped by machine, ranges run between the rows clicked, also for a job that stands under two machines", async () => {
    h.jobs = [job(1), job(2), job(3)];
    h.machines = [["id-1", "m-1"], ["id-2", "m-1"], ["id-3", "m-2"], ["id-1", "m-2"]];
    await open();
    if (!button(/^Machine$/)) await press(/^Filters/);
    await press(/^Machine$/);
    expect(boxes().map((entry) => entry.getAttribute("aria-label")!.slice(7))).toEqual(["J-1", "J-2", "J-1", "J-3"]);
    await tick(box(3));
    await tick(box(1, 1), true);
    expect(ticked().sort()).toEqual(["J-1", "J-3"]);
    expect(box(1, 0).checked).toBe(true);
    await tick(box(1, 0));
    expect(ticked()).toEqual(["J-3"]);
  });

  it("the header box still ticks and unticks every filtered job, and there is one Select all button", async () => {
    await open();
    const all = host.querySelector<HTMLInputElement>('input[aria-label="Select all 5 filtered jobs"]')!;
    await tick(all);
    expect(ticked()).toHaveLength(5);
    await tick(all);
    expect(ticked()).toEqual([]);
    expect(button(/^Select this page/)).toBeUndefined();
    expect(button(/^Select all 5 filtered$/)).toBeDefined();
  });

  it("has no note under the count for more than 20 ticks: every job is on the board, and the sticky bar stays short on a phone", async () => {
    h.jobs = Array.from({ length: 21 }, (_, i) => job(i + 1));
    await open();
    await press(/^Select all 21 filtered$/);
    expect(bar().textContent).toContain("21 selected of 21 filtered jobs.");
    expect(bar().querySelector('[data-testid="bulk-note"]')).toBeNull();
  });
});

describe("Archive selected on the Job Board", () => {
  it("archives only the ticked jobs that passed inspection, and the dialog says the others are left out", async () => {
    h.jobs = [passed(1), job(2), passed(3), job(4, { finished_at: yesterday() })];
    await open();
    await press(/^All$/);
    for (const n of [1, 2, 4]) await tick(box(n));
    await press(/^Archive selected \(1\)$/, bar());
    expect(h.saved).toEqual([]);
    expect(dialog()!.textContent).toContain("Archive 1 job?");
    expect(dialog()!.textContent).toContain("2 ticked jobs haven't passed inspection, so they can't be archived or restored.");
    expect(dialog()!.querySelector('[data-testid="archive-labels"]')!.textContent).toBe("J-1");
    await press(/^Archive 1 job$/, dialog()!);
    expect(h.saved).toEqual(["jobs id-1 archived"]);
    expect(ticked()).toEqual(["J-2", "J-4"]);
    expect(button(/^Archived \(1\)$/)).toBeDefined();
  });

  it("is off, with the reason beside it, when no ticked job has passed inspection, even one archived by hand before it was reopened", async () => {
    h.states = [{ record_id: "id-1", state: "archived" }];
    await open();
    expect(button(/^Archive selected$/, bar())!.disabled).toBe(true);
    await press(/^All$/);
    await tick(box(1));
    expect(button(/^Archive selected$/, bar())!.disabled).toBe(true);
    expect(button(/^Restore selected/, bar())).toBeUndefined();
    expect(bar().textContent).toContain("1 ticked job hasn't passed inspection, so it can't be archived or restored.");
  });

  it("can't be used when the archive settings couldn't be read", async () => {
    h.jobs = [passed(1)];
    h.archiveFails = true;
    await open();
    await press(/^Complete \(1\)$/);
    await tick(box(1));
    expect(button(/^Archive selected \(1\)$/, bar())!.disabled).toBe(true);
  });

  it("keeps a failed job ticked and names it", async () => {
    h.jobs = [passed(1), passed(2), passed(3)];
    h.refuse = new Set(["id-2"]);
    await open();
    await press(/^Complete \(3\)$/);
    await press(/^Select all 3 filtered$/);
    await press(/^Archive selected \(3\)$/, bar());
    await press(/^Archive 3 jobs$/, dialog()!);
    expect(h.saved).toEqual(["jobs id-1 archived", "jobs id-3 archived"]);
    expect(dialog()!.querySelector('[data-testid="archive-failed"]')!.textContent).toContain("Not archived: J-2.");
    expect(ticked()).toEqual(["J-2"]);
  });

  it("never archives a ticked job that a filter has since hidden", async () => {
    h.jobs = [passed(1), passed(2), job(3)];
    await open();
    await press(/^All$/);
    await tick(box(1));
    await tick(box(3));
    await press(/^Open \(1\)$/);
    expect(ticked()).toEqual(["J-3"]);
    expect(button(/^Archive selected$/, bar())!.disabled).toBe(true);
    await press(/^All$/);
    expect(ticked()).toEqual(["J-3"]);
  });

  it("restores jobs: back to the age rule, or kept out of the archive when the age rule would put them back", async () => {
    h.jobs = [passed(1), { ...passed(2), inspected_at: "2020-01-02T09:00:00Z", finished_at: "2020-01-01T09:00:00Z" }];
    h.states = [{ record_id: "id-1", state: "archived" }];
    await open();
    await press(/^Archived \(2\)$/);
    await press(/^Select all 2 filtered$/);
    await press(/^Restore selected \(2\)$/, bar());
    await press(/^Restore 2 jobs$/, dialog()!);
    expect(h.saved).toEqual(["jobs id-1 auto", "jobs id-2 active"]);
    expect(button(/^Complete \(2\)$/)).toBeDefined();
  });

  it.each(["workshop", "viewer"])("%s gets no bulk Archive or Restore", async (role) => {
    h.role = role;
    h.jobs = [passed(1)];
    await open();
    await press(/^Complete \(1\)$/);
    await tick(box(1));
    expect(button(/^(Archive|Restore)/, bar())).toBeUndefined();
    expect(bar().textContent).not.toContain("archived");
  });

  it("still has no bulk Start", async () => {
    await open();
    await tick(box(1));
    expect(button(/^Start/, bar())).toBeUndefined();
    expect(button(/^Finish Selected \(1\)$/, bar())!.disabled).toBe(false);
  });
});

describe("the helpers", () => {
  it("a change of rows is put on the job ids, each once, leaving other ticks alone", () => {
    const rows = boardRows([{ key: "a", jobs: [{ id: "1" }, { id: "2" }] }, { key: "b", jobs: [{ id: "1" }] }]);
    expect(rows.map((row) => row.key)).toEqual(["a-1", "a-2", "b-1"]);
    expect(tickBoardRows(rows, ["9"], (keys) => withTicks(keys, ["a-1", "b-1"], true))).toEqual(["9", "1"]);
    expect(tickBoardRows(rows, ["9", "1", "2"], (keys) => withTicks(keys, ["b-1"], false))).toEqual(["9", "2"]);
  });

  it("says nothing when no job is left out", () => { expect(leftOutJobsNote(0)).toBeUndefined(); });
});
