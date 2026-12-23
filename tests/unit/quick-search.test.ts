/**
 * BOUNDARY (module 7, Shell: quick search rules, lib/quick-search.ts and lib/quick-search-open.ts).
 * Inputs: the real page rules (lib/destinations) and a stand-in database client that records every read.
 * Outputs: proof of who gets which categories (and that the others are never queried), that every read is bounded, names the company and asks for
 * no amount, that typed text can't change the filter, and that one category failing doesn't hide the rest.
 * Must not change: a new category joins the role table below; the finance tables stay out of the workshop's and the viewer's reads.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { canOpenDestination } from "@/lib/destinations";
import {
  CATEGORY_TIMEOUT_MS, QUICK_CATEGORIES, RESULTS_PER_CATEGORY, anyColumnIs, anyColumnLike, openCategories, quotedContains, runQuickSearch,
  type QuickClient,
} from "@/lib/quick-search";
import { quickSearchShortcut } from "@/lib/quick-search-open";
import type { UserRole } from "@/types";

const SALES_ORDERS_ON = ["sales-orders:on"];
const categoriesFor = (activeRole: UserRole, hiddenSections: string[] = [], hiddenNav: string[] = SALES_ORDERS_ON) =>
  openCategories((href) => canOpenDestination(href, { activeRole, hiddenSections, hiddenNav }));
const keysFor = (...args: Parameters<typeof categoriesFor>) => categoriesFor(...args).map((category) => category.key);

type Read = { table: string; columns?: string; eq?: [string, string]; or?: string; limit?: number; signal?: AbortSignal };
/** `answers`: a table's rows, an Error, or "never" (no answer at all). */
function client(answers: Record<string, unknown[] | Error | "never"> = {}) {
  const reads: Read[] = [];
  const db = {
    from(table: string) {
      const read: Read = { table };
      reads.push(read);
      const query = {
        select(columns: string) { read.columns = columns; return query; },
        eq(column: string, value: string) { read.eq = [column, value]; return query; },
        or(filter: string) { read.or = filter; return query; },
        order() { return query; },
        limit(count: number) { read.limit = count; return query; },
        abortSignal(signal: AbortSignal) { read.signal = signal; return query; },
        then(done: (reply: unknown) => unknown) {
          const answer = answers[table] ?? [];
          if (answer === "never") return;
          done(answer instanceof Error ? { data: null, error: answer } : { data: answer, error: null });
        },
      };
      return query;
    },
  };
  return { db: db as unknown as QuickClient, reads };
}
const search = (db: QuickClient, typed: string, categories = categoriesFor("office"), org: string | null = "org-1") => runQuickSearch(db, org, typed, categories, new AbortController().signal);

afterEach(() => { vi.useRealTimers(); });

describe("who can search what", () => {
  const ALL = ["invoices", "quotes", "jobs", "sales_orders", "purchase_orders", "delivery_notes", "customers", "suppliers"];
  it("follows the pages each role can open", () => {
    expect(keysFor("admin")).toEqual(ALL);
    expect(keysFor("office")).toEqual(ALL);
    expect(keysFor("workshop")).toEqual(["jobs", "delivery_notes"]);
    expect(keysFor("viewer")).toEqual(["jobs"]);
  });
  it("leaves out a page an admin hid from the person, one hidden in Settings > Menu, and Sales Orders while it is off", () => {
    expect(keysFor("office", ["invoices", "customers"])).toEqual(ALL.filter((key) => key !== "invoices" && key !== "customers"));
    expect(keysFor("office", [], [...SALES_ORDERS_ON, "purchase-orders"])).not.toContain("purchase_orders");
    expect(keysFor("admin", [], [])).not.toContain("sales_orders");
    expect(keysFor("workshop", ["jobs"])).toEqual(["delivery_notes"]);
  });
  it.each(["workshop", "viewer"] as const)("%s: no finance record is even asked for", async (role) => {
    const { db, reads } = client();
    await search(db, "acme", categoriesFor(role));
    const tables = reads.map((read) => read.table);
    expect(tables.length).toBeGreaterThan(0);
    for (const table of ["invoices", "quotes", "purchase_orders", "sales_orders", "customers", "suppliers"]) expect(tables).not.toContain(table);
  });
  it("never asks for an amount, for anyone", () => {
    for (const { columns } of QUICK_CATEGORIES) expect(columns).not.toMatch(/\*|total|value|price|amount|vat|cost|balance|paid/i);
  });
});

