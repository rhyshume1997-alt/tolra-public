/**
 * Looking records up in a list by customer (or supplier) and by date. What an office user does: picks a customer and, to look back, a from and a to
 * date; only those records are listed, newest first, and the customer's name says how many there are. Clearing brings everything back.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ListLookupBar } from "@/components/list-lookup";
import { NO_LOOKUP, inLookup, lookupWords, nameKey, nameOptions, newestFirst } from "@/lib/list-lookup";

type Row = { ref: string; customer: string; date?: string };
const row = (ref: string, customer: string, date?: string): Row => ({ ref, customer, date });
const of = { name: ({ customer }: Row) => customer, date: ({ date }: Row) => date };
const refs = (rows: Row[]) => rows.map(({ ref }) => ref);

const all = [row("1", "Zeta", "2026-10-31"), row("2", " acme ltd ", "2026-11-01"), row("3", "Acme Ltd", "2026-11-30"), row("4", "Brown & Sons", "2026-12-01"), row("5", "")];

describe("the names to pick from", () => {
  it("each name once, A to Z, with how many of the rows shown are theirs", () => {
    expect(nameOptions(all, [all[1], all[2]], of)).toEqual([
      { key: "acme ltd", name: "acme ltd", count: 2 },
      { key: "brown & sons", name: "Brown & Sons", count: 0 },
      { key: "zeta", name: "Zeta", count: 0 },
    ]);
  });
});

describe("the rows that match", () => {
  const between = (from: string, to: string, name = "") => refs(inLookup(all, { name, from, to }, of));

  it("one customer however the name is typed; everything, untouched, when nothing is picked", () => {
    expect(between("", "", nameKey("ACME LTD"))).toEqual(["2", "3"]);
    expect(inLookup(all, NO_LOOKUP, of)).toBe(all);
  });

  it("dates aren't worked out until a date is picked, so a long list stays quick", () => {
    const never = { ...of, date: () => { throw new Error("read a date"); } };
    expect(inLookup(all, { name: "acme ltd", from: "", to: "" }, never)).toHaveLength(2);
    expect(nameOptions(all, all, never)).toHaveLength(3);
  });

  it("from and to are both included, either can be left empty, and the wrong way round means the same days", () => {
    expect(between("2026-11-01", "2026-11-30")).toEqual(["2", "3"]);
    expect(between("2026-11-30", "2026-11-01")).toEqual(["2", "3"]);
    expect(between("2026-11-01", "")).toEqual(["2", "3", "4"]);
    expect(between("", "2026-11-01")).toEqual(["1", "2"]);
    expect(between("2026-11-02", "2026-12-31", "acme ltd")).toEqual(["3"]);
  });

  it("newest first; the same day keeps its order, one with no date goes last, and the list given isn't changed", () => {
    const rows = [row("old", "A", "2021-03-02"), row("none", "A"), row("new", "A", "2026-12-23"), row("same", "A", "2026-12-23")];
    expect(refs(newestFirst(rows, of))).toEqual(["new", "same", "old", "none"]);
    expect(refs(rows)).toEqual(["old", "none", "new", "same"]);
  });
});

describe("the boxes", () => {
  const bar = (value = NO_LOOKUP, who: "Customer" | "Supplier" = "Customer") =>
    renderToStaticMarkup(createElement(ListLookupBar<Row>, { who, dateLabel: "Invoice date", all, matching: all, of, value, onChange: () => {} }));

  it("count what the dates show, and offer to clear only when something is picked", () => {
    expect(bar()).toContain(">All customers</option>");
    expect(bar()).toContain(">acme ltd (2)</option>");
    expect(bar()).not.toContain("Clear customer and dates");
    const picked = bar({ name: "acme ltd", from: "2026-11-02", to: "" });
    expect(picked).toContain(">acme ltd (1)</option>");
    expect(picked).toContain("Clear customer and dates");
    expect(bar(NO_LOOKUP, "Supplier")).toContain(">All suppliers</option>");
  });

  it("the words for nothing found name what was picked", () => {
    expect(lookupWords(NO_LOOKUP, "customer")).toBe("");
    expect(lookupWords({ ...NO_LOOKUP, name: "acme ltd" }, "customer")).toBe(" for this customer");
    expect(lookupWords({ ...NO_LOOKUP, to: "2026-12-01" }, "supplier")).toBe(" for these dates");
    expect(lookupWords({ name: "x", from: "2026-12-01", to: "" }, "Supplier")).toBe(" for this supplier and these dates");
  });
});
