// @vitest-environment jsdom
/**
 * BOUNDARY (module 2, Jobs): the Job Board's small parts on their own: its named columns, the rows it keeps, a page of rows, the run hours in
 * words, what a row says about its runs, and a dialog fetched when it is opened.
 */
import { readFileSync } from "node:fs";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

const toasts = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock("sonner", () => ({ toast: toasts }));

import { dialogOnDemand, NOT_FETCHED } from "@/components/ui/on-demand";
import { JOB_BOARD_COLUMNS, fetchBoardJobRows, keepSameJobs } from "@/lib/jobs/board-rows";
import { type PlaySources, jobPlay, playReader } from "@/lib/jobs/board-play";
import { keepEqual } from "@/lib/jobs/keep-equal";
import { rowToJob } from "@/lib/jobs/row-to-job";
import { drawnSections, rowOf } from "@/lib/jobs/use-drawn-rows";
import { runTimers } from "@/lib/jobs/use-run-hours";
import type { InUseRow } from "@/lib/machine-runs";

const job = (n: number, extra: Record<string, unknown> = {}) => rowToJob({ id: `id-${n}`, job_no: `J-${n}`, customer: "Acme", stage: "machining", drawings: ["a.pdf"], started_at: "2026-12-10T09:00:00Z", date_required: "2099-02-01", ...extra });

describe("the board's columns", () => {
  const client = (answer: (columns: string) => { data: Record<string, unknown>[] | null; error: unknown }) => {
    const asked: string[] = [];
    const from = () => {
      let columns = "";
      const chain: Record<string, unknown> = { order: () => chain, range: () => Promise.resolve(answer(columns)) };
      chain.select = (text: string) => { columns = text; asked.push(text); return chain; };
      return chain;
    };
    return { asked, db: { from } as unknown as Parameters<typeof fetchBoardJobRows>[0] };
  };

  it("name every column a job is made from, and no money", () => {
    const source = readFileSync("lib/jobs/row-to-job.ts", "utf8");
    const body = source.slice(source.indexOf("export function rowToJob"), source.indexOf("\n}", source.indexOf("export function rowToJob")));
    // Never columns of `jobs`: older shapes of a row that rowToJob still accepts.
    const notColumns = ["reference", "customer_name", "customer_id"];
    const used = [...new Set([...body.matchAll(/\brow\.([a-z_]+)/g)].map((match) => match[1]))].filter((name) => !notColumns.includes(name));
    expect(used.length).toBeGreaterThan(10);
    const listed = JOB_BOARD_COLUMNS.split(", ");
    for (const column of used) expect(listed, column).toContain(column);
    for (const column of listed) expect(column).not.toMatch(/price|cost|value|rate|total/);
  });
  it("fall back to every column only when the database lacks one", async () => {
    const old = client((columns) => (columns === "*" ? { data: [{ id: "id-1" }], error: null } : { data: null, error: { code: "42703", message: "column jobs.is_internal does not exist" } }));
    expect((await fetchBoardJobRows(old.db)).rows).toEqual([{ id: "id-1" }]);
    expect(old.asked).toEqual([JOB_BOARD_COLUMNS, "*"]);
    const down = client(() => ({ data: null, error: { code: "57014", message: "canceling statement due to statement timeout" } }));
    await expect(fetchBoardJobRows(down.db)).rejects.toMatchObject({ code: "57014" });
    expect(down.asked).toEqual([JOB_BOARD_COLUMNS]);
  });
});

describe("rows that did not change", () => {
  it("keep their object; a changed, new or moved job is the fresh one", () => {
    const before = [job(1), job(2)];
    expect(keepSameJobs(before, [job(1), job(2)])).toBe(before);
    const after = keepSameJobs(before, [job(2), job(1, { drawings: ["b.pdf"] }), job(3)]);
    expect(after[0]).toBe(before[1]);
    expect(after[1]).not.toBe(before[0]);
    expect(after[1].drawings).toEqual(["b.pdf"]);
    expect(after.map((item) => item.id)).toEqual(["id-2", "id-1", "id-3"]);
    const cleared = keepSameJobs([job(1, { finished_at: "2026-12-20T10:00:00Z" })], [job(1)]);
    expect(cleared[0].finished_at).toBeFalsy();
  });
  it("a list read again is kept only when it is the same", () => {
    const held = [{ a: 1 }];
    expect(keepEqual([{ a: 1 }])(held)).toBe(held);
    expect(keepEqual([{ a: 2 }])(held)).toEqual([{ a: 2 }]);
  });
});

describe("a page of rows", () => {
  const sections = [{ key: "m1", title: "Mill 1", jobs: [job(1), job(2), job(3)] }, { key: "m2", title: "Lathe 1", jobs: [job(3), job(4)] }];
  it("is cut across the sections in screen order", () => {
    expect(drawnSections(sections, 4).map((section) => [section.key, section.jobs.map((item) => item.id)])).toEqual([["m1", ["id-1", "id-2", "id-3"]], ["m2", ["id-3"]]]);
    expect(drawnSections(sections, 3).map((section) => section.key)).toEqual(["m1"]);
    expect(rowOf(sections, "id-4")).toBe(4);
    expect(rowOf(sections, "gone")).toBe(-1);
  });
});

const run = (extra: Partial<InUseRow> = {}): InUseRow => ({ run_id: "r1", machine_id: "m1", machine_name: "Mill 1", job_id: "id-1", job_no: "J-1", booking_id: "b1", operator_id: "dave", operator_name: "Dave", started_at: "2026-12-24T09:00:00Z", stale: false, ...extra });
const sources = (extra: Partial<PlaySources> = {}): PlaySources => ({
  byJob: new Map(), byMachine: new Map(), benchByJob: new Map(), runFacts: new Map(), pending: [], people: {}, machineName: (id) => ({ m1: "Mill 1", m2: "Lathe 1" })[id] ?? id, planned: new Map(), picks: new Map(), ...extra,
});

