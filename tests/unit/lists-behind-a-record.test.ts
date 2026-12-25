// @vitest-environment jsdom
/**
 * BOUNDARY (modules 3 and 5, RFQ / Sales Orders / Customers): the three real pages over made-up records, for how often their rows are drawn while a
 * box is open over them. Inputs: 30 records each from a stand-in client (nothing leaves the test). Output: pass / fail only.
 * Proves: opening a record, or typing in it, doesn't draw the rows behind it again; anything the rows show that changes meanwhile does, with the box
 * still open; closing the box draws them once more, so that their buttons work from what is known now.
 */
import { act, createElement, type ComponentType, useSyncExternalStore } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const db = { tables: {} as Record<string, Record<string, unknown>[]>, /** How long an answer takes. */ slow: 0 };
  /** Answers that can come while a box is open. */
  const known = { drawn: 0, role: "office", has073: false, companyName: "Before Ltd", vatRegistered: true, machinesCode: true, paused: new Set<string>() };
  const from = (table: string) => {
    let range: [number, number] = [0, Infinity];
    let one = false;
    let write = false;
    const run = async () => {
      // A save finds its record already changed by someone else.
      if (write) return { data: [], error: null };
      if (db.slow) await new Promise((done) => setTimeout(done, db.slow));
      const rows = structuredClone(db.tables[table] ?? []).slice(range[0], range[1] + 1);
      return { data: one ? (rows[0] ?? null) : rows, error: null };
    };
    const query: unknown = new Proxy({}, {
      get: (_target, key: string) => (key === "then"
        ? (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => run().then(ok, bad)
        : (...args: unknown[]) => { if (key === "range") range = args as [number, number]; if (key === "update") write = true; if (key === "single" || key === "maybeSingle") one = true; return query; }),
    });
    return query;
  };
  const rpc = async (name: string, args: Record<string, unknown>) => ({ data: name === "set_sales_order_customer_po" ? { so_number: "SO-0", customer_po: args.p_customer_po, job_no: null, job_updated: false } : null, error: null });
  const supabase = { from, rpc, auth: { getUser: async () => ({ data: { user: { id: "u" } } }), getSession: async () => ({ data: { session: null } }) } };
  const learn = (now: Partial<typeof known>) => { Object.assign(known, now); for (const listener of listeners) listener(); };
  return { db, known, learn, supabase, subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; } };
});
const useKnown = <T,>(read: () => T) => useSyncExternalStore(h.subscribe, read);