describe("the reads", () => {
  it("each one names the company, is limited to six and can be cancelled", async () => {
    const { db, reads } = client();
    await search(db, "acme");
    expect(reads).toHaveLength(8);
    for (const read of reads) {
      expect(read.eq).toEqual(["organization_id", "org-1"]);
      expect(read.limit).toBe(6);
      expect(read.signal).toBeInstanceOf(AbortSignal);
    }
    expect(RESULTS_PER_CATEGORY).toBe(6);
  });
  it("reads nothing for one character, for spaces, without a company, or without a category", async () => {
    const { db, reads } = client();
    for (const typed of ["", " ", "a", "  a  "]) await search(db, typed);
    await search(db, "acme", categoriesFor("office"), null);
    await search(db, "acme", []);
    expect(reads).toEqual([]);
  });
  it("shows six at most, even if more came back", async () => {
    const { db } = client({ jobs: Array.from({ length: 9 }, (_, n) => ({ id: `j${n}`, job_no: `J-${n}`, customer: "Acme" })) });
    expect((await search(db, "acme")).groups[0].results).toHaveLength(6);
  });
  it("each result opens its record; the pages with no record link open the page, and say so", async () => {
    const { db } = client({
      invoices: [{ id: "i1", invoice_ref: null, customer: "Acme" }], quotes: [{ id: "q1", quote_ref: "QUO-1", customer: "Acme" }],
      jobs: [{ id: "j1", job_no: "J-1", customer: "Acme", description: "Bracket" }], sales_orders: [{ id: "s1", so_number: "SO-1" }],
      purchase_orders: [{ id: "p1", po_ref: "PO-1", supplier: "Steel Ltd" }], delivery_notes: [{ id: "d1", dn_number: "DN-1" }],
      customers: [{ id: "c1", name: "Acme" }], suppliers: [{ id: "u1", name: "Steel Ltd" }],
    });
    const { groups } = await search(db, "acme");
    expect(groups.map(({ results: [result] }) => [result.title, result.detail, result.href, result.opensList])).toEqual([
      ["Draft invoice", "Acme", "/invoices?invoice=i1", false],
      ["QUO-1", "Acme", "/quotes?quote=q1", false],
      ["J-1", "Acme \u00b7 Bracket", "/jobs?job=j1", false],
      ["SO-1", "", "/sales-orders?order=s1", false],
      ["PO-1", "Steel Ltd", "/purchase-orders?po=p1", false],
      ["DN-1", "", "/delivery-notes?note=d1", false],
      ["Acme", "", "/customers?customer=c1", false],
      ["Steel Ltd", "", "/suppliers", true],
    ]);
  });
  it("a category that fails, or never answers, is named and the rest still show", async () => {
    vi.useFakeTimers();
    const { db } = client({ quotes: new Error("refused"), invoices: "never", jobs: [{ id: "j1", job_no: "J-1", customer: "Acme" }] });
    const pending = search(db, "acme");
    await vi.advanceTimersByTimeAsync(CATEGORY_TIMEOUT_MS);
    const answer = await pending;
    expect(answer.failed).toEqual(["Invoices", "Quotes"]);
    expect(answer.allFailed).toBe(false);
    expect(answer.groups.map((group) => group.key)).toEqual(["jobs"]);
  });
  it("says when nothing could be read", async () => {
    const { db } = client({ jobs: new Error("offline") });
    expect(await search(db, "acme", categoriesFor("viewer"))).toEqual({ groups: [], failed: ["Jobs"], allFailed: true });
  });
});

