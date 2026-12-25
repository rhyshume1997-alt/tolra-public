// @vitest-environment jsdom
/**
 * BOUNDARY (module 4, Invoices / Delivery notes / Purchase orders): lib/invoices/use-module4-list.ts, the order of a list's reads.
 * Inputs: reads answered by hand. Outputs: what reaches the screen and the cache. Must not change: a read begun before a change, or before a
 * newer read, never does; a failed read leaves no rows and no cached list.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { beginModule4Read, clearInvoiceListCache, noteModule4Change, readModule4Cache, writeModule4Cache } from "@/lib/invoices/invoice-cache";
import { type Module4Read, useModule4List } from "@/lib/invoices/use-module4-list";

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

type Rows = string[];
type Pending = { answer: (rows: Rows) => Promise<void>; fail: () => Promise<void> };
const EMPTY: Rows = [];
let reads: Pending[] = [];
let list!: ReturnType<typeof useModule4List<Rows>>;
let root: Root | null = null;
/** The read begun before the page was drawn, for the next visit. */
let begun: Module4Read<Rows> | null = null;

function read(): Promise<Rows> {
  return new Promise((resolve, reject) => {
    reads.push({
      answer: (rows) => act(async () => { resolve(rows); }),
      fail: () => act(async () => { reject(new Error("timeout")); }),
    });
  });
}
function Probe({ orgId }: { orgId: string }) {
  list = useModule4List<Rows>({ orgId, scope: "invoices", empty: EMPTY, read, whenFailed: () => EMPTY, failedText: "Couldn't load invoices.", take: () => { const mine = begun; begun = null; return mine; }, keep: (shown, fresh) => (shown.join() === fresh.join() ? shown : fresh) });
  return null;
}
async function visit(orgId = "org-a") {
  root = createRoot(document.createElement("div"));
  await act(async () => root!.render(createElement(Probe, { orgId })));
}
async function leave() {
  await act(async () => root?.unmount());
  root = null;
}
const cached = (scope = "invoices", orgId = "org-a") => readModule4Cache<Rows>(orgId, scope);

