// @vitest-environment jsdom
/**
 * BOUNDARY (module 3, Quotes / Sales Orders): ticking and archiving many rows on the two real pages, mounted over made-up rows with a stand-in
 * Supabase client (nothing leaves the test). Output: pass / fail only.
 * Proves: a Shift-click ticks the rows between two clicks in the order shown (table and cards), "Select this page" takes only the rows drawn,
 * Archive selected saves exactly the ticked rows the filters still show, unticks what the database confirmed and keeps a failure ticked, and
 * ticked orders hidden by a filter are never archived, converted or despatched. Despatch and Put back to open ask first and save only what the
 * database still allows.
 * Must not change: `state.saved` holds every archive call as it was sent.
 */
import { act, type ComponentType, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;

const fake = vi.hoisted(() => {
  const state = {
    tables: {} as Record<string, Record<string, unknown>[]>,
    role: "office",
    refuse: new Set<string>(),
    held: false,
    archiveFails: false,
    saved: [] as string[],
    calls: [] as string[],
    despatched: [] as unknown[],
    toasts: [] as string[],
  };
  const from = (table: string) => {
    let range: [number, number] | null = null;
    let one = false;
    let write: Record<string, unknown> | null = null;
    const where: Array<(row: Record<string, unknown>) => boolean> = [];
    const run = async () => {
      if (state.held && !write && (table === "quotes" || table === "sales_orders")) await new Promise(() => {});
      if (state.archiveFails && table === "record_archive_state") return { data: null, error: { message: "no answer" } };
      if (write) {
        const hit = (state.tables[table] ?? []).filter((row) => where.every((test) => test(row)));
        for (const row of hit) Object.assign(row, write);
        if (table === "sales_orders" && write.status === "despatched") state.despatched.push(...hit.map((row) => row.id));
        return { data: hit.map((row) => ({ id: row.id })), error: null };
      }
      let rows = structuredClone(state.tables[table] ?? []);
      if (range) rows = rows.slice(range[0], range[1] + 1);
      return { data: one ? (rows[0] ?? null) : rows, error: null };
    };
    const builder: Record<string, unknown> = new Proxy({}, {
      get: (_target, key: string) => {
        if (key === "then") return (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => run().then(ok, bad);
        return (...args: unknown[]) => {
          if (key === "range") range = args as [number, number];
          if (key === "single" || key === "maybeSingle") one = true;
          if (key === "update") write = args[0] as Record<string, unknown>;
          if (key === "in") where.push((row) => (args[1] as unknown[]).includes(row[args[0] as string]));
          if (key === "eq" || key === "is") where.push((row) => (row[args[0] as string] ?? null) === args[1]);
          return builder;
        };
      },
    });
    return builder;
  };
  const rpc = async (name: string, args: Record<string, unknown>) => {
    state.calls.push(name);
    if (name === "convert_sales_order") return { data: { job_id: `job-${args.p_order}`, job_no: "J-1", created: false }, error: null };
    if (name !== "set_archive_state") return { data: null, error: null };
    state.saved.push(`${args.p_table} ${args.p_id} ${args.p_state}`);
    return { data: null, error: state.refuse.has(String(args.p_id)) ? { message: "boom" } : null };
  };
  return { state, supabase: { from, rpc, auth: { getUser: async () => ({ data: { user: { id: "u" } } }), getSession: async () => ({ data: { session: null } }) } } };
});
const db = fake.state;

vi.mock("@/lib/supabase", () => ({ supabase: fake.supabase, isSupabaseConfigured: true }));
vi.mock("@/lib/audit", () => ({ auditEvent: async () => {} }));
vi.mock("@/lib/use-user", () => {
  const useUser = () => ({ user: { id: "u" }, profile: { id: "u", role: fake.state.role, organization_id: "org-a" }, activeRole: fake.state.role, hiddenSections: [], loading: false, hasRole: () => true, hasAnyRole: () => true });
  return { useUser, useMaybeUser: useUser };
});
vi.mock("sonner", () => { const say = (message: string) => { fake.state.toasts.push(message); }; return { toast: Object.assign(say, { error: say, success: say, info: say, warning: say, dismiss: () => {} }) }; });
vi.mock("next/navigation", () => ({ useRouter: () => ({ push() {}, replace() {} }), usePathname: () => "/", useSearchParams: () => new URLSearchParams() }));

import QuotesPage from "@/app/(dashboard)/quotes/page";
import SalesOrdersPage from "@/app/(dashboard)/sales-orders/page";
import { clearArchiveCache } from "@/lib/archive";
import { forgetKeptLists } from "@/lib/kept-lists";
import { clearSalesCache } from "@/lib/quotes/sales-cache";

let root: Root;
const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 20)); });
async function open(page: ComponentType) {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root.render(createElement(page)));
  await settle();
}
const button = (label: string) => [...document.querySelectorAll("button")].find((b) => (b.textContent ?? "").trim() === label);
async function press(label: string) {
  const found = button(label);
  if (!found) throw new Error(`There is no "${label}" to press`);
  await act(async () => { found.click(); });
  await settle();
}
const box = (ref: string) => document.querySelector<HTMLInputElement>(`input[aria-label="Select ${ref}"]`)!;
const tick = (ref: string, shiftKey = false) => act(async () => { box(ref).dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, shiftKey, detail: 1 })); });
/** The rows' own boxes, not the header's. */
const allBoxes = () => [...document.querySelectorAll<HTMLInputElement>("input[type='checkbox']")].filter((b) => /^Select (Q|PO)-/.test(b.getAttribute("aria-label") ?? ""));
/** A status filter: the last button of that name (a count tile or a Show tab can have the same one). */
const filterBy = async (label: string) => {
  const found = [...document.querySelectorAll("button")].filter((b) => b.textContent!.trim() === label).at(-1)!;
  await act(async () => { found.click(); });
};
const ticked = () => [...new Set(allBoxes().filter((b) => b.checked).map((b) => b.getAttribute("aria-label")!.replace("Select ", "")))];
const status = () => document.querySelector("[role='toolbar'] [role='status']")!.textContent!;
const dialog = () => document.querySelector("[role='dialog']");
const header = () => document.querySelector<HTMLInputElement>("thead input[type='checkbox']")!;

