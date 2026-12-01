/**
 * Pricing and profit, stage A2: the pure rules for supplier bought-in percents and customer markups. Example numbers only (made up).
 * Proves: blank is "not entered"; ranges 0..200 and 15..200 inclusive; two decimals at most; the save body holds only what changed; any bad box blocks the whole save.
 */
import { describe, expect, it } from "vitest";

import { likePattern, parseBoughtIn, parseMarkup, planRatesSave, type KnownRates, type RateEdits } from "@/lib/costing/pricing-rates";

describe("parse", () => {
  it("blank is not entered, never zero", () => {
    expect(parseBoughtIn("")).toEqual({ value: null });
    expect(parseMarkup("   ")).toEqual({ value: null });
  });
  it("markup is 15 to 200 inclusive", () => {
    expect(parseMarkup("15").value).toBe(15);
    expect(parseMarkup("200").value).toBe(200);
    expect(parseMarkup("14.99").error).toMatch(/less than 15/);
    expect(parseMarkup("200.01").error).toMatch(/more than 200/);
    expect(parseMarkup("abc").error).toMatch(/number/);
    expect(parseMarkup("-20").error).toBeTruthy();
  });
  it("bought-in is 0 to 200 inclusive", () => {
    expect(parseBoughtIn("0").value).toBe(0);
    expect(parseBoughtIn("200").value).toBe(200);
    expect(parseBoughtIn("200.01").error).toBeTruthy();
    expect(parseBoughtIn("-1").error).toBeTruthy();
  });
  it("two decimals at most", () => {
    expect(parseBoughtIn("12.25").value).toBe(12.25);
    expect(parseBoughtIn("12.255").error).toMatch(/two decimal/);
  });
});

const known: KnownRates = { fallback: 10, suppliers: { s1: 20, s2: null }, customers: { c1: 25 } };
const edits = (e: Partial<RateEdits>): RateEdits => ({ fallback: null, suppliers: {}, customers: {}, ...e });

describe("planRatesSave", () => {
  it("an untouched screen saves nothing", () => {
    const plan = planRatesSave(edits({}), known);
    expect(plan).toMatchObject({ valid: true, changes: 0, body: {} });
  });
  it("sends only boxes that differ from what is saved", () => {
    const plan = planRatesSave(edits({ fallback: "10", suppliers: { s1: "20", s2: "30" }, customers: { c1: "" } }), known);
    expect(plan.valid).toBe(true);
    expect(plan.body).toEqual({ suppliers: [{ id: "s2", pct: 30 }], customers: [{ id: "c1", pct: null }] });
    expect(plan.changes).toBe(2);
  });
  it("clearing the fallback sends null", () => {
    expect(planRatesSave(edits({ fallback: "" }), known).body).toEqual({ fallbackBoughtInPct: null });
  });
  it("one bad box makes the whole plan invalid and names the box", () => {
    const plan = planRatesSave(edits({ suppliers: { s2: "30" }, customers: { c1: "201" } }), known);
    expect(plan.valid).toBe(false);
    expect(plan.errors.customers.c1).toMatch(/more than 200/);
    expect(plan.errors.suppliers.s2).toBeUndefined();
  });
  it("an empty box for an id with no saved rate is not a change", () => {
    expect(planRatesSave(edits({ suppliers: { s2: "" } }), known).changes).toBe(0);
  });
});

describe("likePattern", () => {
  it("escapes wildcards so they are searched literally", () => {
    expect(likePattern(" 50%_x ")).toBe("%50\\%\\_x%");
  });
});