beforeEach(() => {
  clearInvoiceListCache();
  reads = [];
  begun = null;
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(async () => {
  await leave();
  vi.restoreAllMocks();
});

describe("a visit", () => {
  it("shows nothing until the first read, then keeps it for the next visit, which shows it as updating until its own read lands", async () => {
    await visit();
    expect(list).toMatchObject({ value: [], loading: true, updating: false });
    await reads[0].answer(["a"]);
    expect(list).toMatchObject({ value: ["a"], loading: false, updating: false, loadError: null });
    await leave();

    await visit();
    expect(list).toMatchObject({ value: ["a"], loading: false, updating: true });
    await reads[1].answer(["a", "b"]);
    expect(list).toMatchObject({ value: ["a", "b"], loading: false, updating: false });
    expect(cached()).toEqual(["a", "b"]);
  });

  it("drops the cached rows and says so when the first read fails; Retry reads again", async () => {
    writeModule4Cache("org-a", "invoices", ["old"]);
    await visit();
    expect(list.value).toEqual(["old"]);
    await reads[0].fail();
    expect(list).toMatchObject({ value: [], loading: false, updating: false, loadError: "Couldn't load invoices." });
    expect(cached()).toBeNull();

    let answer: Rows | null | undefined;
    await act(async () => { void list.reload().then((rows) => { answer = rows; }); });
    await reads[1].answer(["new"]);
    expect(answer).toEqual(["new"]);
    expect(list).toMatchObject({ value: ["new"], loadError: null });
  });
});

describe("the order of reads and changes", () => {
  it("makes a read again when something was changed while it was on its way", async () => {
    writeModule4Cache("org-a", "invoices", ["unpaid"]);
    await visit();
    await act(async () => list.patch(() => ["paid"]));
    expect(list.value).toEqual(["paid"]);

    await reads[0].answer(["unpaid"]);
    expect(list.value).toEqual(["paid"]);
    expect(cached()).toBeNull();
    expect(reads).toHaveLength(2);

    await reads[1].answer(["paid", "and one more"]);
    expect(list).toMatchObject({ value: ["paid", "and one more"], updating: false });
    expect(cached()).toEqual(["paid", "and one more"]);
  });

  it("never lets an older read overwrite a newer one; whoever asked for the older one gets the newer answer", async () => {
    await visit();
    await reads[0].answer(["first"]);
    const answers: Array<Rows | null> = [];
    await act(async () => { void list.reload().then((rows) => answers.push(rows)); });
    await act(async () => { void list.reload().then((rows) => answers.push(rows)); });
    await reads[2].answer(["newest"]);
    expect(list).toMatchObject({ value: ["newest"], loading: false });
    await reads[1].answer(["older"]);
    expect(list.value).toEqual(["newest"]);
    expect(cached()).toEqual(["newest"]);
    expect(answers).toEqual([["newest"], ["newest"]]);
  });

  it("shows no error for an older read that failed after a newer one landed", async () => {
    await visit();
    await act(async () => { void list.reload(); });
    await reads[1].answer(["newest"]);
    await reads[0].fail();
    expect(list).toMatchObject({ value: ["newest"], loadError: null });
    expect(cached()).toEqual(["newest"]);
  });

  it("does not keep the answer of a page that was left: a change on another page may have come since", async () => {
    await visit();
    await leave();
    noteModule4Change("org-a");
    await reads[0].answer(["before the change"]);
    expect(cached()).toBeNull();
  });
});

describe("a change", () => {
  it("drops all three cached lists of the company, and no other company's", async () => {
    await visit();
    await reads[0].answer(["a"]);
    for (const scope of ["delivery_notes", "purchase_orders"]) writeModule4Cache("org-a", scope, ["x"]);
    writeModule4Cache("org-b", "invoices", ["theirs"]);

    await act(async () => list.patch((rows) => [...rows, "b"]));
    for (const scope of ["invoices", "delivery_notes", "purchase_orders"]) expect(cached(scope), scope).toBeNull();
    expect(cached("invoices", "org-b")).toEqual(["theirs"]);
    expect(list.value).toEqual(["a", "b"]);
  });

  it("drops them too when all that is known is that something may have been saved, and before a reload", async () => {
    await visit();
    await reads[0].answer(["a"]);
    await act(async () => list.changed());
    expect(cached()).toBeNull();

    writeModule4Cache("org-a", "purchase_orders", ["x"]);
    await act(async () => { void list.reload(); });
    expect(cached("purchase_orders")).toBeNull();
  });
});

describe("a read begun before the page was drawn", () => {
  function begin() {
    let first!: (rows: Rows) => void;
    let answer!: (rows: Rows) => void;
    let fail!: () => void;
    const firstRows = new Promise<Rows>((resolve) => { first = resolve; });
    const every = new Promise<Rows>((resolve, reject) => { answer = resolve; fail = () => reject(new Error("timeout")); });
    begun = { ...beginModule4Read(), first: firstRows, answer: every };
    return { first: (rows: Rows) => act(async () => first(rows)), answer: (rows: Rows) => act(async () => answer(rows)), fail: () => act(async () => fail()) };
  }

  it("is this visit's read: nothing else is asked, and a reload asks as ever", async () => {
    const early = begin();
    await visit();
    await early.answer(["a"]);
    expect(list).toMatchObject({ value: ["a"], loading: false, updating: false });
    expect(cached()).toEqual(["a"]);
    expect(reads).toHaveLength(0);
    await act(async () => { void list.reload(); });
    expect(reads).toHaveLength(1);
  });

  it("its first part goes on an empty screen as updating, never into the cache, and never over the answer or a kept list", async () => {
    let early = begin();
    await visit();
    await early.first(["newest"]);
    expect(list).toMatchObject({ value: ["newest"], loading: false, updating: true });
    expect(cached()).toBeNull();
    await early.answer(["newest", "older"]);
    expect(list).toMatchObject({ value: ["newest", "older"], loading: false, updating: false });
    await leave();

    early = begin();
    await visit();
    await early.first(["newest"]);
    expect(list).toMatchObject({ value: ["newest", "older"], updating: true });
    await early.answer(["all"]);
    await leave();

    clearInvoiceListCache();
    early = begin();
    await visit();
    await early.answer(["all"]);
    await early.first(["late"]);
    expect(list).toMatchObject({ value: ["all"], updating: false });
  });

  it("rows from before a change made since it began are never used: the list is read again", async () => {
    const early = begin();
    noteModule4Change("org-a");
    await visit();
    await early.first(["before"]);
    expect(list).toMatchObject({ value: [], loading: true });
    await early.answer(["before"]);
    expect(list).toMatchObject({ value: [], loading: true });
    expect(cached()).toBeNull();
    await reads[0].answer(["after"]);
    expect(list).toMatchObject({ value: ["after"], loading: false });
  });

  it("when it failed the page asks once itself, and says only what that brings", async () => {
    const early = begin();
    await visit();
    await early.fail();
    expect(list).toMatchObject({ loading: true, loadError: null });
    expect(reads).toHaveLength(1);
    await reads[0].fail();
    expect(list).toMatchObject({ value: [], loading: false, loadError: "Couldn't load invoices." });
    expect(reads).toHaveLength(1);
  });

  it("a fresh list that says the same leaves the very list that is on the screen", async () => {
    const kept = ["a", "b"];
    writeModule4Cache("org-a", "invoices", kept);
    const early = begin();
    await visit();
    await early.answer(["a", "b"]);
    expect(list.value).toBe(kept);
    expect(list.updating).toBe(false);
  });
});
