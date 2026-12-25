// @vitest-environment jsdom
/**
 * BOUNDARY (module 3, Quotes / Sales Orders / RFQs). Inputs: the three real pages, rendered over a fake in-memory database whose
 * answers can be held back. Output: pass/fail. Proves what a person sees on a return visit: the cached list is shown but can't be
 * used until a fresh read lands, links open the record as it is now, a failed refresh leaves no old rows, a saved change is never
 * put back by an older read, and every change saved on these pages drops the company's cached lists.
 * Must not change: the fake answers with the rows as they were when the request was made (that is what makes a slow read stale), and
 * press() does nothing inside an inert area, as in a browser (jsdom itself would let the click through). No network, no Supabase.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { act, createElement, type ComponentType } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;
type Answer = { data: unknown; error: unknown };

const fake = vi.hoisted(() => {
  const state = {
    tables: {} as Record<string, Record<string, unknown>[]>,
    held: new Set<string>(),
    waiting: [] as Array<{ table: string; go: () => void }>,
    failing: new Set<string>(),
    reads: [] as string[],
    writes: [] as string[],
    rpc: {} as Record<string, (args: Record<string, unknown>) => unknown>,
    toasts: [] as string[],
    redesign: false,
    org: "org-a",
  };
  const from = (table: string) => {
    const q = { eq: [] as Array<[string, unknown]>, is: [] as Array<[string, unknown]>, in: [] as Array<[string, unknown[]]>, range: null as null | [number, number], write: null as null | { kind: string; values: Record<string, unknown> }, one: false };
    const run = async (): Promise<Answer> => {
      const rows = (state.tables[table] ??= []);
      const match = rows.filter((row) => q.eq.every(([c, v]) => row[c] === v) && q.in.every(([c, v]) => v.includes(row[c])) && (!q.write || q.is.every(([c, v]) => (row[c] ?? null) === v)));
      if (q.write) {
        if (state.held.has(`${table} write`)) await new Promise<void>((go) => state.waiting.push({ table: `${table} write`, go }));
        state.writes.push(`${table} ${q.write.kind} ${JSON.stringify(q.write.values)}`);
        if (q.write.kind === "insert") rows.unshift({ id: `new-${rows.length}`, created_at: new Date().toISOString(), ...q.write.values });
        else for (const row of match) Object.assign(row, q.write.values);
        return { data: match.map((row) => ({ id: row.id })), error: null };
      }
      state.reads.push(table);
      if (state.failing.has(table)) return { data: null, error: { message: "boom", code: "XX000" } };
      let answer = structuredClone(match); // as the rows are now, however late the answer arrives
      if (q.range) answer = answer.slice(q.range[0], q.range[1] + 1);
      if (state.held.has(table)) await new Promise<void>((go) => state.waiting.push({ table, go }));
      return { data: q.one ? (answer[0] ?? null) : answer, error: null };
    };
    const builder: Record<string, unknown> = new Proxy({}, {
      get: (_target, key: string) => {
        if (key === "then") return (ok: (v: Answer) => unknown, bad: (e: unknown) => unknown) => run().then(ok, bad);
        return (...args: unknown[]) => {
          if (key === "eq") q.eq.push(args as [string, unknown]);
          else if (key === "is") q.is.push(args as [string, unknown]);
          else if (key === "filter" && args[1] === "in") q.in.push([args[0] as string, String(args[2]).slice(1, -1).split(",")]);
          else if (key === "in") q.in.push(args as [string, unknown[]]);
          else if (key === "range") q.range = args as [number, number];
          else if (key === "single" || key === "maybeSingle") q.one = true;
          else if (key === "update" || key === "insert") q.write = { kind: key, values: args[0] as Record<string, unknown> };
          return builder;
        };
      },
    });
    return builder;
  };
  const supabase = {
    from,
    rpc: async (name: string, args: Record<string, unknown>) => { state.writes.push(name); return { data: state.rpc[name]?.(args) ?? null, error: null }; },
    auth: { getUser: async () => ({ data: { user: { id: "u" } } }), getSession: async () => ({ data: { session: null } }) },
    storage: { from: () => ({ list: async () => ({ data: [], error: null }) }) },
  };
  return { state, supabase };
});
const db = fake.state;

vi.mock("@/lib/supabase", () => ({ supabase: fake.supabase, isSupabaseConfigured: true }));
vi.mock("@/lib/supabase-business", async (original) => ({ ...(await original<Record<string, unknown>>()), getCurrentOrganizationId: async () => fake.state.org }));
vi.mock("@/lib/use-user", () => {
  const useUser = () => ({ user: { id: "u" }, profile: { id: "u", role: "admin", secondary_role: null, organization_id: fake.state.org }, loading: false, error: null, activeRole: "admin", hasRole: () => true, hasAnyRole: () => true, session: null, hiddenSections: [], organizations: [] });
  return { useUser, useMaybeUser: useUser };
});
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, replace: () => {} }), usePathname: () => "/", useSearchParams: () => new URLSearchParams() }));
vi.mock("sonner", () => {
  const say = (kind: string) => (text: string) => { fake.state.toasts.push(`${kind}: ${text}`); };
  return { toast: { success: say("success"), error: say("error"), info: say("info"), warning: say("warning"), dismiss: () => {} } };
});
vi.mock("@/lib/audit", () => ({ auditEvent: async () => {} }));
vi.mock("@/lib/use-company-ui-switch", () => ({ useCompanyUiSwitch: (marker: string) => fake.state.redesign && marker.startsWith("ui-") }));

import QuotesPage from "@/app/(dashboard)/quotes/page";
import RfqPage from "@/app/(dashboard)/rfq/page";
import SalesOrdersPage from "@/app/(dashboard)/sales-orders/page";
import { INBOX_NEW_EVENT } from "@/lib/inbox-auto-check";
import { forgetKeptLists } from "@/lib/kept-lists";
import { clearSalesCache, readSalesCache, type SalesScope, writeSalesCache } from "@/lib/quotes/sales-cache";

let root: Root | null = null;
const settle = (ms = 20) => act(async () => { await new Promise((done) => setTimeout(done, ms)); });
async function open(page: ComponentType, url = "/") {
  window.history.replaceState(null, "", url);
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(createElement(page)));
  await settle();
}
async function leave() {
  await act(async () => root?.unmount());
  root = null;
  document.body.innerHTML = "";
}
/** Reads of this table are answered with the rows as they are now, but the answers only arrive on release. "<table> write" holds its saves instead. */
const hold = (table: string) => { db.held.add(table); };
async function release(table: string) {
  db.held.delete(table);
  // A list is read page by page and may be read again: let every answer that is waiting through until none is.
  for (let i = 0; i < 5; i += 1) {
    db.waiting.filter((w) => w.table === table).forEach((w) => w.go());
    db.waiting = db.waiting.filter((w) => w.table !== table);
    await settle();
  }
}
const buttons = (label: string) => [...document.querySelectorAll("button")].filter((b) => (b.getAttribute("aria-label") ?? b.textContent ?? "").trim() === label);
const usable = (el: Element | undefined) => Boolean(el) && !el!.closest("[inert]") && !(el as HTMLButtonElement).disabled;
/** What a real press does: nothing at all inside an inert area. */
async function press(el: Element | undefined) {
  if (!el) throw new Error("There is nothing to press");
  if (el.closest("[inert]")) return;
  await act(async () => { el.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
  await settle();
}
async function type(el: HTMLInputElement | HTMLTextAreaElement | null, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  await act(async () => { Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value); el!.dispatchEvent(new Event("input", { bubbles: true })); });
}
const dialog = () => document.querySelector('[role="dialog"]');
const updating = () => [...document.querySelectorAll('[role="status"]')].filter((el) => el.textContent === "Updating the list…").length;
const page = () => document.body.textContent ?? "";
const quoteSections = () => [...document.querySelectorAll("section[aria-label$=' quotes']")].map((s) => s.getAttribute("aria-label"));
const cachedScopes = () => (["quotes", "sales_orders", "rfqs"] as SalesScope[]).filter((scope) => readSalesCache("org-a", scope));

const now = new Date().toISOString();
const quote = (over: Row = {}): Row => ({ id: "q1", quote_ref: "QUO-0001", customer: "Acme", total_value: 100, status: "sent", description: "Part", created_at: now, updated_at: now, valid_until: "2099-01-01", vat_enabled: false, version: 1, ...over });
const order = (over: Row = {}): Row => ({ id: "so1", customer: "Acme", so_number: "SO-0001", customer_po: "PO-1", order_ref: "SO-0001", order_date: now.slice(0, 10), total_value: 100, vat_enabled: false, status: "open", converted_to_job_id: null, ...over });
const rfq = (over: Row = {}): Row => ({ id: "r1", customer: "Acme", email: "buyer@acme.example", description: "Bracket", status: "new", created_at: now, quantity: 1, estimated_value: 0, ...over });

const PAGES = [
  { name: "Quotes", page: QuotesPage, scope: "quotes", table: "quotes", rows: [quote()], text: "QUO-0001", acts: ["View", "Resend", "Export", "Select all 1 filtered"], stays: "New quote" },
  { name: "Sales orders", page: SalesOrdersPage, scope: "sales_orders", table: "sales_orders", rows: [order()], text: "PO-1", acts: ["View", "Edit", "Convert to Job", "Despatch", "Export", "Select all 1 filtered"], stays: "New sales order" },
  { name: "RFQs", page: RfqPage, scope: "rfqs", table: "rfqs", rows: [rfq()], text: "Bracket", acts: ["View", "Outstanding (1)"], stays: "New RFQ" },
] as const;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  Object.assign(db, { tables: {}, held: new Set(), waiting: [], failing: new Set(), reads: [], writes: [], rpc: {}, toasts: [], redesign: false, org: "org-a" });
  clearSalesCache();
  forgetKeptLists();
  window.localStorage.clear();
  window.matchMedia = ((media: string) => ({ matches: true, media, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  globalThis.fetch = (async () => ({ ok: false, status: 404, json: async () => ({}), text: async () => "" })) as unknown as typeof fetch;
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(async () => { await leave(); vi.restoreAllMocks(); });

describe.each(PAGES)("$name: a return visit while the fresh read is running", ({ page: Page, scope, table, rows, text, acts, stays }) => {
  it.each([false, true])("shows the cached list but nothing on it can be used until the fresh read lands (new look: %s)", async (redesign) => {
    db.redesign = redesign;
    db.tables = { [table]: rows.map((row) => ({ ...row })) };
    await open(Page);
    for (const label of acts) expect(usable(buttons(label)[0]), `${label} works once loaded`).toBe(true);
    expect(updating()).toBe(0);
    await leave();

    hold(table);
    await open(Page);
    expect(page()).toContain(text);
    expect(updating()).toBe(1);
    for (const label of acts) for (const button of buttons(label)) expect(usable(button), `${label} while updating`).toBe(false);
    for (const box of document.querySelectorAll("input[type=checkbox]")) expect(usable(box), "a tick box while updating").toBe(false);
    expect(usable(buttons(stays)[0]), `${stays} stays usable`).toBe(true);

    await release(table);
    expect(updating()).toBe(0);
    for (const label of acts) expect(usable(buttons(label)[0]), `${label} works again`).toBe(true);
  });

  it("a failed refresh shows the error with a working Retry and leaves no old rows, on screen or cached", async () => {
    db.tables = { [table]: rows.map((row) => ({ ...row })) };
    await open(Page);
    await leave();
    db.failing.add(table);
    await open(Page);
    expect(page()).toContain("Couldn't load");
    expect(page()).not.toContain(text);
    expect(updating()).toBe(0);
    expect(readSalesCache("org-a", scope)).toBeNull();
    db.failing.clear();
    await press(buttons("Retry")[0]);
    expect(page()).toContain(text);
    expect(usable(buttons("View")[0])).toBe(true);
  });

  it("another company never sees these rows", async () => {
    db.tables = { [table]: rows.map((row) => ({ ...row })) };
    await open(Page);
    await leave();
    db.org = "org-b";
    db.tables = { [table]: [] };
    hold(table);
    await open(Page);
    expect(page()).not.toContain(text);
    expect(updating()).toBe(0);
  });
});

describe("a change made on a return visit is not put back by the refresh (defect 1)", () => {
  it("Sales orders: Despatch waits for the refresh, then stays despatched", async () => {
    db.tables = { sales_orders: [order()] };
    await open(SalesOrdersPage);
    await leave();
    hold("sales_orders");
    await open(SalesOrdersPage);
    await press(buttons("Despatch")[0]);
    expect(db.writes).toEqual([]);
    await release("sales_orders");
    await press(buttons("Despatch")[0]);
    expect(db.writes).toEqual([]); // it asks first
    await press(buttons("Mark despatched")[0]);
    expect(db.tables.sales_orders[0].status).toBe("despatched");
    expect(document.querySelector("tbody")?.textContent).toContain("despatched");
  });

  it("Quotes: Mark Rejected can't be reached before the refresh lands", async () => {
    db.tables = { quotes: [quote()] };
    await open(QuotesPage);
    await leave();
    hold("quotes");
    await open(QuotesPage);
    await press(buttons("View")[0]);
    expect(dialog()).toBeNull();
  });
});

describe("the order of reads (defect 1): an older answer never replaces a newer one or a saved change", () => {
  it("the older of two overlapping reads finishes last: the newer list stays, on screen and cached", async () => {
    db.tables = { rfqs: [rfq()] };
    hold("rfqs");
    await open(RfqPage); // the older read: answered without the new RFQ
    const older = db.waiting.splice(0);
    db.held.clear();
    db.tables.rfqs.unshift(rfq({ id: "r2", description: "Flange" }));
    await act(async () => { window.dispatchEvent(new Event(INBOX_NEW_EVENT)); });
    await settle();
    expect(page()).toContain("Flange");
    older.forEach((w) => w.go());
    await settle(40);
    expect(page()).toContain("Flange");
    expect(readSalesCache<{ rfqs: Row[] }>("org-a", "rfqs")?.rfqs.map((r) => r.id)).toEqual(["r2", "r1"]);
  });

  it("the older read finishing first neither shows its rows nor ends the loading state", async () => {
    db.tables = { rfqs: [rfq()] };
    hold("rfqs");
    await open(RfqPage);
    const older = db.waiting.splice(0);
    await act(async () => { window.dispatchEvent(new Event(INBOX_NEW_EVENT)); });
    db.held.clear();
    older.forEach((w) => w.go());
    await settle();
    expect(page()).not.toContain("Bracket");
    db.waiting.splice(0).forEach((w) => w.go());
    await settle();
    expect(page()).toContain("Bracket");
  });

  it("a change saved while a reload is running: the reload asks again instead of putting the old status back", async () => {
    db.tables = { rfqs: [rfq()] };
    db.rpc.log_rfq_clarification = () => { db.tables.rfqs[0].status = "clarification"; return { rfq: { status: "clarification" }, moved: true }; };
    await open(RfqPage);
    await press(buttons("View")[0]);
    await press(buttons("Clarify")[0]);
    await press(buttons("Open in email app")[0]);
    hold("rfqs");
    await act(async () => { window.dispatchEvent(new Event(INBOX_NEW_EVENT)); }); // new mail: the list reloads behind the dialog
    await settle();
    await press(buttons("I’ve sent it")[0]);
    expect(db.tables.rfqs[0].status).toBe("clarification");
    await release("rfqs");
    expect(document.querySelector('[data-rfq-field="status"]')?.textContent).toMatch(/clarification/i);
    expect(readSalesCache<{ rfqs: Row[] }>("org-a", "rfqs")?.rfqs[0].status).toBe("clarification");
  });
});

describe("left while something was being saved, and opened again before the save was done", () => {
  it.each([
    { name: "Quotes", page: QuotesPage, table: "quotes", tables: () => ({ quotes: [quote()] }), tab: "Done (1)", saved: /rejected/i, save: async () => {
      await press(buttons("View")[0]);
      await press(buttons("Mark Rejected")[0]);
      await press(buttons("Confirm Rejected")[0]);
    } },
    { name: "Sales orders", page: SalesOrdersPage, table: "sales_orders", tables: () => ({ sales_orders: [order()] }), tab: "Done (1)", saved: /despatched/, save: async () => {
      await press(buttons("Despatch")[0]);
      await press(buttons("Mark despatched")[0]);
    } },
    { name: "RFQs", page: RfqPage, table: "rfqs", tables: () => ({ rfqs: [rfq()] }), tab: "Outstanding (2)", saved: /Bracket/, save: async () => {
      await press(buttons("New RFQ")[0]);
      await act(async () => { dialog()!.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
      await settle();
    } },
  ])("$name: the list becomes usable, with the saved change in it", async ({ page: Page, table, tables, tab, saved, save }) => {
    const saves = () => db.writes.filter((write) => write.startsWith(`${table} `));
    db.tables = tables();
    await open(Page);
    hold(`${table} write`);
    await save();
    expect(saves()).toEqual([]); // still on its way
    await leave();

    hold(table);
    await open(Page);
    expect(updating()).toBe(1);
    expect(buttons(tab)).toEqual([]);
    await release(`${table} write`); // saved now, by the page that has closed
    expect(saves()).toHaveLength(1);
    await release(table);
    expect(updating()).toBe(0);
    await press(buttons(tab)[0]);
    expect(usable(buttons("View")[0])).toBe(true);
    expect(page()).toMatch(saved);
  });
});

describe("every saved change drops the company's cached lists (defect 2)", () => {
  /** The other two lists are cached from an earlier visit; another company's cache must be left alone. */
  const cacheOthers = () => {
    for (const scope of ["quotes", "sales_orders", "rfqs"] as const) if (!readSalesCache("org-a", scope)) writeSalesCache("org-a", scope, []);
    writeSalesCache("org-b", "quotes", []);
    expect(cachedScopes()).toEqual(["quotes", "sales_orders", "rfqs"]);
  };
  const allDropped = () => {
    expect(cachedScopes()).toEqual([]);
    expect(readSalesCache("org-b", "quotes")).toEqual([]);
  };

  it("converting an order: Back shows no Despatch or Edit on the old row", async () => {
    db.tables = { sales_orders: [order()], jobs: [] };
    db.rpc.convert_sales_order = () => {
      Object.assign(db.tables.sales_orders[0], { status: "converted", converted_to_job_id: "j1" });
      db.tables.jobs.push({ id: "j1", job_no: "J-1" });
      return { job_id: "j1", job_no: "J-1", created: true };
    };
    await open(SalesOrdersPage);
    cacheOthers();
    await press(buttons("Convert to Job")[0]);
    allDropped();
    await leave();
    hold("sales_orders");
    await open(SalesOrdersPage);
    expect(buttons("Despatch")).toEqual([]);
    expect(page()).not.toContain("PO-1");
    await release("sales_orders");
    await press(buttons("All")[0]);
    expect(page()).toContain("PO-1");
    expect(buttons("Despatch")).toEqual([]);
    expect(db.tables.sales_orders[0].status).toBe("converted");
  });

  it.each(["Convert to Job", "Despatch"])("an order cancelled in another tab since: %s is refused, says so and shows it closed", async (label) => {
    db.tables = { sales_orders: [order()] };
    db.rpc.convert_sales_order = () => ({ job_id: "j1", job_no: "J-0001", created: true });
    await open(SalesOrdersPage);
    db.tables.sales_orders[0].status = "closed";
    await press(buttons(label)[0]);
    if (label === "Despatch") await press(buttons("Mark despatched")[0]);
    expect(db.writes).not.toContain("convert_sales_order");
    expect(db.tables.sales_orders[0].status).toBe("closed");
    expect(db.toasts).toEqual([label === "Despatch"
      ? "error: PO-1 wasn't marked as despatched, because it was cancelled, closed or changed since you opened the list. Refresh and check."
      : "error: PO-1: This order was cancelled or closed since you opened the list, so no job was made."]);
    expect(buttons("Convert to Job")).toEqual([]);
    expect(buttons("Despatch")).toEqual([]);
  });

  it("despatching several, one cancelled since: only the others go, and it says which did not", async () => {
    db.tables = { sales_orders: [order(), order({ id: "so2", so_number: "SO-0002", customer_po: "PO-2" }), order({ id: "so3", so_number: "SO-0003", customer_po: "PO-3" })] };
    await open(SalesOrdersPage);
    db.tables.sales_orders[1].status = "closed";
    Object.assign(db.tables.sales_orders[2], { status: "converted", converted_to_job_id: "j1" });
    await press(buttons("Select all 3 filtered")[0]);
    await press(buttons("Despatch Selected")[0]);
    await press(buttons("Mark despatched")[0]);
    expect(db.tables.sales_orders.map((row) => row.status)).toEqual(["despatched", "closed", "converted"]);
    expect(db.toasts).toEqual(["error: 1 marked as despatched. 2 weren't, because they were cancelled, closed or changed since you opened the list: PO-2, PO-3. Refresh and check."]);
  });

  it("an order whose state can't be read is not converted", async () => {
    db.tables = { sales_orders: [order()] };
    await open(SalesOrdersPage);
    db.failing.add("sales_orders");
    await press(buttons("Convert to Job")[0]);
    expect(db.writes).not.toContain("convert_sales_order");
    expect(db.toasts).toHaveLength(1);
  });

  it("despatching an order", async () => {
    db.tables = { sales_orders: [order()] };
    await open(SalesOrdersPage);
    cacheOthers();
    await press(buttons("Despatch")[0]);
    await press(buttons("Mark despatched")[0]);
    allDropped();
  });

  it("putting a despatched order back to open", async () => {
    db.tables = { sales_orders: [order({ status: "despatched" })] };
    await open(SalesOrdersPage);
    await press(buttons("Done (1)")[0]);
    cacheOthers();
    await press(buttons("Put back to open")[0]);
    await press([...dialog()!.querySelectorAll("button")].find((b) => b.textContent === "Put back to open"));
    expect(db.tables.sales_orders[0].status).toBe("open");
    allDropped();
  });

  it("adding an order's customer PO", async () => {
    db.tables = { sales_orders: [order({ customer_po: "" })] };
    db.rpc.set_sales_order_customer_po = () => ({ so_number: "PO-9", customer_po: "PO-9", job_no: null, job_updated: false });
    await open(SalesOrdersPage);
    cacheOthers();
    await press(buttons("Add customer PO to SO-0001")[0]);
    await type(document.querySelector<HTMLInputElement>('[aria-label="Customer PO"]'), "PO-9");
    await act(async () => { dialog()!.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    await settle();
    expect(db.writes).toContain("set_sales_order_customer_po");
    allDropped();
  });

  it("changing an order's customer PO, and saving its Edit box", async () => {
    db.tables = { sales_orders: [order({ updated_at: now })] };
    db.rpc.set_sales_order_customer_po = () => ({ changed: true, so_number: "PO-9", customer_po: "PO-9", job_no: null, job_updated: false });
    await open(SalesOrdersPage);
    cacheOthers();
    await press(buttons("View")[0]);
    await press(buttons("Change customer PO")[0]);
    await type([...document.querySelectorAll<HTMLInputElement>('[role="dialog"] input')].at(-1)!, "PO-9");
    await act(async () => { [...document.querySelectorAll("form")].at(-1)!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    await settle();
    expect(db.writes).toContain("set_sales_order_customer_po");
    allDropped();
    await leave();
    db.tables = { sales_orders: [order({ updated_at: now })] };
    await open(SalesOrdersPage);
    cacheOthers();
    await press(buttons("Edit")[0]);
    await press(buttons("Save Changes")[0]);
    expect(db.toasts.at(-1)).toBe("success: PO-1 updated");
    allDropped();
  });

  it("rejecting a quote: coming back doesn't show it as Sent", async () => {
    db.tables = { quotes: [quote()] };
    await open(QuotesPage);
    cacheOthers();
    await press(buttons("View")[0]);
    await press(buttons("Mark Rejected")[0]);
    await press(buttons("Confirm Rejected")[0]);
    expect(db.tables.quotes[0].status).toBe("rejected");
    allDropped();
    await leave();
    hold("quotes");
    await open(QuotesPage);
    expect(quoteSections()).toEqual([]);
    expect(buttons("Resend")).toEqual([]);
  });

  it("accepting a quote (it makes a sales order)", async () => {
    db.tables = { quotes: [quote()], quote_line_items: [] };
    db.rpc.accept_quote = () => { db.tables.quotes[0].status = "accepted"; return { accepted: true, so_id: "so9", so_number: "SO-0009", so_created: true }; };
    await open(QuotesPage);
    cacheOthers();
    await press(buttons("View")[0]);
    await press(buttons("Mark Accepted")[0]);
    await press(buttons("Confirm Accepted")[0]);
    expect(db.writes).toContain("accept_quote");
    allDropped();
  });

  it("saving a new RFQ", async () => {
    db.tables = { rfqs: [rfq()] };
    await open(RfqPage);
    cacheOthers();
    await press(buttons("New RFQ")[0]);
    hold("rfqs");
    await act(async () => { dialog()!.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    await settle();
    expect(db.tables.rfqs).toHaveLength(2);
    allDropped();
    await release("rfqs");
    expect(cachedScopes()).toEqual(["rfqs"]);
  });

  it("no page saves anything without dropping them (read from the source)", () => {
    const WRITES = /\.(?:update|insert|upsert)\(|\.delete\(\)|\.rpc\("|createQuoteWithIdempotency\(|createSalesOrderWithIdempotency\(|sendRfqClarificationInApp\(|logRfqClarification\(|despatchSalesOrders\(|reopenSalesOrder\(|changeCustomerPo\(|saveOrderEdit\(/g;
    const expected = { quotes: 11, "sales-orders": 9, rfq: 3 };
    for (const [name, count] of Object.entries(expected)) {
      const source = readFileSync(path.resolve(__dirname, `../../app/(dashboard)/${name}/page.tsx`), "utf8");
      const writes = [...source.matchAll(WRITES)].map((m) => m.index!);
      expect(writes.length, `${name}: writes found (add listsChanged() after a new one)`).toBe(count);
      writes.forEach((at, i) => {
        const dropped = source.indexOf("listsChanged();", at);
        expect(dropped, `${name}: no listsChanged() after ${source.slice(at, at + 60)}`).toBeGreaterThan(at);
        expect(dropped, `${name}: listsChanged() comes only after the next write: ${source.slice(at, at + 60)}`).toBeLessThan(writes[i + 1] ?? Infinity);
      });
    }
  });
});

describe("links open the record from a fresh list, never the cached one (defects 3 and 4)", () => {
  it("a quote made since the last visit opens", async () => {
    db.tables = { quotes: [quote()] };
    await open(QuotesPage);
    await leave();
    db.tables.quotes.unshift(quote({ id: "q2", quote_ref: "QUO-0002" }));
    hold("quotes");
    await open(QuotesPage, "/quotes?quote=q2");
    expect(db.toasts).toEqual([]);
    expect(window.location.search).toBe("?quote=q2");
    await release("quotes");
    expect(db.toasts).toEqual([]);
    expect(dialog()?.textContent).toContain("QUO-0002");
  });

  it("a quote changed since the last visit opens as it is now", async () => {
    db.tables = { quotes: [quote()] };
    await open(QuotesPage);
    await leave();
    Object.assign(db.tables.quotes[0], { status: "accepted", total_value: 250 });
    hold("quotes");
    await open(QuotesPage, "/quotes?quote=q1");
    expect(dialog()).toBeNull();
    await release("quotes");
    expect(dialog()?.textContent).toContain("£250.00");
    expect(buttons("Mark Accepted")).toEqual([]);
  });

  it("an RFQ made since the last visit opens", async () => {
    db.tables = { rfqs: [rfq()] };
    await open(RfqPage);
    await leave();
    db.tables.rfqs.unshift(rfq({ id: "r2", customer: "Newco" }));
    hold("rfqs");
    await open(RfqPage, "/rfq?rfq=r2");
    expect(db.toasts).toEqual([]);
    await release("rfqs");
    expect(db.toasts).toEqual([]);
    expect(dialog()?.textContent).toContain("Newco");
  });

  it("a failed refresh doesn't say the RFQ is gone: Retry opens it", async () => {
    db.tables = { rfqs: [rfq()] };
    await open(RfqPage);
    await leave();
    db.failing.add("rfqs");
    await open(RfqPage, "/rfq?rfq=r1");
    expect(db.toasts).toEqual([]);
    db.failing.clear();
    await press(buttons("Retry")[0]);
    expect(dialog()?.textContent).toContain("Bracket");
  });

  it("a record that really is gone is still said to be gone", async () => {
    db.tables = { quotes: [quote()], rfqs: [rfq()] };
    await open(QuotesPage, "/quotes?quote=nope");
    await leave();
    await open(RfqPage, "/rfq?rfq=nope");
    expect(db.toasts).toEqual(["info: That quote isn't in your list any more.", "info: That RFQ isn't in your list any more."]);
  });
});