vi.mock("@/lib/supabase", () => ({ supabase: h.supabase, isSupabaseConfigured: true }));
vi.mock("@/lib/audit", () => ({ auditEvent: async () => {} }));
vi.mock("@/lib/use-user", () => {
  const as = (role: string) => ({ user: { id: "u" }, profile: { id: "u", role, organization_id: "org-a" }, activeRole: role, hiddenSections: [], loading: false, session: {}, organizations: [], hasRole: () => true, hasAnyRole: () => true });
  const people: Record<string, ReturnType<typeof as>> = { office: as("office"), admin: as("admin") };
  const useUser = () => useKnown(() => people[h.known.role]);
  return { useUser, useMaybeUser: useUser };
});
vi.mock("next/navigation", () => ({ useRouter: () => ({ push() {}, replace() {}, prefetch() {} }), usePathname: () => "/", useSearchParams: () => new URLSearchParams() }));
vi.mock("sonner", () => { const say = () => undefined; return { toast: Object.assign(say, { error: say, success: say, info: say, warning: say, message: say, dismiss: say }) }; });
vi.mock("@/lib/use-company-ui-switch", () => ({ useCompanyUiSwitch: () => false }));
vi.mock("@/lib/use-database-has-073", () => ({ useDatabaseHas073: () => useKnown(() => h.known.has073) }));
vi.mock("@/lib/use-database-has-function", () => ({ useDatabaseHasFunction: (_name: string, asked: boolean) => asked }));
vi.mock("@/lib/company", async (original) => {
  const real = await original<typeof import("@/lib/company")>();
  const named = new Map<string, unknown>();
  const profile = () => {
    const { companyName: name, vatRegistered } = h.known;
    const key = `${name} ${vatRegistered}`;
    if (!named.has(key)) named.set(key, { profile: { ...real.JNR_PROFILE, name, vatRegistered }, loading: false, error: null });
    return named.get(key);
  };
  return { ...real, useCompanyProfile: () => useKnown(profile) };
});
vi.mock("@/components/chase/chase-pause", () => ({
  useChasePauses: () => ({ invoices: new Set(), customers: useKnown(() => h.known.paused), reload: async () => undefined }),
  ChasePausedBadge: () => createElement("i", null, "Chasing paused"),
  ChasePauseControl: () => null,
}));
vi.mock("@/components/so-machines-dialog", async (original) => {
  const real = await original<typeof import("@/components/so-machines-dialog")>();
  return { get SoMachinesDialog() { if (!h.known.machinesCode) throw new Error("Its code can't be fetched"); return real.SoMachinesDialog; } };
});
vi.mock("@/components/customers/customer-history-section", () => ({ CustomerHistorySection: () => null }));
vi.mock("@/components/delivery-notes-for", () => ({ DeliveryNotesFor: () => null }));
// One of these three is in every row of its page.
vi.mock("@/components/date-with-month", () => ({ DateWithMonth: () => { h.known.drawn += 1; return null; } }));
vi.mock("@/components/customers/customer-statement-actions", () => ({ CustomerStatementActions: () => { h.known.drawn += 1; return null; } }));
vi.mock("@/components/rfq/edit-rfq-dialog", async (original) => ({
  ...(await original<object>()),
  MoveRfqSelect: () => { h.known.drawn += 1; return null; },
  // The box as it is after a refused save: the list turned out to be behind, and the box stays open.
  EditRfqDialog: ({ rfqId, onStale, onClose }: { rfqId: string | null; onStale: () => void; onClose: () => void }) => (rfqId
    ? createElement("div", { role: "dialog" }, createElement("button", { onClick: onStale }, "List is behind"), createElement("button", { onClick: onClose }, "Close")) : null),
}));

import CustomersPage from "@/app/(dashboard)/customers/page";
import RfqPage from "@/app/(dashboard)/rfq/page";
import SalesOrdersPage from "@/app/(dashboard)/sales-orders/page";
import { clearArchiveCache } from "@/lib/archive";
import { setDateFormat } from "@/lib/dates";
import { clearDirectoryCache } from "@/lib/directory-cache";
import { forgetKeptLists } from "@/lib/kept-lists";
import { clearSalesCache } from "@/lib/quotes/sales-cache";

