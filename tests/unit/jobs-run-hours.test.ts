// @vitest-environment jsdom
/**
 * BOUNDARY (module 2, Job Board): when the hours behind a running job's "left" are read again (lib/jobs/use-run-hours), on a small fake server.
 * Must not be changed: hours changed on the schedule are there when the person comes back, and one failed read doesn't leave them out for long.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ hours: 4, fail: false, reads: 0 }));
vi.mock("@/lib/supabase", () => ({
  isSupabaseConfigured: true,
  supabase: { from: () => ({ select: () => ({ in: async () => {
    h.reads += 1;
    return h.fail ? { data: null, error: { message: "Failed to fetch" } } : { data: [{ id: "b-1", estimated_hours: h.hours, hours_done: 0, status: "running" }], error: null };
  } }) }) },
}));

import { RETURN_GAP_MS, RUN_HOURS_RETRY_MS, runTimers, useRunHours } from "@/lib/jobs/use-run-hours";
import type { InUseRow } from "@/lib/machine-runs";

const HOUR = 3_600_000;
const START = new Date("2026-12-22T08:00:00Z").getTime();
const runs = [{ run_id: "r-1", machine_id: "m-1", machine_name: "Mill", job_id: "j-1", booking_id: "b-1", started_at: new Date(START).toISOString() }] as unknown as InUseRow[];
let board: ReturnType<typeof useRunHours>;
function Board() { board = useRunHours(runs, true); return null; }
let root: Root;
const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const comeBack = async () => { await act(async () => { board.onReturn(); }); await pass(0); };
const said = () => runTimers(runs, undefined, board, new Date());
const show = (state: "visible" | "hidden") => Object.defineProperty(document, "visibilityState", { configurable: true, value: state });

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.useFakeTimers();
  vi.setSystemTime(START);
  Object.assign(h, { hours: 4, fail: false, reads: 0 });
  root = createRoot(document.createElement("div"));
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  Reflect.deleteProperty(document, "visibilityState");
  vi.useRealTimers();
});
const open = async () => { await act(async () => { root.render(createElement(Board)); }); await pass(0); };

describe("the hours a running job works against", () => {
  it("an estimate changed while the tab was away is there on the return, not five minutes later", async () => {
    await open();
    show("hidden");
    await pass(3 * HOUR);
    expect(h.reads).toBe(1);
    h.hours = 8;
    show("visible");
    await comeBack();
    expect(said()).toContain("5:00 left");
    expect(h.reads).toBe(2);
  });

  it("back again seconds after a read: asked once more when that read is RETURN_GAP_MS old, however often the tab changed", async () => {
    await open();
    h.hours = 8;
    await pass(1000);
    await comeBack();
    await comeBack();
    expect(h.reads).toBe(1);
    await pass(RETURN_GAP_MS);
    expect(h.reads).toBe(2);
    expect(said()).toContain("8:00 left");
  });

  it("a read that failed is tried again within a minute, and only on a tab that is looked at", async () => {
    h.fail = true;
    await open();
    expect(said()).not.toContain("left");
    await pass(RUN_HOURS_RETRY_MS);
    expect(h.reads).toBe(2);
    show("hidden");
    await pass(RUN_HOURS_RETRY_MS * 2);
    expect(h.reads).toBe(2);
    show("visible");
    h.fail = false;
    await comeBack();
    expect(said()).toContain("left");
    await pass(RUN_HOURS_RETRY_MS);
    expect(h.reads).toBe(3); // answered: nothing more to try
  });
});
