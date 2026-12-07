/**
 * The Book job box's hours prefill (lib/costing/use-costing-hours-prefill.ts) and its wiring on the Machine Schedule page.
 * Proves: with the company switch book-from-costing:on OFF, picking a job never touches the box (a typed or earlier figure stays), nothing is read
 * from the database and the box takes half hours as before (step 0.5); with it ON a job without hours of its own clears the last figure unless the
 * person typed one, then starts from the quote's costing, but only if the box is still empty. No network: react, the switch and the readers are faked.
 * Must not change: the switch-off behaviour (hard rule: off means exactly as before).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ on: false, read: vi.fn(async () => new Map<string, number>([["q1", 3]])), has197: vi.fn(async () => true) }));
vi.mock("react", () => ({ useRef: (v: unknown) => ({ current: v }), useState: (v: unknown) => [v, () => undefined] }));
vi.mock("@/lib/use-company-ui-switch", () => ({ useCompanyUiSwitch: () => h.on }));
vi.mock("@/lib/supabase", () => ({ supabase: {} }));
vi.mock("@/lib/db-features", () => ({ databaseHas197: h.has197 }));
vi.mock("@/lib/costing/booking-hours", () => ({ costingHoursByQuote: h.read }));

import { useCostingHoursPrefill } from "@/lib/costing/use-costing-hours-prefill";

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
/** A box whose hours we can watch: setHours takes a value or an updater, as React's does. */
function useBox(initial: string) {
  const state = { value: initial, sets: 0 };
  const setHours = (next: string | ((current: string) => string)) => { state.sets += 1; state.value = typeof next === "function" ? next(state.value) : next; };
  return { state, hook: useCostingHoursPrefill(setHours as never) };
}
const job = { id: "j1", estimatedHours: null, quoteId: "q1" };

describe("the hours prefill with the switch OFF behaves exactly as before", () => {
  beforeEach(() => { h.on = false; h.read.mockClear(); h.has197.mockClear(); });

  it("picking a job without worksheet hours keeps what is in the box and reads nothing", async () => {
    const { state, hook } = useBox("4");
    hook.picked(job, "j1");
    await tick();
    expect(state.value).toBe("4");
    expect(state.sets).toBe(0);
    expect(h.has197).not.toHaveBeenCalled();
    expect(h.read).not.toHaveBeenCalled();
  });
  it("a typed figure stays too, and the box still takes half hours (step 0.5)", () => {
    const { state, hook } = useBox("");
    hook.edited();
    state.value = "2.5";
    hook.picked(job, "j1");
    expect(state.value).toBe("2.5");
    expect(hook.switchOn).toBe(false);
    const page = readFileSync(path.resolve(__dirname, "../../app/(dashboard)/schedule/page.tsx"), "utf8");
    expect(page).toContain('step={prefill.switchOn ? "any" : "0.5"}');
  });
});

describe("with the switch ON the hours start from the quote's costing", () => {
  beforeEach(() => { h.on = true; h.read.mockClear(); h.has197.mockClear(); });

  it("a job without hours: the last figure is dropped, then the costing hours fill the empty box", async () => {
    const { state, hook } = useBox("4");
    hook.picked(job, "j1");
    expect(state.value).toBe("4"); // nothing is cleared before the database has answered
    await tick();
    expect(state.value).toBe("3");
  });
  it("without p197 the box is not cleared either (exactly as before)", async () => {
    h.has197.mockResolvedValueOnce(false);
    const { state, hook } = useBox("4");
    hook.picked(job, "j1");
    await tick();
    expect(state.value).toBe("4");
    expect(h.read).not.toHaveBeenCalled();
  });
  it("a job with no quote: the last figure is dropped once p197 is known, nothing is read", async () => {
    const { state, hook } = useBox("4");
    hook.picked({ id: "j2", estimatedHours: null }, "j2");
    await tick();
    expect(state.value).toBe("");
    expect(h.read).not.toHaveBeenCalled();
  });
  it("a late answer is dropped when the person emptied or changed the box meanwhile, or picked another job", async () => {
    let release: (m: Map<string, number>) => void = () => undefined;
    h.read.mockImplementationOnce(() => new Promise<Map<string, number>>((resolve) => { release = resolve; }));
    const a = useBox("");
    a.hook.picked(job, "j1");
    await tick(); // the box was cleared, the costing read is pending
    a.hook.edited(); // the person typed and then emptied the box
    release(new Map([["q1", 3]]));
    await tick();
    expect(a.state.value).toBe("");
    expect(a.hook.fromCosting).toBe(false);
    h.read.mockImplementationOnce(() => new Promise<Map<string, number>>((resolve) => { release = resolve; }));
    const b = useBox("");
    b.hook.picked(job, "j1");
    await tick();
    b.hook.picked({ id: "j3", estimatedHours: 1 }, "j3");
    release(new Map([["q1", 3]]));
    await tick();
    expect(b.state.value).toBe("");
  });
  it("what the person typed is kept and not replaced", async () => {
    const { state, hook } = useBox("");
    hook.edited();
    state.value = "7";
    hook.picked(job, "j1");
    await tick();
    expect(state.value).toBe("7");
  });
  it("a job with worksheet hours of its own is left to the caller", async () => {
    const { state, hook } = useBox("9");
    hook.picked({ ...job, estimatedHours: 2 }, "j1");
    await tick();
    expect(state.value).toBe("9");
    expect(h.read).not.toHaveBeenCalled();
  });
  it("without p197 nothing is read", async () => {
    h.has197.mockResolvedValueOnce(false);
    const { state, hook } = useBox("");
    hook.picked(job, "j1");
    await tick();
    expect(h.read).not.toHaveBeenCalled();
    expect(state.value).toBe("");
  });
});
