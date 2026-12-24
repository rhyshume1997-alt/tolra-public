/**
 * BOUNDARY (Sales Orders and Delivery notes): the link from a document to its customer record (lib/customer-link.ts). Pins: a link follows the name saved
 * from Edit only to the one record with that name, and is cleared when that isn't certain; a document with no link gets none; who a document is really
 * linked to is read again before it is e-mailed; "the same name" is the rule the import links by; a note moved to another customer loses the old one's
 * address. No network, made-up names only.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ rows: [] as Array<{ id: string; name: string; email?: string; org?: string }>, error: null as unknown, namesFail: false, patterns: [] as string[] }));
vi.mock("@/lib/supabase", () => ({ supabase: { from: () => ({ select: () => ({ eq: (column: string, value: string) => {
  // Every record is of company "o-1" unless it says otherwise.
  const rows = db.rows.map((row) => ({ ...row, organization_id: row.org ?? "o-1" })).filter((row) => row[column as "id"] === value);
  return {
    limit: async () => ({ data: rows, error: db.error }),
    // The names are narrowed by the code itself, so this gives back every record of the company, as a wide pattern might.
    ilike: (_name: string, pattern: string) => { db.patterns.push(pattern); return { order: () => ({ range: async (from: number, to: number) => (db.namesFail ? { data: null, error: { code: "500" } } : { data: rows.slice(from, to + 1), error: null }) }) }; },
  };
} }) }) } }));
vi.mock("@/lib/customers", () => ({ fetchCustomers: async () => { if (db.error) throw db.error; return db.rows; } }));

import { linkAfterEdit, linkForName, linkedToAnother, noteAfterEdit } from "@/lib/customer-link";
import { deliveryNoteLeftOut } from "@/lib/delivery-notes/delivery-notes-email";

beforeEach(() => { db.error = null; db.namesFail = false; db.patterns = []; db.rows = [{ id: "a", name: "Alpha Ltd" }, { id: "b", name: "Beta Ltd" }, { id: "t1", name: "Twin Ltd" }, { id: "t2", name: "twin ltd " }]; });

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

  it("two customers that match: the one with exactly the name wins, untouched or picked, and neither is guessed", () => {
    const rows = [{ id: "a", name: "Pike Ltd" }, { id: "a2", name: "Pike Limited" }, { id: "b", name: "Beta Ltd" }];
    expect(linkForName("Pike Limited", "a", rows, "PIKE Limited ")).toBe("a2");
    expect(linkForName("Pike Limited", "a", [...rows, { id: "a3", name: "PIKE LIMITED" }], "Pike Limited"), "two with the exact name").toBeNull();
    expect(linkForName("Pike Limited", "a2", rows, "Pike Limited")).toBeUndefined();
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

describe("another record has exactly the document's name", () => {
  const order = { ref: "SO-1", customer: "Pike Limited", customerId: "a" };
  beforeEach(() => { db.rows = [{ id: "a", name: "Pike Ltd" }, { id: "a2", name: " PIKE Limited" }]; });

  it("can't be e-mailed, and Edit then Save with the name untouched moves the link to that record", async () => {
    expect(await linkedToAnother(order)).toMatch(/^SO-1: It is made out to Pike Limited but linked to Pike Ltd\. Correct the customer first/);
    expect(await linkAfterEdit("Pike Limited", "a", "Pike Limited")).toEqual({ columns: { customer_id: "a2" }, patch: { customerId: "a2" } });
    expect(await linkedToAnother({ ...order, customerId: "a2" })).toBeNull();
    // Several delivery notes together are held to the same.
    expect(deliveryNoteLeftOut(order, db.rows)).toContain("made out to Pike Limited but linked to Pike Ltd");
    expect(deliveryNoteLeftOut({ ...order, customerId: "a2" }, db.rows)).toBeNull();
    expect(deliveryNoteLeftOut(order, db.rows.slice(0, 1))).toBeNull();
  });

  it("one in another company, or one that only matches by the import's rule, changes nothing", async () => {
    db.rows[1].org = "o-2";
    expect(await linkedToAnother(order)).toBeNull();
    db.rows[1] = { id: "a2", name: "Pike (Limited)" };
    expect(await linkedToAnother(order)).toBeNull();
  });

  it("is looked for only when the names differ, with the name's own wildcards escaped; a failed read is never taken for none", async () => {
    db.namesFail = true;
    expect(await linkedToAnother({ ...order, customer: "PIKE ltd " })).toBeNull();
    expect(db.patterns).toEqual([]);
    await expect(linkedToAnother(order)).rejects.toThrow("couldn't be checked");
    db.namesFail = false;
    db.rows[0].name = "50% Pike_Tools Ltd";
    await linkedToAnother({ ...order, customer: "50% Pike_Tools Limited" });
    expect(db.patterns.at(-1)).toBe("%50\\% pike\\_tools limited%");
  });
});

describe("a delivery note's own address", () => {
  beforeEach(() => { db.rows = [{ id: "a", name: "Alpha Ltd", email: "Office@alpha.example" }, { id: "a2", name: "Alpha Limited", email: "x@alpha2.example" }, { id: "b", name: "Beta Ltd", email: "office@beta.example" }, { id: "c", name: "Gable Ltd", email: "" }]; });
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
    ["moved to the other of two alike, with no link", "Alpha Limited", note({ customerId: undefined }), cleared],
    ["the same customer, with no link", "ALPHA, Ltd.", note({ customerId: undefined }), {}],
    ["linked to the other of two alike, name untouched, and the address is that one's", "Alpha Limited", note({ customer: "Alpha Limited" }), { customer_id: "a2", ...cleared }],
    ["linked to the other of two alike, name untouched, and the address is its own", "Alpha Limited", note({ customer: "Alpha Limited", email: "site@alpha2.example" }), { customer_id: "a2" }],
    ["the wrong link comes off a record with no address, so nobody can tell whose this is", "Beta Ltd", note({ customer: "Beta Ltd", customerId: "c", email: "site@beta.example" }), { customer_id: "b", ...cleared }],
    ["the wrong link comes off a record that isn't there", "Beta Ltd", note({ customer: "Beta Ltd", customerId: "gone", email: "site@beta.example" }), { customer_id: "b", ...cleared }],
    ["the wrong link comes off, and there is no address", "Beta Ltd", note({ customer: "Beta Ltd", customerId: "c", email: "" }), { customer_id: "b" }],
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
