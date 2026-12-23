/**
 * BOUNDARY (Sales Orders and Delivery notes): the link from a document to its customer record (lib/customer-link.ts). Pins: a link follows the name saved
 * from Edit only to the one record with that name, and is cleared when that isn't certain; a document with no link gets none; who a document is really
 * linked to is read again before it is e-mailed; "the same name" is the rule the import links by; a note moved to another customer loses the old one's
 * address. No network, made-up names only.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ rows: [] as Array<{ id: string; name: string; email?: string }>, error: null as unknown }));
vi.mock("@/lib/supabase", () => ({ supabase: { from: () => ({ select: () => ({ eq: (_column: string, id: string) => ({ limit: async () => ({ data: db.rows.filter((row) => row.id === id), error: db.error }) }) }) }) } }));
vi.mock("@/lib/customers", () => ({ fetchCustomers: async () => { if (db.error) throw db.error; return db.rows; } }));

import { linkAfterEdit, linkForName, linkedToAnother, noteAfterEdit } from "@/lib/customer-link";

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

/** The linked customer "a" as the customers list has it, and the same customer as an imported document may spell it. */
const SPELLINGS: Array<[string, string, string]> = [
  ["Limited and Ltd", "Pike Limited", "Pike Ltd"], ["& and and", "Pike & Co", "Pike and Co"], ["punctuation", "P.I.K.E. (UK)", "P I K E UK"],
  ["double spaces", "Pike  Tools", "Pike Tools"], ["accents", "Pik\u00e9 Tools", "Pike Tools"],
];

describe("names written another way (the rule the import links by)", () => {
  it.each(SPELLINGS)("%s: may be e-mailed, and Edit keeps the link whether or not the name was touched", async (_what, onRecord, onDocument) => {
    db.rows = [{ id: "a", name: onRecord }, { id: "b", name: "Beta Ltd" }];
    expect(await linkedToAnother({ ref: "SO-1", customer: onDocument, customerId: "a" })).toBeNull();
    expect(await linkAfterEdit(onDocument, "a", onDocument)).toEqual({ columns: {}, patch: {} });
    expect(await linkAfterEdit(onDocument, "a", "Beta Ltd")).toEqual({ columns: {}, patch: {} });
    // From another customer, to the only one it matches.
    expect(linkForName(onDocument, "b", db.rows, "Beta Ltd")).toBe("a");
  });

  it("two customers that match: an untouched name keeps its link, the exact one picked wins, and neither is guessed", () => {
    const rows = [{ id: "a", name: "Pike Ltd" }, { id: "a2", name: "Pike Limited" }, { id: "b", name: "Beta Ltd" }];
    expect(linkForName("Pike Limited", "a", rows, "PIKE Limited ")).toBeUndefined();
    expect(linkForName("Pike Limited", "a", rows, "Pike Ltd")).toBe("a2");
    expect(linkForName("Pike, Ltd.", "a", rows, "Pike Ltd")).toBeUndefined();
    expect(linkForName("Pike, Ltd.", "b", rows, "Beta Ltd")).toBeNull();
  });

  it("a name that differs under the rule is still another customer", async () => {
    db.rows = [{ id: "a", name: "Pike Ltd" }];
    expect(await linkedToAnother({ ref: "SO-1", customer: "Pike", customerId: "a" })).toContain("made out to Pike but linked to Pike Ltd");
    expect(linkForName("Pike", "a", db.rows, "Pike")).toBeNull();
  });
});

describe("a delivery note's own address", () => {
  beforeEach(() => { db.rows = [{ id: "a", name: "Alpha Ltd", email: "Office@alpha.example" }, { id: "a2", name: "Alpha Limited", email: "x@alpha2.example" }, { id: "b", name: "Beta Ltd", email: "office@beta.example" }]; });
  const note = (fields: Partial<{ customer: string; customerId: string | undefined; email: string }> = {}) => ({ customer: "Alpha Ltd", customerId: "a" as string | undefined, email: "office@alpha.example", ...fields });
  const cleared = { customer_email: null };

  it.each([
    ["moved to another customer", "Beta Ltd", note(), { customer_id: "b", ...cleared }],
    ["moved to a name with no record", "Gamma Ltd", note(), { customer_id: null, ...cleared }],
    ["moved to the other of two alike", "Alpha Limited", note({ email: "site@alpha.example" }), { customer_id: "a2", ...cleared }],
    ["moved, with no link", "Beta Ltd", note({ customerId: undefined }), cleared],
    ["the wrong link comes off, and the address is that record's", "Beta Ltd", note({ customer: "Beta Ltd" }), { customer_id: "b", ...cleared }],
    ["the wrong link comes off, and the address is its own", "Beta Ltd", note({ customer: "Beta Ltd", email: "site@beta.example" }), { customer_id: "b" }],
    ["the same customer", "Alpha Ltd", note(), {}],
    ["the same customer, written another way", "ALPHA, Ltd.", note(), {}],
    ["the same customer, with no link", "Alpha Limited", note({ customerId: undefined }), {}],
  ])("%s", async (_what, name, before, columns) => {
    const change = await noteAfterEdit(name, before);
    expect(change.columns).toEqual(columns);
    expect(change.patch.email).toBe("customer_email" in columns ? "" : undefined);
  });

  it("lets a note through only when it isn't the linked record's own", async () => {
    const wrong = { ref: "DLN-1", customer: "Beta Ltd", customerId: "a" };
    expect(await linkedToAnother(wrong, " OFFICE@alpha.example")).toContain("made out to Beta Ltd but linked to Alpha Ltd");
    expect(await linkedToAnother(wrong, "site@beta.example")).toBeNull();
    db.error = { code: "500" };
    await expect(linkedToAnother(wrong, "site@beta.example")).rejects.toThrow("couldn't be checked");
  });
});