describe("a record whose number is exactly what was typed", () => {
  type Job = { id: string; job_no: string; customer: string };
  const newer: Job[] = Array.from({ length: 12 }, (_, n) => ({ id: `new${n}`, job_no: `J-1000${n}`, customer: "Acme" }));
  /** A jobs table that keeps to the filter and the limit it is given, newest first; `exactly` stands in for the answer to the exact lookup. */
  function table(rows: Job[], exactly?: Error) {
    const reads: Read[] = [];
    const db = { from(name: string) {
      const read: Read = { table: name };
      reads.push(read);
      const query = {
        select: (columns: string) => { read.columns = columns; return query; }, eq: (column: string, value: string) => { read.eq = [column, value]; return query; },
        or: (filter: string) => { read.or = filter; return query; }, order: () => query, limit: (count: number) => { read.limit = count; return query; },
        abortSignal: (signal: AbortSignal) => { read.signal = signal; return query; },
        then(done: (reply: unknown) => unknown) {
          const [, any, typed] = /^job_no\.ilike\."(%?)(.*?)%?"/.exec(read.or!)!;
          if (!any && exactly) return done({ data: null, error: exactly });
          const wanted = typed.toLowerCase();
          done({ data: rows.filter(({ job_no }) => (any ? job_no.toLowerCase().includes(wanted) : job_no.toLowerCase() === wanted)).slice(0, read.limit), error: null });
        },
      };
      return query;
    } };
    return { db: db as unknown as QuickClient, reads };
  }
  const jobs = async (db: QuickClient, typed: string) => (await search(db, typed, categoriesFor("viewer"))).groups[0]?.results.map((result) => result.title);

  it.each(["J-1000", "j-1000", "  J-1000 "])("%j finds job J-1000, first, behind a dozen newer ones that contain it", async (typed) => {
    const { db, reads } = table([...newer, { id: "old", job_no: "J-1000", customer: "Acme" }]);
    expect(await jobs(db, typed)).toEqual(["J-1000", "J-10000", "J-10001", "J-10002", "J-10003", "J-10004"]);
    expect(reads).toHaveLength(2);
    for (const read of reads) expect([read.table, read.eq, read.limit, read.signal instanceof AbortSignal]).toEqual(["jobs", ["organization_id", "org-1"], 6, true]);
    expect(reads[1].or).toMatch(/^job_no\.ilike\."[^%]*"$/); // the number only, never the customer
  });
  it("one already among the six is moved to the top and shown once", async () => {
    const { db } = table([...newer.slice(0, 3), { id: "it", job_no: "J-1000", customer: "Acme" }, ...newer.slice(3)]);
    expect(await jobs(db, "J-1000")).toEqual(["J-1000", "J-10000", "J-10001", "J-10002", "J-10003", "J-10004"]);
  });
  it("fewer than six are all there are: it comes first with no second read", async () => {
    const { db, reads } = table([...newer.slice(0, 2), { id: "it", job_no: "J-1000", customer: "Acme" }]);
    expect(await jobs(db, "j-1000")).toEqual(["J-1000", "J-10000", "J-10001"]);
    expect(reads).toHaveLength(1);
  });
  it("if it can't be looked up the category is named as failed, never shown without it", async () => {
    expect(await search(table(newer, new Error("refused")).db, "J-1000", categoriesFor("viewer"))).toEqual({ groups: [], failed: ["Jobs"], allFailed: true });
  });
  it("is asked for in every category with a number of its own, each one a column already looked in", async () => {
    expect(Object.fromEntries(QUICK_CATEGORIES.map(({ key, numbers }) => [key, numbers]))).toEqual({
      invoices: ["invoice_ref"], quotes: ["quote_ref"], jobs: ["job_no"], sales_orders: ["so_number"], purchase_orders: ["po_ref", "po_number"], delivery_notes: ["dn_number"],
      customers: undefined, suppliers: undefined,
    });
    for (const { matches, numbers = [] } of QUICK_CATEGORIES) for (const column of numbers) expect(matches).toContain(column);
  });
  it("what was typed is only text there too", () => {
    expect(anyColumnIs(["po_ref", "po_number"], 'a,b"%_')).toBe('po_ref.ilike."a,b\\"\\\\%\\\\_",po_number.ilike."a,b\\"\\\\%\\\\_"');
  });
});

/** What PostgREST does with a quoted value, then what ILIKE does with the pattern: the literal text it looks for ("?" is any one character). */
function readBack(quoted: string): string {
  expect(quoted).toMatch(/^"(?:[^"\\]|\\[\s\S])*"$/); // one whole quoted value: nothing typed ends it early
  const pattern = quoted.slice(1, -1).replace(/\\([\s\S])/g, "$1");
  expect(pattern.startsWith("%") && pattern.endsWith("%")).toBe(true);
  return pattern.slice(1, -1).replace(/\\([\s\S])|([%_])/g, (_, escaped, wild) => escaped ?? (wild === "_" ? "?" : "<ANY>"));
}

describe("typed text is only ever text", () => {
  it.each([
    "acme", "Acme, Smith (UK) Ltd", 'Acme "Best" Co', "50%", "a_b", "back\\slash", "\\", '\\"', '",id.not.is.null', "x),or(id.not.is.null", "J-1.2:3", "O'Neil", "\u00a3 caf\u00e9",
  ])("%s is looked for as it was typed", (typed) => {
    expect(readBack(quotedContains(typed))).toBe(typed);
  });
  it("a star, which PostgREST always reads as a wildcard, matches one character and never everything", () => {
    expect(quotedContains("**")).toBe('"%__%"');
  });
  it("looks in each column with the same value", () => {
    expect(anyColumnLike(["job_no", "customer"], "a,b")).toBe('job_no.ilike."%a,b%",customer.ilike."%a,b%"');
  });
});

describe("Ctrl+K", () => {
  const press = (over: Record<string, unknown> = {}) => ({ key: "k", ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, defaultPrevented: false, target: null, ...over }) as Parameters<typeof quickSearchShortcut>[0];
  const none = () => false;
  it("opens with Ctrl or Cmd, capitals or not", () => {
    expect(quickSearchShortcut(press(), none)).toBe("open");
    expect(quickSearchShortcut(press({ ctrlKey: false, metaKey: true, key: "K" }), none)).toBe("open");
  });
  it("is left alone with other keys, and when something else has used it", () => {
    for (const over of [{ ctrlKey: false }, { key: "j" }, { altKey: true }, { shiftKey: true }, { defaultPrevented: true }]) expect(quickSearchShortcut(press(over), none)).toBeNull();
  });
  it("is left to a rich text field", () => {
    const target = { closest: (selector: string) => (selector.includes("contenteditable") ? {} : null) };
    expect(quickSearchShortcut(press({ target }), none)).toBeNull();
  });
  it("does nothing while a dialog is open", () => {
    expect(quickSearchShortcut(press(), () => true)).toBe("hold");
  });
});
