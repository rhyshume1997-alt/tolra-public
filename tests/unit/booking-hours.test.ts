/**
 * Booking hours from a quote's costing (lib/costing/booking-hours.ts): setup (per batch) + cycle (per part) x quantity.
 * Pure maths, the line fields saved with a quote (p197), and the helper Track D calls after a quote makes a job. No database: the client is faked.
 */
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { ENTRY } from "./costing-fixtures";
import { bookingHoursFromCosting, copyCostingHoursToJob, costingHoursByQuote, jobHoursFromQuoteLines, quoteLineHoursFields } from "../../lib/costing/booking-hours";
import { appliedLine, priceThisPart } from "../../lib/costing/price-part";
import { BOOK_FROM_COSTING_ON_MARKER, bookFromCostingEnabled, canSwitchBookFromCosting, nextBookFromCostingHiddenNav } from "../../lib/costing/book-from-costing-switch";
import { resavableLineColumns } from "../../lib/quote-line-columns";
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
/**
 * A fake client: reads answer `lines` (honouring .range(), with an optional server cap per request like PostgREST's 1,000); an update answers
 * `updated` rows, recording what was written and the null-guards.
 */
function fakeClient(lines: unknown[] | null, updated: unknown[] = [{ id: "job-1" }], readError = false, serverCap = Infinity) {
  const calls: Call[] = [];
  const thenable = (result: Result) => (resolve: (v: Result) => unknown) => resolve(result);
  const reads = (): Chain => {
    let from = 0;
    let to = Infinity;
    const q = {
      select: () => q, in: () => q, limit: () => q, eq: () => q, order: () => q,
      range: (a: unknown, b: unknown) => { from = Number(a); to = Number(b); return q; },
      then: (resolve: (v: Result) => unknown) => resolve(readError ? { data: null, error: { code: "42703" } }
        : { data: lines === null ? null : lines.slice(from, Math.min(to + 1, from + serverCap)), error: null }),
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
  it("reads every row page by page: a quote whose lines pass the server's 1,000-row cap still totals fully", async () => {
    // 100 quotes' worth of lines, 2,500 rows in all (25 each), one quote costed on each line: 0.1 h per line x qty 1.
    const rows = Array.from({ length: 2500 }, (_, i) => ({ id: `l${i}`, quote_id: `q${Math.floor(i / 25)}`, quantity: 1, setup_hours: null, cycle_hours: 0.1, declined: false }));
    const answer = await costingHoursByQuote(fakeClient(rows, [], false, 1000).client, Array.from({ length: 100 }, (_, i) => `q${i}`));
    expect(answer.size).toBe(100);
    expect([...answer.values()].every((h) => h === 2.5)).toBe(true);
  });
});

describe("the company switch book-from-costing:on", () => {
  it("is off unless the marker is there, and applying p197 doesn't turn it on", () => {
    expect(BOOK_FROM_COSTING_ON_MARKER).toBe("book-from-costing:on");
    expect(bookFromCostingEnabled(undefined)).toBe(false);
    expect(bookFromCostingEnabled([])).toBe(false);
    expect(bookFromCostingEnabled(["inbox-flow:on", "pricing-costs:on"])).toBe(false);
    expect(bookFromCostingEnabled(["book-from-costing:on"])).toBe(true);
  });
  it("switching on or off changes only its own marker, in order, without mutating the list", () => {
    const list = ["a", "pricing-costs:on"];
    expect(nextBookFromCostingHiddenNav(list, true)).toEqual(["a", "pricing-costs:on", "book-from-costing:on"]);
    expect(nextBookFromCostingHiddenNav(["a", "book-from-costing:on", "b"], false)).toEqual(["a", "b"]);
    expect(nextBookFromCostingHiddenNav(["book-from-costing:on"], true)).toEqual(["book-from-costing:on"]);
    expect(list).toEqual(["a", "pricing-costs:on"]);
  });
});

describe("the Settings card for the switch", () => {
  const read = (f: string) => readFileSync(path.join(__dirname, "../..", f), "utf8");
  it("only an admin may switch it", () => {
    expect(canSwitchBookFromCosting("admin")).toBe(true);
    for (const role of ["office", "workshop", "viewer", "", null, undefined]) expect(canSwitchBookFromCosting(role)).toBe(false);
  });
  it("the card saves only the marker through saveOrgSettings, renders nothing for non-admins, and is on the Settings page", () => {
    const card = read("components/costing/book-from-costing-card.tsx");
    expect(card).toContain("nextBookFromCostingHiddenNav(getOrgSettingsSnapshot().hiddenNav, next)");
    expect(card).toContain("if (!canSwitchBookFromCosting(activeRole)) return null;");
    expect(card).toContain("bookFromCostingEnabled(settings.hiddenNav)");
    expect(read("app/(dashboard)/settings/page.tsx")).toContain("<BookFromCostingCard />");
  });
  it("applying p197 does not switch it on: no SQL in the proposal or the app writes the marker", () => {
    expect(read("supabase/proposals/p197_quote_line_costing_hours.sql")).not.toContain("book-from-costing");
    expect(read("supabase/proposals/p197_quote_line_costing_hours.rollback.sql")).not.toContain("book-from-costing");
  });
});

describe("a costed draft keeps its hours when it is re-saved before a send (freshDraft)", () => {
  it("the re-save select takes the hours back whenever the database has p197, else leaves them out", () => {
    expect(resavableLineColumns(true, true)).toBe("description, quantity, unit_price, vat_pct, vat_exempt, source, part_number, drawing_number, drawing_revision, setup_hours, cycle_hours");
    expect(resavableLineColumns(true, false)).not.toContain("setup_hours");
    expect(resavableLineColumns(false, true)).toBe("description, quantity, unit_price, vat_pct, vat_exempt, source, setup_hours, cycle_hours");
  });
  it("the quotes screen builds that select with it, and captures new hours only behind the switch", () => {
    const page = readFileSync(path.join(__dirname, "../../app/(dashboard)/quotes/page.tsx"), "utf8");
    expect(page).toContain(".select(await resaveColumns())");
    expect(page).toContain("useBookFromCosting()");
    expect(page).toContain("...hoursForNewLine(line, bookFromCosting)");
  });
});

describe("the p197 proposal is registered and not applied", () => {
  const root = path.join(__dirname, "../..");
  it("is in the release plan and the preflight, both files, as a proposal", () => {
    const plan = JSON.parse(readFileSync(path.join(root, "supabase/release-plan.json"), "utf8")) as { other_proposals: Array<{ source: string }> };
    const sources = plan.other_proposals.map((p) => p.source);
    const preflight = readFileSync(path.join(root, "supabase/verify/release_preflight.sql"), "utf8");
    for (const f of ["p197_quote_line_costing_hours.sql", "p197_quote_line_costing_hours.rollback.sql"]) {
      expect(sources).toContain(`supabase/proposals/${f}`);
      expect(preflight).toContain(`supabase/proposals/${f}`);
    }
  });
  it("is not a migration", () => {
    expect(readdirSync(path.join(root, "supabase/migrations")).filter((f) => /197|costing_hours/.test(f))).toEqual([]);
  });
});
