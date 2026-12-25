// @vitest-environment jsdom
/**
 * BOUNDARY (tests, module 7, Shell): the list pages' reads begun at a tap and read ahead (lib/list-read.ts and the pages that use it, lib/approval-early-read.ts).
 * Inputs: a pretend database that counts what it is asked. Output: pass/fail.
 * Proves: the page takes the read begun at the tap instead of asking again; it asks by itself when that read failed or something was changed since; what is
 * read ahead is kept only when it is complete, unchanged and nothing is kept yet; delivery notes are asked for by column.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Answer = { data: unknown; error: unknown };
const h = vi.hoisted(() => ({
  asked: [] as Array<{ table: string; columns: string }>,
  tables: {} as Record<string, Array<Record<string, unknown>>>,
  /** The next answers of a table, before its rows. */
  first: {} as Record<string, Answer[]>,
  gate: null as Promise<void> | null,
  creditsFail: false,
}));
vi.mock("@/lib/supabase", () => {
  const from = (table: string) => {
    let range: [number, number] = [0, 999];
    let columns = "";
    const answer = async (): Promise<Answer> => {
      h.asked.push({ table, columns });
      const next = h.first[table]?.shift();
      await h.gate;
      return next ?? { data: (h.tables[table] ?? []).slice(range[0], Math.min(range[1] + 1, range[0] + 1_000)), error: null };
    };
    const query: Record<string, unknown> = { then: (ok: (a: Answer) => unknown, bad: (e: unknown) => unknown) => answer().then(ok, bad) };
    for (const step of ["order", "eq", "in", "or", "limit", "not", "abortSignal"]) query[step] = () => query;
    query.select = (value: string) => { columns = value; return query; };
    query.range = (start: number, end: number) => { range = [start, end]; return query; };
    return query;
  };
  return { isSupabaseConfigured: true, supabase: { from, rpc: () => { const call: Promise<Answer> & { abortSignal?: () => unknown } = Promise.resolve(h.creditsFail ? { data: null, error: { message: "timeout" } } : { data: [], error: null }); call.abortSignal = () => call; return call; }, auth: { getUser: async () => ({ data: { user: null }, error: null }), getSession: async () => ({ data: { session: null } }) } } };
});

import { approvalChanges, clearApprovalCache } from "@/lib/approval-cache";
import { earlyRead as approvalRead, takeApprovals } from "@/lib/approval-early-read";
import { customersForVisit } from "@/lib/customers/early-read";
import { DELIVERY_NOTE_COLUMNS, readDeliveryNotes } from "@/lib/delivery-notes/read-delivery-notes";
import { clearDirectoryCache, directoryChanges, invalidateDirectoryCache } from "@/lib/directory-cache";
import { cancelEarlyRead, earlyReadsFor, startEarlyRead } from "@/lib/early-read";
import { EARLY_READ_PAGES } from "@/lib/early-read-pages";
import { clearInvoiceListCache, noteModule4Change, readModule4Cache, writeModule4Cache } from "@/lib/invoices/invoice-cache";
import { forgetKeptLists } from "@/lib/kept-lists";
import type { ListClient } from "@/lib/list-read";
import { earlyRead as ordersRead, purchaseOrdersForVisit } from "@/lib/purchase-orders/early-read";
import { clearSalesCache } from "@/lib/quotes/sales-cache";
import { rfqsBegun } from "@/lib/rfq/early-read";
import { suppliersForVisit } from "@/lib/suppliers/early-read";
import { supabase } from "@/lib/supabase";

const OWNER = "org-a:ann";
const person = { owner: OWNER, orgId: "org-a", userId: "ann", role: "admin" };
const visit = (path: string) => ({ ...person, path, params: new URLSearchParams() });
const order = (i: number) => ({ id: `po-${i}`, po_number: `PO-${i}`, supplier: "Made Up Metals", status: "draft", total: 1, order_date: "2026-01-01" });
const settle = () => new Promise((done) => setTimeout(done, 5));
const asks = (table: string) => h.asked.filter((entry) => entry.table === table).length;
/** The person taps that menu item. */
async function tap(path: string) {
  earlyReadsFor(person);
  startEarlyRead(path);
  await vi.waitFor(() => expect(h.asked.length).toBeGreaterThan(0));
}
const failed: Answer = { data: null, error: { code: "57014", message: "timeout" } };

