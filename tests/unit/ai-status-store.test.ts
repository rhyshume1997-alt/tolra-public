/**
 * BOUNDARY (module 7, Shell): one AI helper answer for everything on the screen that shows it (lib/ai-helper/status-store), and the floating helper's use of it.
 * Proves: places asking together make one request; a failed read is never kept and never replaces an answer; a save's own answer beats a read that
 * began before it; one person's or company's answer never reaches another; the floating helper asks nothing while it is hidden.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

import { createStatusStore, STATUS_FRESH_MS } from "@/lib/ai-helper/status-store";

type Status = { on: boolean };
const slow = () => { let answer!: (value: Status | null) => void; let fail!: (error: Error) => void; const read = vi.fn(() => new Promise<Status | null>((resolve, reject) => { answer = resolve; fail = reject; })); return { read, answer: (value: Status | null) => answer(value), fail: () => fail(new Error("offline")) }; };

describe("lib/ai-helper/status-store", () => {
  it("one request for several places, kept a short while, then asked for again", async () => {
    let now = 0;
    const store = createStatusStore<Status>(() => now);
    const one = slow();
    const answers = Promise.all([store.ask("p:a", one.read), store.ask("p:a", one.read), store.ask("p:a", one.read)]);
    one.answer({ on: true });
    expect(await answers).toEqual([{ on: true }, { on: true }, { on: true }]);
    now = STATUS_FRESH_MS - 1;
    expect(await store.ask("p:a", one.read)).toEqual({ on: true });
    expect(one.read).toHaveBeenCalledTimes(1);
    now = STATUS_FRESH_MS;
    void store.ask("p:a", one.read);
    expect(one.read).toHaveBeenCalledTimes(2);
  });

  it.each(["refused", "offline"])("a %s read answers null to whoever asked, tells nobody else, and is asked again next time", async (kind) => {
    const store = createStatusStore<Status>();
    const told = vi.fn();
    store.subscribe("p:a", told);
    const one = slow();
    const answer = store.ask("p:a", one.read);
    if (kind === "refused") one.answer(null); else one.fail();
    expect(await answer).toBeNull();
    expect(told).not.toHaveBeenCalled();
    expect(store.known("p:a")).toBeNull();
    void store.ask("p:a", one.read);
    expect(one.read).toHaveBeenCalledTimes(2);
  });

  it("what a save returned is shown everywhere at once, and an older read that answers later is dropped", async () => {
    const store = createStatusStore<Status>();
    const told = vi.fn();
    store.subscribe("p:a", told);
    const one = slow();
    const answer = store.ask("p:a", one.read);
    store.tell("p:a", { on: false });
    one.answer({ on: true });
    expect(await answer).toEqual({ on: false });
    expect(told.mock.calls).toEqual([[{ on: false }]]);
    expect(store.known("p:a")).toEqual({ on: false });
  });

  it("asking for a fresh one takes over from a read under way: both get the newer answer", async () => {
    const store = createStatusStore<Status>();
    const first = slow();
    const second = slow();
    const early = store.ask("p:a", first.read);
    const fresh = store.ask("p:a", second.read, true);
    first.answer({ on: true });
    second.answer({ on: false });
    expect(await Promise.all([early, fresh])).toEqual([{ on: false }, { on: false }]);
  });

  it("is kept per person and company, and forgetting drops a read under way too", async () => {
    const store = createStatusStore<Status>();
    const other = vi.fn();
    store.subscribe("p:b", other);
    store.tell("p:a", { on: true });
    expect(store.known("p:b")).toBeNull();
    expect(other).not.toHaveBeenCalled();
    const one = slow();
    const late = store.ask("p:b", one.read);
    store.forget();
    one.answer({ on: true });
    await late;
    expect(store.known("p:a")).toBeNull();
    expect(store.known("p:b")).toBeNull();
    expect(other).not.toHaveBeenCalled();
  });
});

it("the floating helper starts hidden and asks the server only once it is shown", () => {
  const float = readFileSync("components/tooly/tooly-float.tsx", "utf8");
  expect(float).toContain("const [hidden, setHidden] = useState(true);");
  expect(float).toContain("useAiHelperStatus({ ask: !hidden })");
  expect(readFileSync("components/ai-helper/use-ai-helper-status.ts", "utf8")).toContain("if (ask) void load(false);");
});