/** Number 1 is the oldest quote. */
const quote = (n: number, status = "sent"): Row => ({
  id: `q${n}`, quote_ref: `Q-${n}`, customer: "Acme", total_value: n, status, description: "Part", created_at: new Date(Date.UTC(2026, 0, 1, 12) + n * 3_600_000).toISOString(), valid_until: "2099-01-01", vat_enabled: false, version: 1,
});
const quotes = (count: number, statusOf: (n: number) => string = () => "sent") => Array.from({ length: count }, (_, i) => quote(i + 1, statusOf(i + 1)));
const order = (n: number, status = "open"): Row => ({ id: `so${n}`, customer: "Acme", so_number: `SO-000${n}`, customer_po: `PO-${n}`, order_date: new Date().toISOString().slice(0, 10), total_value: 100, vat_enabled: false, status, converted_to_job_id: null });
const inTable = (page: string) => window.localStorage.setItem(`view-mode:u:${page}`, "table");

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
  Object.assign(db, { tables: {}, role: "office", refuse: new Set(), held: false, archiveFails: false, saved: [], calls: [], despatched: [], toasts: [] });
  window.localStorage.clear();
  window.matchMedia = ((media: string) => ({ media, matches: /min-width/.test(media), addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 404 })));
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  clearSalesCache();
  forgetKeptLists();
  clearArchiveCache();
});
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ""; vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("Quotes", () => {
  it("Shift-click in the table ticks, then unticks, the rows between, newest first", async () => {
    db.tables = { quotes: quotes(6, (n) => (n % 2 ? "draft" : "sent")) };
    inTable("quotes");
    await open(QuotesPage);
    await tick("Q-5");
    await tick("Q-2", true);
    expect(ticked()).toEqual(["Q-5", "Q-4", "Q-3", "Q-2"]);
    await tick("Q-3", true);
    expect(ticked()).toEqual(["Q-2"]);
  });

  it("Shift-click on the cards follows the cards' own order: drafts first, then sent", async () => {
    db.tables = { quotes: quotes(6, (n) => (n % 2 ? "draft" : "sent")) };
    await open(QuotesPage);
    await tick("Q-3");
    await tick("Q-6", true);
    expect(ticked()).toEqual(["Q-3", "Q-1", "Q-6"]);
    await press("Clear selection");
    await tick("Q-4", true);
    expect(ticked()).toEqual(["Q-4"]);
  });

  it("Select this page takes the 100 rows drawn, and the header box only changes those", async () => {
    db.tables = { quotes: quotes(130) };
    inTable("quotes");
    await open(QuotesPage);
    await press("Select this page (100)");
    expect(status()).toContain("100 selected of 130 filtered records");
    expect(header().getAttribute("aria-label")).toBe("Select the 100 quotes on this page");
    expect(header().checked).toBe(true);
    await press("Select all 130 filtered");
    expect(status()).toContain("130 rows are ticked. Bulk actions apply to all of them, including any not on screen.");
    await act(async () => { header().click(); });
    expect(status()).toContain("30 selected of 130 filtered records");
    await press("Show all");
    expect(button("Select this page (100)")).toBeUndefined();
    expect(header().getAttribute("aria-label")).toBe("Select all 130 filtered quotes");
    expect(ticked()).toHaveLength(30);
  });

  it("Select this page on the cards takes the 100 cards drawn, not the 100 newest quotes", async () => {
    db.tables = { quotes: quotes(130, (n) => (n <= 20 ? "draft" : "sent")) };
    await open(QuotesPage);
    await press("Select this page (100)");
    expect(allBoxes()).toHaveLength(100);
    expect(allBoxes().every((b) => b.checked)).toBe(true);
    expect(status()).toContain("100 selected of 130");
  });

  it("archives the ticked quotes after asking; the confirmed ones leave and are unticked, the failed one stays ticked", async () => {
    db.tables = { quotes: quotes(4) };
    db.refuse.add("q2");
    await open(QuotesPage);
    for (const ref of ["Q-1", "Q-2", "Q-3"]) await tick(ref);
    await press("Archive selected (3)");
    expect(db.saved).toEqual([]);
    expect(dialog()!.textContent).toContain("Archive 3 quotes?");
    await press("Archive 3 quotes");
    expect(db.saved.sort()).toEqual(["quotes q1 archived", "quotes q2 archived", "quotes q3 archived"]);
    expect(dialog()!.textContent).toContain("Not archived: Q-2.");
    await press("Close");
    expect(allBoxes().map((b) => b.getAttribute("aria-label"))).toEqual(["Select Q-4", "Select Q-2"]);
    expect(ticked()).toEqual(["Q-2"]);
    expect(status()).toBe("1 selected of 2 filtered records");
  });

  it("a ticked quote hidden by a filter is not archived, and the toolbar says it is hidden", async () => {
    db.tables = { quotes: [quote(1, "draft"), quote(2, "sent")] };
    await open(QuotesPage);
    await press("Select all 2 filtered");
    await filterBy("Draft");
    expect(status()).toBe("1 selected of 1 filtered record1 more ticked record is hidden by the filters: still in exports, left out of every other bulk action.");
    await press("Archive selected (1)");
    await press("Archive 1 quote");
    expect(db.saved).toEqual(["quotes q1 archived"]);
  });

  it("Restore selected goes back to the age rule, or keeps out a quote that rule would archive again", async () => {
    const old = { ...quote(1, "accepted"), valid_until: "2020-01-01", created_at: "2020-01-01T12:00:00Z" };
    db.tables = { quotes: [old, quote(2)], record_archive_state: [{ record_id: "q2", state: "archived" }] };
    await open(QuotesPage);
    await press([...document.querySelectorAll("button")].map((b) => b.textContent!.trim()).find((text) => text.startsWith("Archived"))!);
    await press("Select all 2 filtered");
    await press("Restore selected (2)");
    await press("Restore 2 quotes");
    expect(db.saved.sort()).toEqual(["quotes q1 active", "quotes q2 auto"]);
  });

  it("only cached rows so far: Archive selected can't be used", async () => {
    db.tables = { quotes: quotes(2) };
    await open(QuotesPage);
    await act(async () => root.unmount());
    document.body.innerHTML = "";
    db.held = true;
    await open(QuotesPage);
    expect(allBoxes()).toHaveLength(2);
    await tick("Q-1");
    expect(button("Archive selected (1)")!.disabled).toBe(true);
    expect(button("Archive selected (1)")!.closest("[inert]")).not.toBeNull();
  });

  it("a role that can't manage the archive has no Archive selected", async () => {
    db.role = "workshop";
    db.tables = { quotes: quotes(2) };
    await open(QuotesPage);
    expect(button("Archive selected")).toBeUndefined();
  });
});

