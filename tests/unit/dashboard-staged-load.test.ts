// @vitest-environment jsdom
/**
 * BOUNDARY (module 7, Dashboard): when each part of the dashboard starts, what is shown from the last visit, and which answers are dropped.
 * Inputs: the real hooks and the Whole floor card over loaders and reads this test answers by hand. Outputs: pass/fail.
 * Must not change: a section below the first screen starts when it is near or when the first screen has answered, even badly; figures of one company
 * are never returned for another; an answer that comes too late is dropped; a failed read never leaves old figures standing as fresh ones.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { clearDashboardCache, readDashboardCache, writeDashboardCache } from "@/lib/dashboard-cache";
import { type Loaded, useLoaded, useStartedSections, useWantedKeys } from "@/lib/dashboard/use-loaded";
import { CHART_HEIGHT, RevenueLine } from "@/components/dashboard/lazy-charts";
import { OverviewLeaks } from "@/components/overview";
import { WholeFloor } from "@/components/workshop/whole-floor";
import { leaksFrom } from "@/lib/overview";

const h = vi.hoisted(() => ({ asked: [] as string[], answers: {} as Record<string, (value: unknown) => void>, chartsFail: false }));
vi.mock("@/lib/supabase", () => {
  const wait = (name: string) => { h.asked.push(name); return new Promise((resolve) => { h.answers[name] = (data) => resolve({ data, error: null }); }); };
  const from = (table: string) => { const b: any = new Proxy({}, { get: (_t, prop) => (prop === "then" ? (done: any) => wait(table).then(done) : () => b) }); return b; };
  return { supabase: { from, rpc: wait } };
});
vi.mock("@/lib/use-user", () => ({ useUser: () => ({ profile: { organization_id: "org-a" }, activeRole: "admin" }) }));
vi.mock("@/lib/use-destinations", () => ({ useCanOpen: () => () => false }));
vi.mock("recharts", async (original) => { if (h.chartsFail) throw new Error("the file did not download"); return original<object>(); });

let host: HTMLElement;
let root: ReturnType<typeof createRoot>;
let seen: Array<{ target: { id: string }; isIntersecting: boolean }>;
let observers: Array<(entries: typeof seen) => void>;
beforeAll(() => { (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true; });
beforeEach(() => {
  clearDashboardCache();
  h.asked = []; h.answers = {}; h.chartsFail = false; observers = []; seen = [];
  (globalThis as any).IntersectionObserver = class { constructor(cb: (entries: typeof seen) => void) { observers.push(cb); } observe() {} disconnect() {} };
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers(); });
const render = (component: any, props: any = {}) => act(async () => { root.render(createElement(component, props)); });
const settle = (run: () => void) => act(async () => { run(); await Promise.resolve(); });

describe("one part of the dashboard", () => {
  const answers: Array<{ name: string; resolve: (value: number) => void; reject: (err: Error) => void }> = [];
  let part: Loaded<number>;
  const loaders = new Map<string, () => Promise<number>>();
  const loaderFor = (name: string) => { if (!loaders.has(name)) loaders.set(name, () => new Promise((resolve, reject) => { answers.push({ name, resolve, reject }); })); return loaders.get(name)!; };
  function Part({ org, scope = "figures", start = true }: { org: string; scope?: string; start?: boolean }) { part = useLoaded(loaderFor(`${org} ${scope}`), org, scope, start); return null; }
  beforeEach(() => { answers.length = 0; });

  it("waits until it may start, then loads once", async () => {
    await render(Part, { org: "a", start: false });
    expect(part).toMatchObject({ data: null, loading: true, settled: false });
    expect(answers).toHaveLength(0);
    await render(Part, { org: "a" });
    expect(answers).toHaveLength(1);
    await settle(() => answers[0].resolve(7));
    expect(part).toMatchObject({ data: 7, loading: false, updating: false, settled: true });
    expect(readDashboardCache("a", "figures")).toBe(7);
  });
  it("shows kept figures at once, marked as updating until the fresh ones are in (also before it has started)", async () => {
    writeDashboardCache("a", "figures", 5);
    await render(Part, { org: "a", start: false });
    expect(part).toMatchObject({ data: 5, loading: false, updating: true, settled: false });
    await render(Part, { org: "a" });
    expect(part).toMatchObject({ data: 5, updating: true });
    await settle(() => answers[0].resolve(6));
    expect(part).toMatchObject({ data: 6, updating: false });
  });
  it("a failed read takes the kept figures away and says so, and Retry never brings them back as an answer", async () => {
    writeDashboardCache("a", "figures", 5);
    await render(Part, { org: "a" });
    await settle(() => answers[0].reject(new Error("offline")));
    expect(part).toMatchObject({ data: null, loading: false, updating: false, settled: true });
    expect(part.error).toBeTruthy();
    await settle(() => part.retry());
    expect(part).toMatchObject({ data: null, loading: true, error: null });
    await settle(() => answers[1].resolve(8));
    expect(part).toMatchObject({ data: 8, error: null });
  });
  it("another company: its own figures or none, never the last company's, and the late answer is dropped", async () => {
    const drawn: Array<[string, number | null]> = [];
    function Both({ org }: { org: string }) { const p = useLoaded(loaderFor(`${org} both`), org, "both"); drawn.push([org, p.data]); return null; }
    await render(Both, { org: "a" });
    await settle(() => answers[0].resolve(1));
    await render(Both, { org: "b" });
    expect(drawn.filter(([org]) => org === "b").every(([, data]) => data === null)).toBe(true);
    await render(Both, { org: "c" });
    await settle(() => answers.find((x) => x.name === "b both")!.resolve(2));
    expect(drawn.filter(([org]) => org === "c").every(([, data]) => data === null)).toBe(true);
    expect(readDashboardCache("b", "both")).toBeNull();
    expect(readDashboardCache("a", "both")).toBe(1);
  });
});

describe("which sections may start", () => {
  let started: ReadonlySet<string>;
  function Sections({ settled }: { settled: boolean }) { started = useStartedSections(["money", "work"], settled); return createElement("div", null, createElement("i", { id: "money" }), createElement("i", { id: "work" })); }

  it("none at first, the one near the screen, then every one once the first screen has answered, for good", async () => {
    await render(Sections, { settled: false });
    expect([...started]).toEqual([]);
    await settle(() => observers.at(-1)!([{ target: { id: "money" }, isIntersecting: true }, { target: { id: "work" }, isIntersecting: false }]));
    expect([...started]).toEqual(["money"]);
    await render(Sections, { settled: true });
    expect([...started]).toEqual(["money", "work"]);
    await render(Sections, { settled: false });
    expect([...started]).toEqual(["money", "work"]);
  });
  it("without a way to watch the screen they start when the first screen has answered", async () => {
    delete (globalThis as any).IntersectionObserver;
    await render(Sections, { settled: false });
    expect([...started]).toEqual([]);
    await render(Sections, { settled: true });
    expect([...started]).toEqual(["money", "work"]);
  });
  it("hiding a tile of a part that has started changes nothing it asks for; showing one adds to it", async () => {
    let wanted = "";
    function Keys({ shown, on }: { shown: string[]; on: boolean }) { wanted = useWantedKeys(shown, on); return null; }
    await render(Keys, { shown: ["b", "a", "c"], on: false });
    await render(Keys, { shown: ["b", "a"], on: false });
    expect(wanted).toBe("a b");
    await render(Keys, { shown: ["b", "a"], on: true });
    await render(Keys, { shown: ["a"], on: true });
    expect(wanted).toBe("a b");
    await render(Keys, { shown: ["a", "d"], on: true });
    expect(wanted).toBe("a b d");
  });
});

describe("the Whole floor", () => {
  const text = (id: string) => host.querySelector(`[data-testid="${id}"]`)?.textContent ?? null;
  const answer = async (name: string, data: unknown) => { await vi.waitFor(() => { if (!h.answers[name]) throw new Error(`${name} not asked for yet`); }); await act(async () => { h.answers[name](data); await new Promise((resolve) => setTimeout(resolve, 0)); }); };
  const machine = [{ id: "m1", name: "Mill", active: true }];
  const run = (job_id: string) => [{ machine_id: "m1", machine_name: "Mill", job_id, job_no: "J-1", run_id: "r1", operator_id: "u1", operator_name: "Sam", stale: false, started_at: new Date(Date.now() - 3_600_000).toISOString() }];

  it("asks for nothing until it may start", async () => {
    await render(WholeFloor, { start: false });
    expect(h.asked).toEqual([]);
    expect(host.textContent).toContain("Loading…");
  });
  it("shows the machines before the clocked-in count is in, which stays a dash until then, never 0", async () => {
    await render(WholeFloor);
    expect(h.asked).toContain("attendance_events");
    for (const [name, data] of [["machines", machine], ["machines_in_use", []], ["paused_machines", []], ["bench_runs_state", []], ["machine_bookings", []]] as const) await answer(name, data);
    expect(host.querySelectorAll('[data-testid="floor-row"]').length).toBe(1);
    expect(text("floor-clocked-in")).toBe("—");
    await answer("attendance_events", []);
    await answer("time_settings", []);
    expect(text("floor-clocked-in")).toBe("0");
  });
  it("shows a running job before its parts are counted, and never says 0 of them meanwhile", async () => {
    await render(WholeFloor);
    for (const [name, data] of [["machines", machine], ["machines_in_use", run("j1")], ["paused_machines", []], ["bench_runs_state", []], ["machine_bookings", []]] as const) await answer(name, data);
    await answer("jobs", [{ id: "j1", job_no: "J-1", customer: "Sample Works", description: null, date_required: null, due_date: null, status: null, finished_at: null, quantity_required: 50 }]);
    expect(host.textContent).toContain("J-1");
    expect(h.asked).toContain("job_parts_done");
    expect(text("floor-parts")).toBeNull();
    await answer("job_parts_done", [{ job_id: "j1", parts_done: 12 }]);
    expect(text("floor-parts")).toContain("12 of 50 parts");
  });
  it("an older read that answers after a newer one is dropped", async () => {
    await render(WholeFloor);
    const older = { ...h.answers };
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    for (const [name, data] of [["machines", machine], ["machines_in_use", []], ["paused_machines", []], ["bench_runs_state", []], ["machine_bookings", []]] as const) await answer(name, data);
    await act(async () => { for (const name of ["machines", "machines_in_use", "paused_machines", "bench_runs_state", "machine_bookings"]) older[name]([]); await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(host.querySelectorAll('[data-testid="floor-row"]').length).toBe(1);
  });
});

describe("nothing moves when a part arrives", () => {
  it("a leak tile keeps the room for its two lower lines while it loads", async () => {
    await render(OverviewLeaks, { leaks: leaksFrom(null, { rfqsToQuote: null, overdueOwed: null, money: String }) });
    const tile = host.querySelector('[data-testid="leak-jobs-late"]')!;
    expect(tile.children).toHaveLength(4);
    expect([...tile.children].slice(2).every((line) => line.className.includes("min-h-[1.5em]"))).toBe(true);
  });
  it("a chart keeps its own height while its code is on its way, and says so in that room if it never comes", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    h.chartsFail = true;
    act(() => { root.render(createElement(RevenueLine, { data: [] })); });
    expect((host.firstElementChild as HTMLElement).className).toContain(CHART_HEIGHT.RevenueLine);
    await vi.waitFor(async () => { await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); }); expect(host.textContent).toBe("Couldn't load this."); }, { timeout: 5_000 });
    expect((host.firstElementChild as HTMLElement).className).toContain(CHART_HEIGHT.RevenueLine);
    quiet.mockRestore();
  });
  it("the page itself never brings the charts library with it, in any view", async () => {
    const { readFileSync } = await import("node:fs");
    for (const file of ["app/(dashboard)/dashboard/page.tsx", "components/overview.tsx", "components/team-week.tsx", "components/dashboard-panels.tsx", "components/dashboard/attention-list.tsx", "components/workshop/whole-floor.tsx"])
      expect(readFileSync(file, "utf8"), file).not.toMatch(/from "(recharts|@\/components\/dashboard-charts)"/);
    expect(readFileSync("components/dashboard/lazy-charts.tsx", "utf8")).not.toMatch(/^import .*dashboard-charts/m);
  });
  it("each height is the one the chart itself is drawn at", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync("components/dashboard-charts.tsx", "utf8");
    for (const [name, height] of Object.entries(CHART_HEIGHT)) {
      const fn = source.slice(source.indexOf(`export function ${name}(`));
      expect(/<div className="(h-\d+)"/.exec(fn)?.[1], name).toBe(height);
    }
  });
});
