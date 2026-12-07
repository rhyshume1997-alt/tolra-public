/**
 * Booking hours from a quote's costing (lib/costing/booking-hours.ts): setup (per batch) + cycle (per part) x quantity.
 * Pure maths, the line fields saved with a quote (p197), and the helper Track D calls after a quote makes a job. No database: the client is faked.
 */
import { describe, expect, it } from "vitest";

import { ENTRY } from "./costing-fixtures";
import { bookingHoursFromCosting, copyCostingHoursToJob, costingHoursByQuote, jobHoursFromQuoteLines, quoteLineHoursFields } from "../../lib/costing/booking-hours";
import { appliedLine, priceThisPart } from "../../lib/costing/price-part";
import { CONFIGURED } from "./costing-fixtures";

describe("one line: setup + cycle x quantity", () => {
  it("the worked example: setup 1 h, cycle 0.2 h, 10 off = 3 h", () => {
    expect(bookingHoursFromCosting({ quantity: 10, setupHours: 1, cycleHours: 0.2 })).toBe(3);
  });
  it("setup is per batch (not multiplied), cycle is per part", () => {
    expect(bookingHoursFromCosting({ quantity: 1, setupHours: 2, cycleHours: 0.5 })).toBe(2.5);
    expect(bookingHoursFromCosting({ quantity: 100, setupHours: 2, cycleHours: 0.5 })).toBe(52);
  });
  it("a missing setup counts as 0; a missing cycle counts as 0; neither means no answer", () => {
    expect(bookingHoursFromCosting({ quantity: 4, setupHours: null, cycleHours: 0.25 })).toBe(1);
    expect(bookingHoursFromCosting({ quantity: 4, setupHours: 1.5, cycleHours: null })).toBe(1.5);
    expect(bookingHoursFromCosting({ quantity: 4, setupHours: null, cycleHours: null })).toBeNull();
    expect(bookingHoursFromCosting({ quantity: 4 })).toBeNull();
  });
  it("never a negative or non-number time", () => {
    expect(bookingHoursFromCosting({ quantity: 4, setupHours: -1, cycleHours: "x" })).toBeNull();
  });
  it("rounds to 2 decimal places", () => {
    expect(bookingHoursFromCosting({ quantity: 3, setupHours: 0, cycleHours: 0.3333 })).toBe(1);
    expect(bookingHoursFromCosting({ quantity: 7, setupHours: 0.1, cycleHours: 0.0833 })).toBe(0.68);
  });
});

describe("a quote's lines", () => {
  it("sums setup and run over the lines costed, skipping lines the PO left out", () => {
    expect(jobHoursFromQuoteLines([
      { quantity: 10, setup_hours: 1, cycle_hours: 0.2 },
      { quantity: 5, setup_hours: "0.5", cycle_hours: "0.1" },
      { quantity: 99, setup_hours: 9, cycle_hours: 9, declined: true },
      { quantity: 3, setup_hours: null, cycle_hours: null },
    ])).toEqual({ setup: 1.5, run: 2.5, total: 4 });
  });
  it("null when no line was costed, or the lines are all declined", () => {
    expect(jobHoursFromQuoteLines([])).toBeNull();
    expect(jobHoursFromQuoteLines([{ quantity: 3 }])).toBeNull();
    expect(jobHoursFromQuoteLines([{ quantity: 3, setup_hours: 1, cycle_hours: 1, declined: true }])).toBeNull();
  });
  it("a costed line of zero hours gives no hours (the box then asks)", () => {
    expect(jobHoursFromQuoteLines([{ quantity: 3, setup_hours: 0, cycle_hours: 0 }])).toBeNull();
  });
});

describe("what is saved with a quote line (p197)", () => {
  it("nothing without the columns, or for a line that wasn't costed", () => {
    expect(quoteLineHoursFields({ setupHours: 1, cycleHours: 0.2 }, false)).toEqual({});
    expect(quoteLineHoursFields({ setupHours: null, cycleHours: null }, true)).toEqual({});
    expect(quoteLineHoursFields(undefined, true)).toEqual({});
  });
  it("the two times when costed; a blank setup is just left out", () => {
    expect(quoteLineHoursFields({ setupHours: 1, cycleHours: 0.2 }, true)).toEqual({ setup_hours: 1, cycle_hours: 0.2 });
    expect(quoteLineHoursFields({ setupHours: null, cycleHours: 0.2 }, true)).toEqual({ cycle_hours: 0.2 });
  });
  it("Price this part carries its two times onto the applied line and the price is unchanged", () => {
    const r = priceThisPart(CONFIGURED, ENTRY);
    if (r.status !== "ok") throw new Error("not ok");
    const withHours = appliedLine("Bush", r.figures, { setupHours: ENTRY.setupHours, cycleHours: ENTRY.cycleHours });
    const without = appliedLine("Bush", r.figures);
    expect(withHours).toMatchObject({ qty: 10, unit: 60.72, setupHours: 1, cycleHours: 0.2 });
    expect(without).not.toHaveProperty("setupHours");
    expect({ ...withHours, setupHours: undefined, cycleHours: undefined }).toMatchObject({ description: without.description, qty: without.qty, unit: without.unit });
    expect(bookingHoursFromCosting({ quantity: withHours.qty, setupHours: withHours.setupHours, cycleHours: withHours.cycleHours })).toBe(3);
  });
});