beforeEach(() => {
  h.asked = []; h.first = {}; h.gate = null;
  h.tables = { purchase_orders: [order(1), order(2)], delivery_notes: [{ id: "d1", dn_number: "DN-1", customer: "Made Up Ltd", status: "draft" }], suppliers: [{ id: "s1", name: "Made Up Metals" }] };
  clearInvoiceListCache(); clearDirectoryCache(); clearApprovalCache();
});
afterEach(() => { cancelEarlyRead(); });

describe("the read begun at the tap", () => {
  const own = vi.fn(async () => "asked by the page" as never);
  beforeEach(() => own.mockClear());

  it("is the one the page uses: nothing is asked twice, and it is used once", async () => {
    await tap("/purchase-orders");
    expect((await purchaseOrdersForVisit(OWNER, own)).rows.map((row) => row.id)).toEqual(["po-1", "po-2"]);
    expect(own).not.toHaveBeenCalled();
    expect(await purchaseOrdersForVisit(OWNER, own)).toBe("asked by the page");
  });

  it("is never given to another person or company", async () => {
    await tap("/purchase-orders");
    expect(await purchaseOrdersForVisit("org-b:ann", own)).toBe("asked by the page");
  });

  it("that failed is asked again by the page, without a word", async () => {
    h.first.purchase_orders = [failed, failed];
    await tap("/purchase-orders");
    expect(await purchaseOrdersForVisit(OWNER, own)).toBe("asked by the page");
  });

  it("is not used when something was changed after it began, before the page took it or while the page waited", async () => {
    await tap("/purchase-orders");
    noteModule4Change("org-a");
    expect(await purchaseOrdersForVisit(OWNER, own)).toBe("asked by the page");

    let open!: () => void;
    h.gate = new Promise((done) => { open = done; });
    h.asked = [];
    await tap("/suppliers");
    const list = suppliersForVisit(OWNER, own);
    invalidateDirectoryCache("org-a", "suppliers"); // a supplier saved
    open();
    expect(await list).toBe("asked by the page");
  });

  it.each([
    ["a customer was saved", () => invalidateDirectoryCache("org-a", "customers")],
    ["an invoice, a payment or a credit note was changed: the credits are made of those", () => noteModule4Change("org-a")],
  ])("the customers and their credits are read again when %s after it began", async (_what, happens) => {
    h.tables.customers = [{ id: "c1", name: "Made Up Ltd" }];
    await tap("/customers");
    expect((await customersForVisit(OWNER, own))[1]).toMatchObject({ status: "loaded" });
    let open!: () => void;
    h.gate = new Promise((done) => { open = done; });
    h.asked = [];
    await tap("/customers");
    const list = customersForVisit(OWNER, own);
    happens();
    open();
    expect(await list).toBe("asked by the page");
  });

  it("credits that could not be read ahead are not passed on as the page's answer: it asks once itself", async () => {
    h.tables.customers = [{ id: "c1", name: "Made Up Ltd" }];
    h.creditsFail = true;
    await tap("/customers");
    const list = await customersForVisit(OWNER, own);
    h.creditsFail = false;
    expect(list).toBe("asked by the page");
  });

  it("every customer or supplier saved, and everything dropped, counts as a change", () => {
    const before = directoryChanges();
    invalidateDirectoryCache("org-a", "customers");
    invalidateDirectoryCache(null, "customers");
    clearDirectoryCache();
    expect(directoryChanges()).toBe(before + 3);
  });
});

describe("Needs Approval", () => {
  it("takes the answers begun at the tap, with the count of changes they were read under", async () => {
    vi.stubGlobal("fetch", async () => ({ ok: true, json: async () => ({ resend: true, admin: true }) }));
    await tap("/approval");
    const asked = takeApprovals(OWNER);
    expect((await asked!.list).asOf).toBe(approvalChanges());
    expect(takeApprovals(OWNER)).toBeNull();
    vi.unstubAllGlobals();
  });

  it("a read that was stopped asks nothing more, even when something is changed", async () => {
    vi.stubGlobal("fetch", async () => ({ ok: true, json: async () => ({}) }));
    let open!: () => void;
    h.gate = new Promise((done) => { open = done; });
    const stop = new AbortController();
    approvalRead.ask(visit("/approval"), stop.signal);
    await settle();
    const before = h.asked.length;
    stop.abort();
    clearApprovalCache();
    open();
    await settle();
    expect(h.asked).toHaveLength(before);
    vi.unstubAllGlobals();
  });
});

