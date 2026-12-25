// @vitest-environment jsdom
/**
 * BOUNDARY (module 4, Purchase orders / Delivery notes): proves lib/purchase-orders/use-drawn-labels tells loading, found, missing and failed apart,
 * asks once per read of the list, and drops answers that came too late. Inputs: a pretend read whose answers are held back. Outputs: pass or fail.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type LabelAnswer, useDrawnLabels } from "@/lib/purchase-orders/use-drawn-labels";

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

type Ask = { ids: string[]; answer: (found: Record<string, string>, failed?: string[]) => Promise<void>; fail: () => Promise<void> };
let asks: Ask[] = [];
let shown: ReturnType<typeof useDrawnLabels<string>>;
let root: Root;

const read = (ids: string[]) => new Promise<LabelAnswer<string>>((done, bad) => {
  asks.push({
    ids,
    answer: (found, failed = []) => act(async () => done({ found: new Map(Object.entries(found)), failed: new Set(failed) })),
    fail: () => act(async () => bad(new Error("timeout"))),
  });
});
function Probe(props: { company: string | null; version: number; ids: string[] }) {
  shown = useDrawnLabels<string>({ ...props, read });
  return null;
}
const draw = (version: number, ids: string[], company = "org-a") => act(async () => root.render(createElement(Probe, { company, version, ids })));

beforeEach(() => {
  asks = [];
  root = createRoot(document.createElement("div"));
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.restoreAllMocks();
});

describe("useDrawnLabels", () => {
  it("asks for nothing until the list itself has been read", async () => {
    await draw(0, ["a"]);
    expect(asks).toEqual([]);
    expect(shown.of("a")).toEqual({ state: "loading" });
  });

  it("tells found, missing and failed apart", async () => {
    await draw(1, ["a", "b", "c"]);
    expect(asks[0].ids).toEqual(["a", "b", "c"]);
    expect(shown.of("b")).toEqual({ state: "loading" });
    await asks[0].answer({ a: "J-1" }, ["c"]);
    expect([shown.of("a"), shown.of("b"), shown.of("c")]).toEqual([{ state: "found", value: "J-1" }, { state: "missing" }, { state: "failed" }]);
  });

  it("a read that fails leaves every id failed, never missing", async () => {
    await draw(1, ["a"]);
    await asks[0].fail();
    expect(shown.of("a")).toEqual({ state: "failed" });
  });

  it("asks once for each id while more rows are drawn, 100 at a time, the first ones first", async () => {
    const ids = Array.from({ length: 250 }, (_, i) => `id${i}`);
    await draw(1, ids);
    expect(asks.map((ask) => ask.ids.length)).toEqual([100]);
    await asks[0].answer({});
    await asks[1].answer({});
    await asks[2].answer({});
    expect(asks.map((ask) => ask.ids.length)).toEqual([100, 100, 50]);
    await draw(1, ["new", ...ids]);
    expect(asks[3].ids).toEqual(["new"]);
  });

  it("asks again after the list is read again, keeps the old answer meanwhile, and drops the overtaken one", async () => {
    await draw(1, ["a"]);
    await asks[0].answer({ a: "draft" });
    await draw(2, ["a"]);
    await draw(3, ["a"]);
    expect(asks).toHaveLength(3);
    expect(shown.of("a")).toEqual({ state: "found", value: "draft" });
    await asks[2].answer({ a: "INV-2" });
    await asks[1].answer({ a: "old" });
    expect(shown.of("a")).toEqual({ state: "found", value: "INV-2" });
  });

  it("another company never sees the last one's answers, nor one still on its way", async () => {
    await draw(1, ["a", "b"]);
    await asks[0].answer({ a: "J-1" });
    await draw(1, ["b"], "org-b");
    expect(shown.of("a")).toEqual({ state: "loading" });
    await draw(1, ["b"], "org-c");
    await asks[1].answer({ b: "org-b's" });
    expect(shown.of("b")).toEqual({ state: "loading" });
    await asks[2].answer({ b: "org-c's" });
    expect(shown.of("b")).toEqual({ state: "found", value: "org-c's" });
  });

  it("asks again for a failed one only when told to, and it is loading until the answer", async () => {
    await draw(1, ["a", "b"]);
    await asks[0].answer({ b: "J-2" }, ["a"]);
    await act(async () => shown.retry("b"));
    expect(asks).toHaveLength(1);
    await act(async () => shown.retry("a"));
    expect(asks[1].ids).toEqual(["a"]);
    expect(shown.of("a")).toEqual({ state: "loading" });
    await asks[1].answer({ a: "J-1" });
    expect(shown.of("a")).toEqual({ state: "found", value: "J-1" });
  });
});