const ROWS = 30;
const numbers = Array.from({ length: ROWS }, (_, i) => i);
let root: Root | null = null;
const settle = (ms = 30) => act(async () => { await new Promise((done) => setTimeout(done, ms)); });
async function open(page: ComponentType, rows = ROWS) {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(createElement(page)));
  await settle(300);
  expect(h.known.drawn).toBeGreaterThanOrEqual(rows);
}
const named = (label: string, within: ParentNode = document) => [...within.querySelectorAll("button")].filter((b) => (b.getAttribute("aria-label") ?? b.textContent ?? "").trim() === label);
/** Presses the first button of that name: the first row's, or the open box's. */
async function press(label: string, within?: ParentNode) {
  const [found] = named(label, within);
  if (!found) throw new Error(`There is no "${label}" to press`);
  await act(async () => { found.click(); });
  await settle();
}
const box = () => { const found = [...document.querySelectorAll("[role='dialog'], [role='alertdialog']")].at(-1); if (!found) throw new Error("No box is open"); return found; };
async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const learn = async (now: Parameters<typeof h.learn>[0]) => { await act(async () => h.learn(now)); await settle(); };
/** What happens is drawn in the rows this many times. */
async function draws(what: () => Promise<unknown>) { h.known.drawn = 0; await what(); return h.known.drawn; }

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
  Element.prototype.scrollIntoView = () => undefined;
  window.localStorage.clear();
  window.matchMedia = ((media: string) => ({ media, matches: /min-width/.test(media), addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 404 })));
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  clearSalesCache();
  clearDirectoryCache();
  clearArchiveCache();
  forgetKeptLists();
  setDateFormat("dmy-number");
  Object.assign(h.known, { drawn: 0, role: "office", has073: false, companyName: "Before Ltd", vatRegistered: true, machinesCode: true, paused: new Set() });
  h.db.slow = 0;
  h.db.tables = {
    rfqs: numbers.map((n) => ({ id: `r${n}`, customer: `Customer ${n}`, email: "buyer@customer.example", description: "Part", estimated_value: 10, status: "clarification", created_at: "2026-12-01T09:00:00Z" })),
    inbound_emails: [{ id: "mail", rfq_id: "r0", received_at: "2026-12-01T08:00:00Z" }],
    sales_orders: numbers.map((n) => ({ id: `so${n}`, customer: "Acme", so_number: `SO-${n}`, customer_po: n ? `PO-${n}` : null, order_date: "2026-12-01", delivery_date: "2026-12-24", total_value: 100, vat_enabled: false, status: "open", converted_to_job_id: null })),
    customers: numbers.map((n) => ({ id: `c${n}`, name: `Customer ${String(n).padStart(2, "0")}`, contact_name: "", email: "", phone: "", address: "", notes: "", updated_at: "t0" })),
  };
});
afterEach(async () => {
  window.history.replaceState(null, "", "/");
  await act(async () => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  setDateFormat("dmy-number");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("RFQ", () => {
  it.each(["View", "Edit", "Clarify", "New RFQ", "Reply"])("%s doesn't draw the cards again; closing it does, once", async (label) => {
    h.known.role = "admin"; // Reply is an admin's
    await open(RfqPage);
    expect(await draws(() => press(label))).toBe(0);
    expect(await draws(() => press("Close", box()))).toBe(ROWS);
  });

  it("an e-mail open over the cards holds them still too", async () => {
    window.history.replaceState(null, "", "/rfq?email=mail");
    await open(RfqPage);
    // The company's details, which the cards don't show, draw the page again.
    expect(await draws(() => learn({ companyName: "After Ltd" }))).toBe(0);
    expect(await draws(() => press("Close", box()))).toBe(ROWS);
  });

  it("a list read again behind the open box shows what was read", async () => {
    await open(RfqPage);
    await press("Edit");
    h.db.tables.rfqs[0].customer = "Renamed meanwhile";
    await press("List is behind", box());
    expect(document.querySelector("[data-rfq-field='customer']")!.textContent).toBe("Renamed meanwhile");
    expect(box()).toBeTruthy();
  });

  it("Reply, which the person's role decides, shows on the card while a box is open", async () => {
    await open(RfqPage);
    await press("View");
    expect(named("Reply")).toHaveLength(0);
    await learn({ role: "admin" });
    expect(named("Reply")).toHaveLength(1);
  });

  it("after closing, Clarify writes with the company name that came meanwhile", async () => {
    await open(RfqPage);
    await press("View");
    await learn({ companyName: "After Ltd" });
    await press("Close", box());
    await press("Clarify");
    const words = [...box().querySelectorAll<HTMLInputElement>("input, textarea")].map((field) => field.value).join(" ");
    expect(words).toContain("After Ltd");
    expect(words).not.toContain("Before Ltd");
  });
});

describe("Sales Orders", () => {
  // First, as the machines box's code stays once it has been fetched.
  it("with no machines box to cover the rows, Edit follows the VAT registration that came meanwhile", async () => {
    Object.assign(h.known, { machinesCode: false, vatRegistered: false });
    h.db.tables.sales_orders[0].vat_enabled = true;
    await open(SalesOrdersPage);
    await press("Machines for SO-0");
    expect(document.querySelector("[role='alert']")!.textContent).toContain("couldn't be loaded");
    await learn({ vatRegistered: true });
    await press("Edit");
    expect(box().querySelector<HTMLInputElement>("input[type=checkbox]")!.checked).toBe(true);
  });

  it.each(["View", "Edit", "Machines for SO-0", "Add customer PO to SO-0", "Despatch", "Cancel order: Order SO-0", "New sales order"])("%s doesn't draw the rows again; closing it does, once", async (label) => {
    await open(SalesOrdersPage);
    // The machines box fetches its code first.
    expect(await draws(async () => { await press(label); await vi.waitFor(box, 5_000); await settle(); })).toBe(0);
    const close = ["Close", "Cancel", "Keep it"].find((name) => named(name, box()).length)!;
    expect(await draws(() => press(close, box()))).toBe(ROWS);
  });

  it("typing in Edit and in a new order doesn't draw the rows", async () => {
    await open(SalesOrdersPage);
    for (const label of ["Edit", "New sales order"]) {
      await press(label);
      const value = box().querySelector<HTMLInputElement>("input[type=number]")!;
      expect(await draws(async () => { await type(value, "1"); await type(value, "12"); })).toBe(0);
      expect(value.value).toBe("12");
      await press("Close", box());
    }
  });

  it("a customer PO saved from the open order shows in its row at once, and the row's buttons then name it", async () => {
    await open(SalesOrdersPage);
    await press("View");
    await press("Add customer PO", box());
    await type(box().querySelector<HTMLInputElement>("input[aria-label='Customer PO']")!, "PO-NEW");
    await act(async () => { box().querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    await settle();
    expect(box().textContent).toContain("Sales order detail");
    expect(document.querySelector("tbody [data-label='SO Ref']")!.textContent).toBe("PO-NEW");
    await press("Close", box());
    await press("Edit");
    expect(box().textContent).toContain("Edit PO-NEW");
  });

  it("a list read again behind the open order shows what was read", async () => {
    h.db.tables.sales_orders.forEach((order) => { order.status = "despatched"; });
    await open(SalesOrdersPage, 0);
    await press("All");
    await press("View");
    h.db.tables.sales_orders[0].customer = "Renamed meanwhile";
    h.db.slow = 10; // the list comes after the save is over
    await press("Put back to open", box());
    await press("Put back to open", box());
    expect(box().textContent).toContain("Sales order detail");
    expect(document.querySelector("tbody [data-label='Customer']")!.textContent).toBe("Renamed meanwhile");
  });

  it("a date format that comes while a box is open is used in the rows", async () => {
    await open(SalesOrdersPage);
    await press("View");
    const delivery = () => document.querySelector("tbody [data-label='Expected Delivery']")!.textContent;
    expect(delivery()).toBe("24/12/2026");
    await act(async () => setDateFormat("ymd-number"));
    await settle();
    expect(delivery()).toBe("2026-12-24");
  });
});

describe("Customers", () => {
  it("Edit and New customer don't draw the rows again; closing does, once", async () => {
    await open(CustomersPage);
    for (const label of ["Edit", "New customer"]) {
      expect(await draws(() => press(label))).toBe(0);
      expect(await draws(() => press("Close", box()))).toBe(ROWS);
    }
  });

  it("Join duplicates doesn't draw the rows again; closing it does, once", async () => {
    h.known.role = "admin";
    h.db.tables.customers[1].name = "Customer 00";
    await open(CustomersPage);
    expect(await draws(() => press("Join duplicates"))).toBe(0);
    expect(await draws(() => press("Cancel", box()))).toBe(ROWS);
  });

  it("a pause of chasing shows on the row while the customer is open", async () => {
    await open(CustomersPage);
    await press("Edit");
    expect(document.body.textContent).not.toContain("Chasing paused");
    await learn({ paused: new Set(["customer 00"]) });
    expect(document.querySelector("tbody tr")!.textContent).toContain("Chasing paused");
    expect(box()).toBeTruthy();
  });

  it("after closing, Add customer on a name from a document offers what the database has meanwhile", async () => {
    h.db.tables.quotes = [{ id: "q", customer: "Aardvark Only On A Quote" }];
    await open(CustomersPage);
    await press("Edit");
    await learn({ has073: true });
    await press("Close", box());
    await press("Add customer");
    expect(box().querySelector<HTMLInputElement>("input[name=name]")!.value).toBe("Aardvark Only On A Quote");
    expect(box().querySelector("input[name=mobile]")).toBeTruthy();
  });
});
