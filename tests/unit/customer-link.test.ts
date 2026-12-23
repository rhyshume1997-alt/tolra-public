/**
 * BOUNDARY (Sales Orders and Delivery notes): the link from a document to its customer record (lib/customer-link.ts). Pins: a link follows the name saved
 * from Edit only to the one record with that name, and is cleared when that isn't certain; a document with no link gets none; who a document is really
 * linked to is read again before it is e-mailed. No network, made-up names only.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ rows: [] as Array<{ id: string; name: string }>, error: null as unknown }));
vi.mock("@/lib/supabase", () => ({ supabase: { from: () => ({ select: () => ({ eq: (_column: string, id: string) => ({ limit: async () => ({ data: db.rows.filter((row) => row.id === id), error: db.error }) }) }) }) } }));
vi.mock("@/lib/customers", () => ({ fetchCustomers: async () => { if (db.error) throw db.error; return db.rows; } }));

import { linkAfterEdit, linkForName, linkedToAnother } from "@/lib/customer-link";

beforeEach(() => { db.error = null; db.rows = [{ id: "a", name: "Alpha Ltd" }, { id: "b", name: "Beta Ltd" }, { id: "t1", name: "Twin Ltd" }, { id: "t2", name: "twin ltd " }]; });

describe("the customer link", () => {
  it.each([
    ["the linked customer, written another way", " ALPHA ltd", "a", undefined],
    ["another customer", "Beta Ltd", "a", "b"],
    ["a name two records have", "Twin Ltd", "a", null],
    ["a name two records have, one of them linked", "Twin Ltd", "t2", undefined],
    ["a name with no record", "Nobody Ltd", "a", null],
    ["a document with no link", "Beta Ltd", undefined, undefined],
  ])("%s", (_words, name, linked, becomes) => { expect(linkForName(name, linked, db.rows)).toBe(becomes); });

  it("Edit saves the link with the name, and nothing when it stays or the customers can't be read", async () => {
    expect(await linkAfterEdit("Beta Ltd", "a")).toEqual({ columns: { customer_id: "b" }, patch: { customerId: "b" } });
    expect(await linkAfterEdit("Nobody Ltd", "a")).toEqual({ columns: { customer_id: null }, patch: { customerId: undefined } });
    expect(await linkAfterEdit("Alpha Ltd", "a")).toEqual({ columns: {}, patch: {} });
    db.error = new Error("down");
    await expect(linkAfterEdit("Beta Ltd", "a")).rejects.toThrow("down");
  });

  it("names both customers and says how to put it right; a failed read is never taken for a match", async () => {
    const said = await linkedToAnother({ ref: "SO-1", customer: "Beta Ltd", customerId: "a" });
    expect(said).toMatch(/^SO-1: It is made out to Beta Ltd but linked to Alpha Ltd\. Correct the customer first: press Edit/);
    expect(await linkedToAnother({ ref: "SO-1", customer: "alpha ltd ", customerId: "a" })).toBeNull();
    expect(await linkedToAnother({ ref: "SO-1", customer: "Beta Ltd" })).toBeNull();
    db.error = { code: "500" };
    await expect(linkedToAnother({ ref: "SO-1", customer: "Alpha Ltd", customerId: "a" })).rejects.toThrow("couldn't be checked");
  });
});