describe("what a row says about its runs", () => {
  it("running shows Pause; an outsourced job or a viewer gets the words and no button", () => {
    const on = sources({ byJob: new Map([["id-1", [run()]]]), byMachine: new Map([["m1", run()]]) });
    expect(jobPlay(job(1), on, true)).toMatchObject({ state: { button: "pause" }, paused: false });
    expect(jobPlay(job(1), on, false).state).toEqual({ ...jobPlay(job(1), on, true).state, button: null });
  });
  it("Play starts on the ticked machines, else the free planned ones; all of them busy is said", () => {
    const chip = (machine_id: string) => ({ machine_id, name: machine_id, hours: 1, booked: false }) as never;
    const planned = new Map([["id-1", [chip("m1"), chip("m2")]]]);
    const busy = new Map([["m1", run({ job_id: "id-9" })]]);
    expect(jobPlay(job(1), sources({ planned, byMachine: busy }), true)).toMatchObject({ pick: { machines: ["m2"] }, allPlannedBusy: false });
    expect(jobPlay(job(1), sources({ planned, byMachine: new Map([...busy, ["m2", run({ machine_id: "m2", job_id: "id-8" })]]) }), true).allPlannedBusy).toBe(true);
    expect(jobPlay(job(1), sources({ planned, picks: new Map([["id-1", { machines: ["m1"], bench: false }]]) }), true).pick).toEqual({ machines: ["m1"], bench: false });
  });
  it("the same answer is the same object, for as long as it is the same", () => {
    const last = new Map();
    const one = job(1);
    const first = playReader(sources(), () => true, last)(one);
    expect(playReader(sources({ byMachine: new Map([["m1", run({ job_id: "id-9" })]]) }), () => true, last)(one)).toBe(first);
    expect(playReader(sources({ byJob: new Map([["id-1", [run()]]]) }), () => true, last)(one)).not.toBe(first);
  });
});

describe("the run's time in words", () => {
  const now = new Date("2026-12-24T10:20:00Z");
  it("is one line a machine; with the hours not read it is the elapsed time alone", () => {
    const alone = runTimers([run(), run({ run_id: "r2", machine_id: "m2", machine_name: "Lathe 1" })], undefined, { bookings: null, plan: null }, now).split("\n");
    expect(alone).toEqual(["Mill 1: running for 1:20", "Lathe 1: running for 1:20"]);
    expect(runTimers(undefined, undefined, { bookings: null, plan: null }, now)).toBe("");
  });
  it("an open bench run has its own", () => {
    const bench = { job_id: "id-1", run_id: "b", is_open: true, started_at: "2026-12-24T10:00:00Z", ended_at: null, end_reason: null, operator_id: null, operator_name: null, on_machine: false, state: "on_bench" } as const;
    expect(runTimers([], bench, { bookings: null, plan: null }, now)).toBe("Bench: running for 0:20");
    expect(runTimers([], { ...bench, is_open: false }, { bookings: null, plan: null }, now)).toBe("");
  });
});

describe("a dialog fetched when it is opened", () => {
  beforeEach(() => { Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true }); toasts.error.mockClear(); });
  type Props = { open: boolean; onClose: () => void };
  const Body = ({ open }: Props) => createElement("p", null, open ? "open" : "closed");
  const mount = (Dialog: React.ComponentType<Props>) => {
    const host = document.createElement("div");
    const root = createRoot(host);
    return { host, show: (props: Props) => act(async () => { root.render(createElement(Dialog, props)); }) };
  };

  it("is not fetched until then, and stays once opened", async () => {
    const load = vi.fn(async () => Body);
    const { host, show } = mount(dialogOnDemand<Props>(load, (props) => props.open));
    await show({ open: false, onClose: () => undefined });
    expect(load).not.toHaveBeenCalled();
    await show({ open: true, onClose: () => undefined });
    expect(host.textContent).toBe("open");
    await show({ open: false, onClose: () => undefined });
    expect(host.textContent).toBe("closed");
    expect(load).toHaveBeenCalledTimes(1);
  });
  it("that can't be fetched says so and closes; the next press tries again", async () => {
    const load = vi.fn<() => Promise<typeof Body>>().mockRejectedValueOnce(new Error("Loading chunk failed")).mockResolvedValue(Body);
    const { host, show } = mount(dialogOnDemand<Props>(load, (props) => props.open));
    const onClose = vi.fn();
    await show({ open: true, onClose });
    expect(toasts.error).toHaveBeenCalledWith(NOT_FETCHED);
    expect(onClose).toHaveBeenCalledTimes(1);
    await show({ open: false, onClose });
    await show({ open: true, onClose });
    expect(host.textContent).toBe("open");
  });
  it("the dialogs that work with no signal are not among them", () => {
    const listed = readFileSync("components/jobs/job-board-online-dialogs.tsx", "utf8");
    const page = readFileSync("app/(dashboard)/jobs/page.tsx", "utf8");
    for (const file of ["inspection-dialog", "rework-dialog", "job-worksheet-form", "job-machines-dialog", "job-photos", "job-problems", "paused-machine-dialog", "new-job-dialog"]) {
      expect(listed, file).not.toContain(file);
      expect(page, file).toContain(`from "@/components/${file}"`);
    }
  });
});
