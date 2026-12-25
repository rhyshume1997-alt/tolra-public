/**
 * BOUNDARY (module 7, Shell): proves lib/kept-view keeps a list's filters for the same person in the same company only.
 * Inputs: lib/kept-view.ts and lib/kept-lists.ts. Outputs: pass or fail.
 * Must not change: another person or company never reads them, and signing out empties them.
 */
import { beforeEach, describe, expect, it } from "vitest";

import { forgetKeptLists } from "@/lib/kept-lists";
import { KEPT_VIEW_MS, readKeptView, startListAfresh, viewOwner, writeKeptView } from "@/lib/kept-view";

const a = viewOwner({ id: "person-1", organization_id: "company-1" });

describe("lib/kept-view", () => {
  beforeEach(() => forgetKeptLists());

  it("gives a choice back to the same person in the same company on the same page only", () => {
    writeKeptView(a, "quotes", "search", "flange");
    expect(readKeptView(a, "quotes", "search")).toBe("flange");
    expect(readKeptView(a, "jobs", "search")).toBeUndefined();
    expect(readKeptView(viewOwner({ id: "person-2", organization_id: "company-1" }), "quotes", "search")).toBeUndefined();
    expect(readKeptView(viewOwner({ id: "person-1", organization_id: "company-2" }), "quotes", "search")).toBeUndefined();
  });

  it("keeps nothing while the person or the company isn't known", () => {
    expect(viewOwner(null)).toBeNull();
    expect(viewOwner({ id: "person-1", organization_id: null })).toBeNull();
    writeKeptView(null, "quotes", "search", "flange");
    expect(readKeptView(null, "quotes", "search")).toBeUndefined();
  });

  it.each([
    ["/purchase-orders", "purchase-orders"], ["/delivery-notes", "delivery-notes"], ["/invoices", "invoices"],
    ["/quotes", "quotes"], ["/rfq", "rfqs"], ["/sales-orders", "sales_orders"], ["/customers", "customers"], ["/jobs", "jobs"],
  ])("a link to %s starts that list afresh and leaves the others as they were", (href, page) => {
    writeKeptView(a, page, "phase", "done");
    writeKeptView(a, "another", "phase", "done");
    for (const other of ["/purchase-orders/bills", `${href}?filter=late`, `${href}?job=1`]) startListAfresh(other);
    expect(readKeptView(a, page, "phase")).toBe("done");
    startListAfresh(href);
    expect(readKeptView(a, page, "phase")).toBeUndefined();
    expect(readKeptView(a, "another", "phase")).toBe("done");
  });

  it("forgets on sign-out or a company switch, and after half an hour", () => {
    writeKeptView(a, "quotes", "search", "flange", 1_000);
    expect(readKeptView(a, "quotes", "search", 1_000 + KEPT_VIEW_MS - 1)).toBe("flange");
    expect(readKeptView(a, "quotes", "search", 1_000 + KEPT_VIEW_MS)).toBeUndefined();
    writeKeptView(a, "quotes", "search", "flange");
    forgetKeptLists();
    expect(readKeptView(a, "quotes", "search")).toBeUndefined();
  });
});