describe("Sales orders", () => {
  it("Shift-click ticks a range; Archive selected saves it and unticks it", async () => {
    db.tables = { sales_orders: [1, 2, 3, 4].map((n) => order(n)) };
    await open(SalesOrdersPage);
    await tick("PO-1");
    await tick("PO-3", true);
    expect(ticked()).toEqual(["PO-1", "PO-2", "PO-3"]);
    await press("Archive selected (3)");
    await press("Archive 3 sales orders");
    expect(db.saved.sort()).toEqual(["sales_orders so1 archived", "sales_orders so2 archived", "sales_orders so3 archived"]);
    expect(allBoxes().map((b) => b.getAttribute("aria-label"))).toEqual(["Select PO-4"]);
    expect(status()).toBe("0 selected of 1 filtered record");
  });

  it("an order hidden by a filter is not archived, converted or despatched, though it is still ticked", async () => {
    db.tables = { sales_orders: [order(1, "open"), order(2, "confirmed")] };
    await open(SalesOrdersPage);
    await press("Select all 2 filtered");
    expect(header().checked).toBe(true);
    await filterBy("In Production");
    expect(status()).toContain("0 selected of 0 filtered records");
    for (const label of ["Convert Selected to Jobs", "Despatch Selected", "Archive selected"]) expect(button(label)!.disabled, label).toBe(true);
    expect(button("Print Selected")!.disabled).toBe(false);
    await filterBy("All");
    expect(ticked()).toEqual(["PO-1", "PO-2"]);
    await filterBy("Confirmed");
    expect(status()).toContain("1 more ticked record is hidden by the filters: still in exports and print");
    await press("Archive selected (1)");
    await press("Cancel");
    await press("Despatch Selected");
    expect(db.despatched).toEqual([]);
    expect(dialog()!.textContent).toContain("Mark PO-2 as despatched?");
    await press("Mark despatched");
    expect(db.despatched).toEqual(["so2"]);
    expect(db.saved).toEqual([]);
  });

  it("Despatch Selected names the orders, says how many are left out, and Cancel saves nothing", async () => {
    db.tables = { sales_orders: [order(1), order(2, "confirmed"), { ...order(3, "converted"), converted_to_job_id: "j" }] };
    await open(SalesOrdersPage);
    await act(async () => { [...document.querySelectorAll<HTMLButtonElement>("[role='group'][aria-label='Show'] button")].find((b) => b.textContent!.trim().startsWith("All"))!.click(); });
    await press("Select all 3 filtered");
    await press("Despatch Selected");
    const text = dialog()!.textContent!;
    expect(text).toContain("Mark 2 sales orders as despatched?");
    expect(text).toContain("PO-1, PO-2");
    expect(text).toContain("Left out: 1 already converted, despatched or closed.");
    expect(text).toContain("It doesn't make a delivery note, a job or an invoice, and nothing is emailed.");
    await press("Cancel");
    expect(dialog()).toBeNull();
    expect(db.despatched).toEqual([]);
    expect(ticked()).toEqual(["PO-1", "PO-2", "PO-3"]);
  });

  it("an order made into a job by someone else since the page opened is not changed, and is named", async () => {
    db.tables = { sales_orders: [order(1), order(2)] };
    await open(SalesOrdersPage);
    await press("Select all 2 filtered");
    await press("Despatch Selected");
    Object.assign(db.tables.sales_orders[1], { status: "converted", converted_to_job_id: "j" });
    await press("Mark despatched");
    expect(db.despatched).toEqual(["so1"]);
    expect(db.tables.sales_orders[1].status).toBe("converted");
    expect(db.toasts).toEqual(["1 marked as despatched. 1 wasn't, because it was cancelled, closed or changed since you opened the list: PO-2. Refresh and check."]);
  });

  it("a despatched order is shown under Done; the next visit starts from Open with the rest", async () => {
    db.tables = { sales_orders: [order(1), order(2)] };
    await open(SalesOrdersPage);
    await tick("PO-1");
    await press("Despatch Selected");
    await press("Mark despatched");
    expect(box("PO-1")).not.toBeNull();
    expect(box("PO-2")).toBeNull();
    await act(async () => root.unmount());
    document.body.innerHTML = "";
    await open(SalesOrdersPage);
    expect(box("PO-1")).toBeNull();
    expect(box("PO-2")).not.toBeNull();
  });

  it("nothing saved at all is said as an error, never as done", async () => {
    db.tables = { sales_orders: [order(1)] };
    await open(SalesOrdersPage);
    await press("Despatch");
    db.tables.sales_orders[0].status = "closed";
    await press("Mark despatched");
    expect(db.despatched).toEqual([]);
    expect(db.toasts).toEqual(["PO-1 wasn't marked as despatched, because it was cancelled, closed or changed since you opened the list. Refresh and check."]);
  });

  it("Put back to open asks, then shows the order under Open again", async () => {
    db.tables = { sales_orders: [order(1, "despatched")] };
    await open(SalesOrdersPage);
    await press("Done (1)");
    await press("Put back to open");
    expect(dialog()!.textContent).toContain("Put PO-1 back to open?");
    await press("Cancel");
    expect(db.tables.sales_orders[0].status).toBe("despatched");
    await press("Put back to open");
    await press("Put back to open"); // the row's own button is first: the question is already open, so nothing changes
    expect(db.tables.sales_orders[0].status).toBe("despatched");
    await act(async () => { [...dialog()!.querySelectorAll("button")].find((b) => b.textContent === "Put back to open")!.click(); });
    await settle();
    expect(db.tables.sales_orders[0].status).toBe("open");
    expect(db.toasts).toEqual(["PO-1 is open again."]);
    expect(button("Open (1)")).toBeDefined();
    expect(box("PO-1")).not.toBeNull();
    expect(button("Put back to open")).toBeUndefined();
  });

  it("Put back to open leaves an order that got a job alone, and says when the order is still archived", async () => {
    db.tables = { sales_orders: [order(1, "despatched"), order(2, "despatched")], record_archive_state: [{ record_id: "so2", state: "archived" }] };
    await open(SalesOrdersPage);
    const putBack = async () => { await press("Put back to open"); await act(async () => { [...dialog()!.querySelectorAll("button")].find((b) => b.textContent === "Put back to open")!.click(); }); await settle(); };
    await press("Done (1)");
    db.tables.sales_orders[0].converted_to_job_id = "j";
    await putBack();
    expect(db.tables.sales_orders[0].status).toBe("despatched");
    expect(db.toasts.at(-1)).toBe("PO-1 wasn't put back to open, because it had changed. Refresh and check.");
    await press("Archived (1)");
    await putBack();
    expect(db.tables.sales_orders[1].status).toBe("open");
    expect(db.toasts.at(-1)).toBe("PO-2 is open again. It is still archived.");
  });

  it("a converted order has no Put back to open", async () => {
    db.tables = { sales_orders: [{ ...order(1, "despatched"), converted_to_job_id: "j" }] };
    await open(SalesOrdersPage);
    await press("Done (1)");
    expect(box("PO-1")).not.toBeNull();
    expect(button("Put back to open")).toBeUndefined();
  });

  it("Convert Selected to Jobs converts only the ticked orders still in the list", async () => {
    db.tables = { sales_orders: [order(1, "open"), order(2, "confirmed")] };
    await open(SalesOrdersPage);
    await press("Select all 2 filtered");
    await filterBy("Confirmed");
    await press("Convert Selected to Jobs");
    expect(db.calls.filter((name) => name === "convert_sales_order")).toHaveLength(1);
  });
});

describe("when the archive settings couldn't be read", () => {
  it.each<[string, ComponentType, string]>([["Quotes", QuotesPage, "Q-1"], ["Sales orders", SalesOrdersPage, "PO-1"]])("%s: Archive selected can't be used", async (_, page, ref) => {
    db.archiveFails = true;
    db.tables = { quotes: quotes(1), sales_orders: [order(1)] };
    await open(page);
    await tick(ref);
    expect(button("Archive selected (1)")!.disabled).toBe(true);
  });
});