describe("RFQ", () => {
  const TABLES = ["rfqs", "quotes", "inbound_emails"];
  beforeEach(() => { h.tables.rfqs = [{ id: "r1", customer: "Made Up Ltd" }]; });

  it("the read begun at the tap asks exactly what the page asks", async () => {
    await tap("/rfq");
    const parts = await rfqsBegun(OWNER);
    expect(parts?.[0].rows).toHaveLength(1);
    const page = readFileSync(path.resolve(__dirname, "../../app/(dashboard)/rfq/page.tsx"), "utf8");
    expect(h.asked.map(({ table }) => table).sort()).toEqual([...TABLES].sort());
    for (const { table, columns } of h.asked) expect(page).toContain(`from("${table}").select("${columns}")`);
  });

  it.each([
    ["something was saved on Quotes, RFQ or Sales Orders since", async () => { await tap("/rfq"); clearSalesCache("org-a"); }],
    ["a part of it failed", async () => { h.first.inbound_emails = [failed]; await tap("/rfq"); }],
  ])("the page asks by itself when %s", async (_when, happens) => {
    await happens();
    expect(await rfqsBegun(OWNER)).toBeNull();
  });
});

describe("a list read ahead", () => {
  const ahead = (signal = new AbortController().signal) => ordersRead.ahead!.read(visit("/purchase-orders"), signal);
  const kept = () => readModule4Cache<Array<{ id: string }>>("org-a", "purchase_orders");

  it("goes where the page keeps last visit's rows, and is not needed while that has any", async () => {
    expect(ordersRead.ahead!.needed(visit("/purchase-orders"))).toBe(true);
    await ahead();
    expect(kept()?.map((row) => row.id)).toEqual(["po-1", "po-2"]);
    expect(ordersRead.ahead!.needed(visit("/purchase-orders"))).toBe(false);
  });

  it("is not kept when there is more of it than one answer holds: a part never passes for the list", async () => {
    h.tables.purchase_orders = Array.from({ length: 1_001 }, (_, i) => order(i));
    await ahead();
    expect(kept()).toBeNull();
  });

  it.each([
    ["something was changed meanwhile", () => noteModule4Change("org-a")],
    ["the person has left", () => forgetKeptLists()],
  ])("is not kept when %s", async (_what, happens) => {
    let open!: () => void;
    h.gate = new Promise((done) => { open = done; });
    const reading = ahead();
    await settle();
    happens();
    open();
    await reading;
    expect(kept()).toBeNull();
  });

  it("never replaces what a visit has kept meanwhile", async () => {
    let open!: () => void;
    h.gate = new Promise((done) => { open = done; });
    const reading = ahead();
    await settle();
    writeModule4Cache("org-a", "purchase_orders", [{ id: "newer" }]);
    open();
    await reading;
    expect(kept()).toEqual([{ id: "newer" }]);
  });
});

describe("delivery notes", () => {
  it("are asked for by column, and in full where the database lacks one", async () => {
    const { rows } = await readDeliveryNotes(supabase as ListClient);
    expect(rows).toHaveLength(1);
    expect(h.asked.map((entry) => entry.columns)).toEqual([DELIVERY_NOTE_COLUMNS]);
    h.asked = [];
    h.first.delivery_notes = [{ data: null, error: { code: "42703", message: "column delivery_notes.tax_date does not exist" } }];
    expect((await readDeliveryNotes(supabase as ListClient)).rows).toHaveLength(1);
    expect(h.asked.map((entry) => entry.columns)).toEqual([DELIVERY_NOTE_COLUMNS, "*"]);
  });

  it("that can't be read are an error, never an empty list", async () => {
    h.first.delivery_notes = [failed];
    await expect(readDeliveryNotes(supabase as ListClient)).rejects.toMatchObject({ code: "57014" });
    expect(asks("delivery_notes")).toBe(1);
  });
});

it("every list page here is one whose read can begin at the tap", () => {
  for (const path of ["/purchase-orders", "/delivery-notes", "/customers", "/suppliers", "/rfq", "/approval"]) expect(Object.keys(EARLY_READ_PAGES)).toContain(path);
});
