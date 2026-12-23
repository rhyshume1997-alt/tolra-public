/**
 * BOUNDARY (module 4): which ticks count. Inputs: ticked keys and the keys the filters show. Outputs: the keys a bulk action may touch.
 * Must not change: a tick whose row is hidden is never part of a bulk change (exports and print keep it). The pages themselves are covered in module4-return-visit.test.ts.
 */
import { describe, expect, it } from "vitest";

import { ticksInList } from "@/lib/invoices/use-module4-ticks";

describe("ticksInList", () => {
  it("keeps only ticked rows the filters still show, in the order they were ticked", () => {
    expect(ticksInList(["c", "gone", "a"], ["a", "b", "c"])).toEqual(["c", "a"]);
    expect(ticksInList(["a"], [])).toEqual([]);
    expect(ticksInList([], ["a"])).toEqual([]);
  });
});