type Call = { table: string; op: string; args?: unknown[] };
type Result = { data: unknown; error: { code: string } | null };
type Chain = { [key: string]: (...args: unknown[]) => Chain } & PromiseLike<Result>;
/** A fake client: reads answer `lines`; an update answers `updated` rows, recording what was written and the null-guards. */
function fakeClient(lines: unknown[] | null, updated: unknown[] = [{ id: "job-1" }], readError = false) {
  const calls: Call[] = [];
  const thenable = (result: Result) => (resolve: (v: Result) => unknown) => resolve(result);
  const reads = (): Chain => {
    const q = {
      select: () => q, in: () => q, limit: () => q, eq: () => q,
      then: thenable(readError ? { data: null, error: { code: "42703" } } : { data: lines, error: null }),
    };
    return q as unknown as Chain;
  };
  const client = {
    from(table: string): Chain {
      if (table === "quote_line_items") return reads();
      const u = {
        update: (patch: unknown) => { calls.push({ table, op: "update", args: [patch] }); return u; },
        eq: (c: unknown, v: unknown) => { calls.push({ table, op: "eq", args: [c, v] }); return u; },
        is: (c: unknown, v: unknown) => { calls.push({ table, op: "is", args: [c, v] }); return u; },
        select: () => u,
        then: thenable({ data: updated, error: null }),
      };
      return u as unknown as Chain;
    },
  };
  return { client: client as unknown as Parameters<typeof copyCostingHoursToJob>[0], calls };
}

describe("copyCostingHoursToJob (Track D calls this after acceptance)", () => {
  it("copies setup and run into a job whose hours are empty, and only then", async () => {
    const { client, calls } = fakeClient([{ quantity: 10, setup_hours: 1, cycle_hours: 0.2 }]);
    expect(await copyCostingHoursToJob(client, { quoteId: "q1", jobId: "job-1" })).toEqual({ copied: true, setup: 1, run: 2 });
    expect(calls).toEqual([
      { table: "jobs", op: "update", args: [{ setup_time_hr: 1, run_time_hr: 2 }] },
      { table: "jobs", op: "eq", args: ["id", "job-1"] },
      { table: "jobs", op: "is", args: ["setup_time_hr", null] },
      { table: "jobs", op: "is", args: ["run_time_hr", null] },
    ]);
  });
  it("leaves a job that already has hours alone (the guarded update matches no row)", async () => {
    const { client } = fakeClient([{ quantity: 10, setup_hours: 1, cycle_hours: 0.2 }], []);
    expect(await copyCostingHoursToJob(client, { quoteId: "q1", jobId: "job-1" })).toEqual({ copied: false, setup: 0, run: 0 });
  });
  it("does nothing, and writes nothing, with no costing hours or a database without p197", async () => {
    for (const fake of [fakeClient([{ quantity: 3 }]), fakeClient([]), fakeClient(null, [], true)]) {
      expect(await copyCostingHoursToJob(fake.client, { quoteId: "q1", jobId: "job-1" })).toEqual({ copied: false, setup: 0, run: 0 });
      expect(fake.calls).toEqual([]);
    }
  });
});

describe("costingHoursByQuote (the booking box's starting hours)", () => {
  it("answers total hours per costed quote; quotes with none are absent", async () => {
    const { client } = fakeClient([
      { quote_id: "q1", quantity: 10, setup_hours: 1, cycle_hours: 0.2 },
      { quote_id: "q1", quantity: 2, setup_hours: 0.5, cycle_hours: 0.5 },
      { quote_id: "q2", quantity: 4, setup_hours: null, cycle_hours: null },
    ]);
    expect(await costingHoursByQuote(client, ["q1", "q2"])).toEqual(new Map([["q1", 4.5]]));
  });
  it("a failed read (no p197 columns) answers nothing, so the box behaves as before", async () => {
    expect(await costingHoursByQuote(fakeClient(null, [], true).client, ["q1"])).toEqual(new Map());
  });
});
