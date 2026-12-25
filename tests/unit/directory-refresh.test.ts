// @vitest-environment jsdom
/**
 * BOUNDARY (module 5, Customers & Suppliers): the two live pages rendered against an in-memory database whose reads can be held open.
 * Inputs: the real pages, lib/customers, lib/supabase-business, lib/archive and lib/directory-cache. Output: pass/fail.
 * Pins what the person sees while the list is refreshed: opened rows stay open, an unfinished list never looks finished, and a cached
 * list never hides (or denies) a record saved elsewhere. Must not change: nothing here reaches a network or a real database.
 */
import { act, createElement, type FunctionComponent } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;

const h = vi.hoisted(() => {
  const db = {
    tables: {} as Record<string, Record<string, unknown>[]>,
    credits: [] as unknown,
    /** Held reads by table ("names" = the names on every document table): the answer waits until the promise resolves. */
    held: {} as Record<string, Promise<void> | undefined>,
    failing: new Set<string>(),
    /** Every read made, by table ("names" as in `held`). */
    reads: [] as string[],
    organizationId: "org-a",
    messages: [] as string[],
    /** The company's look: the new one (default) or the old one. */
    newLook: true,
  };
  function from(table: string) {
    const filters: Array<[string, unknown]> = [];
    let columns = "";
    let range: [number, number] | null = null;
    let single = false;
    let write: { kind: "insert" | "update"; row: Record<string, unknown> } | { kind: "delete" } | null = null;
    const matches = (row: Record<string, unknown>) => filters.every(([column, value]) => row[column] === value);
    async function answer() {
      const rows = (db.tables[table] ??= []);
      if (write?.kind === "insert") {
        const row = { id: `new-${rows.length + 1}`, updated_at: "t1", ...write.row };
        rows.push(row);
        return { data: row, error: null };
      }
      if (write?.kind === "update") {
        const row = rows.find(matches);
        if (row) Object.assign(row, write.row, { updated_at: "t2" });
        return { data: row ?? null, error: null };
      }
      if (write?.kind === "delete") {
        db.tables[table] = rows.filter((row) => !matches(row));
        return { data: null, error: null };
      }
      const read = columns === "id, customer" ? "names" : table;
      db.reads.push(read);
      await db.held[read];
      if (db.failing.has(table)) return { data: null, error: { code: "57014", message: "timeout" } };
      let found = (db.tables[table] ?? []).filter(matches).map((row) => ({ ...row }));
      if (range) found = found.slice(range[0], range[1] + 1);
      return { data: single ? found[0] ?? null : found, error: null };
    }
    const query = {
      select: (wanted: string) => { columns = wanted; return query; },
      order: () => query,
      limit: () => query,
      eq: (column: string, value: unknown) => { filters.push([column, value]); return query; },
      range: (start: number, end: number) => { range = [start, end]; return query; },
      single: () => { single = true; return query; },
      maybeSingle: () => { single = true; return query; },
      insert: (row: Record<string, unknown>) => { write = { kind: "insert", row }; return query; },
      update: (row: Record<string, unknown>) => { write = { kind: "update", row }; return query; },
      delete: () => { write = { kind: "delete" }; return query; },
      then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) => answer().then(resolve, reject),
    };
    return query;
  }
  const supabase = {
    from,
    rpc: async (name: string, args?: { p_id: string; p_state: string }) => {
      if (name === "current_user_organization_id") return { data: db.organizationId, error: null };
      if (name === "customer_credit") return Array.isArray(db.credits) ? { data: db.credits, error: null } : { data: null, error: { message: "timeout" } };
      if (name === "set_archive_state") (db.tables.record_archive_state ??= []).push({ record_table: "customers", record_id: args!.p_id, state: args!.p_state });
      return { data: null, error: null };
    },
  };
  const context = { user: { id: "user-1" }, profile: { organization_id: "org-a" }, activeRole: "admin", loading: false, hasAnyRole: () => true, hasRole: () => true };
  return { db, supabase, context };
});

vi.mock("@/lib/supabase", () => ({ supabase: h.supabase, isSupabaseConfigured: true }));
vi.mock("@/lib/confirmed-user", () => ({ CONFIRMED_USER_REUSE_MS: 10_000, confirmationEra: () => 0, confirmedUser: async () => ({ data: { user: { id: "user-1" } }, error: null }) }));
vi.mock("@/lib/use-user", () => ({ useUser: () => h.context, useMaybeUser: () => h.context }));
vi.mock("@/lib/use-company-ui-switch", () => ({ useCompanyUiSwitch: () => h.db.newLook }));
vi.mock("@/lib/org-settings", () => ({ useColumnVisibility: () => ({ isVisible: () => true }) }));
vi.mock("@/lib/audit", () => ({ auditEvent: async () => undefined }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => undefined }) }));
vi.mock("sonner", () => {
  const say = (message: string) => { h.db.messages.push(message); };
  return { toast: Object.assign(say, { info: say, error: say, success: say, warning: say, dismiss: () => undefined }) };
});
vi.mock("@/components/column-toggle", () => ({ ColumnToggle: () => null }));
vi.mock("@/components/complaints/complaints-link", () => ({ ComplaintsLink: () => null }));
vi.mock("@/components/delivery-notes-for", () => ({ DeliveryNotesFor: () => null }));
vi.mock("@/components/customers/customer-history-section", () => ({ CustomerHistorySection: () => null }));
vi.mock("@/components/suppliers/supplier-scorecard-section", () => ({ SupplierScorecardSection: () => null }));
vi.mock("@/components/chase/chase-pause", () => ({ ChasePauseControl: () => null, ChasePausedBadge: () => null, useChasePauses: () => ({ customers: new Set(), reload: async () => undefined }) }));

import CustomersPage from "@/app/(dashboard)/customers/page";
import SuppliersPage from "@/app/(dashboard)/suppliers/page";
import { CUSTOMER_CREDITS_UNAVAILABLE } from "@/lib/customer-credits";
import { newCustomerDraft, saveCustomer } from "@/lib/customers";
import { clearDirectoryCache, DIRECTORY_PAGE_SIZE, invalidateDirectoryCache, readDirectoryCache, writeDirectoryCache } from "@/lib/directory-cache";
import { saveSupplierToSupabase } from "@/lib/supabase-business";

const NAMES_LOADING = "Names found on documents are still loading.";
const NOT_IN_LIST = "That customer isn't in your list any more.";
const TOTAL = DIRECTORY_PAGE_SIZE + 30;

const label = (i: number) => String(i).padStart(4, "0");
const customer = (i: number, name = `Customer ${label(i)}`): Row => ({ id: `c${i}`, name, contact_name: "", email: "", phone: "", address: "", notes: "", mobile: "", updated_at: "t0", traceable_default: false });
const customers = (count: number) => Array.from({ length: count }, (_, i) => customer(i + 1));
const suppliers = (count: number): Row[] => Array.from({ length: count }, (_, i) => ({ id: `s${i + 1}`, name: `Supplier ${label(i + 1)}`, email: "" }));

let root: Root | null = null;
const settle = async () => { for (let i = 0; i < 25; i += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); }); };
async function open(page: FunctionComponent) {
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root!.render(createElement(page)));
  await settle();
}
async function leave() {
  await act(async () => root?.unmount());
  root = null;
  document.body.innerHTML = "";
}
/** Holds a read open until the returned function is called. */
function hold(read: string) {
  let release!: () => void;
  h.db.held[read] = new Promise<void>((resolve) => { release = resolve; });
  return async () => { h.db.held[read] = undefined; release(); await settle(); };
}
const page = () => document.body.textContent ?? "";
const rows = () => [...document.querySelectorAll("tbody tr")];
const rowOf = (name: string) => rows().find((row) => row.textContent?.includes(name));
async function press(text: string, within: ParentNode | undefined = document) {
  const button = [...(within?.querySelectorAll("button") ?? [])].find((entry) => entry.textContent?.trim() === text);
  if (!button) throw new Error(`No "${text}" button`);
  await act(async () => button.click());
}
async function submitForm() {
  await act(async () => { document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
  await settle();
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  Object.assign(h.db, { tables: {}, credits: [], held: {}, failing: new Set(), reads: [], organizationId: "org-a", messages: [], newLook: true });
  h.context.profile = { organization_id: "org-a" };
  clearDirectoryCache();
  window.history.replaceState(null, "", "/customers");
  window.matchMedia = ((query: string) => ({ matches: query.includes("min-width"), addEventListener: () => undefined, removeEventListener: () => undefined })) as unknown as typeof window.matchMedia;
  window.confirm = () => true;
});
afterEach(leave);

describe("rows opened with Show all or Show more stay open", () => {
  it("when a customer is archived", async () => {
    h.db.tables.customers = customers(TOTAL);
    await open(CustomersPage);
    expect(rows()).toHaveLength(DIRECTORY_PAGE_SIZE);
    await press("Show all");
    expect(rows()).toHaveLength(TOTAL);
    await press("Archive", rowOf(`Customer ${label(120)}`));
    await settle();
    expect(rowOf(`Customer ${label(120)}`)).toBeUndefined();
    expect(rows()).toHaveLength(TOTAL - 1);
  });

  it("when a customer is edited, before and after the document names are read again", async () => {
    h.db.tables.customers = customers(TOTAL);
    h.db.tables.jobs = [{ id: "j1", customer: "Only On A Job Ltd" }];
    await open(CustomersPage);
    await press("Show all");
    await press("Edit", rowOf(`Customer ${label(120)}`));
    const release = hold("names");
    await submitForm();
    expect(h.db.messages).toContain("Customer updated");
    expect(rows()).toHaveLength(TOTAL + 1);
    await release();
    expect(rows()).toHaveLength(TOTAL + 1);
  });

  it("when document names arrive late", async () => {
    h.db.tables.customers = customers(TOTAL * 2);
    h.db.tables.jobs = [{ id: "j1", customer: "Only On A Job Ltd" }];
    const release = hold("names");
    await open(CustomersPage);
    await press("Show 100 more");
    await release();
    expect(page()).toContain(`Showing 200 of ${TOTAL * 2 + 1} customers`);
    expect(rows()).toHaveLength(200);
    await leave();
    clearDirectoryCache();
    const releaseAgain = hold("names");
    await open(CustomersPage);
    await press("Show all");
    await releaseAgain();
    expect(rows()).toHaveLength(TOTAL * 2 + 1);
  });

  it("when a background refresh finds another supplier, and when one is deleted", async () => {
    h.db.tables.suppliers = suppliers(TOTAL);
    await open(SuppliersPage);
    await leave();
    h.db.tables.suppliers.push({ id: "s-new", name: "Zed Metals", email: "" });
    const release = hold("suppliers");
    await open(SuppliersPage);
    await press("Show all");
    expect(rows()).toHaveLength(TOTAL);
    await release();
    expect(rows()).toHaveLength(TOTAL + 1);
    const more = document.querySelector<HTMLElement>('[aria-label="More actions for Zed Metals"]')!;
    await act(async () => more.click());
    const remove = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((entry) => entry.textContent === "Delete")!;
    await act(async () => remove.click());
    await settle();
    expect(h.db.messages).toContain("Zed Metals deleted");
    expect(rows()).toHaveLength(TOTAL);
  });
});

describe("a supplier is never edited or deleted from the list kept from the last visit", () => {
  it("the kept list is on screen at once, and Edit and Delete work once this visit's own read is in", async () => {
    h.db.tables.suppliers = suppliers(2);
    await open(SuppliersPage);
    await leave();
    h.db.tables.suppliers[0].email = "new@supplier.example"; // a colleague's change meanwhile
    const release = hold("suppliers");
    await open(SuppliersPage);
    const edit = () => document.querySelector<HTMLButtonElement>('[aria-label="Edit Supplier 0001"]')!;
    const deleteItem = async () => {
      await act(async () => document.querySelector<HTMLElement>('[aria-label="More actions for Supplier 0001"]')!.click());
      return [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((entry) => entry.textContent === "Delete")!;
    };
    expect(rows()).toHaveLength(2);
    expect(edit().disabled).toBe(true);
    const held = await deleteItem();
    expect(held.disabled || held.getAttribute("aria-disabled") === "true").toBe(true);
    await act(async () => held.click());
    expect(h.db.tables.suppliers).toHaveLength(2);

    await release();
    expect(edit().disabled).toBe(false);
    await act(async () => edit().click());
    expect(document.querySelector<HTMLInputElement>('form input[name="email"]')?.defaultValue).toBe("new@supplier.example");
  });
});

describe("the first paint of Customers does not pass for a finished list", () => {
  it("reads the names on documents only once the saved customers are on screen, so they never hold them up", async () => {
    h.db.tables.customers = customers(2);
    const release = hold("customers");
    await open(CustomersPage);
    expect(h.db.reads).toContain("customers");
    expect(h.db.reads).not.toContain("names");
    await release();
    expect(rows()).toHaveLength(2);
    expect(h.db.reads).toContain("names");
  });

  it("shows a credit from the start, and says the document names are still loading", async () => {
    h.db.tables.customers = customers(2);
    h.db.tables.invoices = [{ id: "i1", customer: "Only On An Invoice Ltd" }];
    h.db.credits = [{ customer: `Customer ${label(1)}`, credit: 500 }];
    const release = hold("names");
    await open(CustomersPage);
    expect(rowOf(`Customer ${label(1)}`)?.textContent).toContain("Customer credit £500.00");
    expect(page()).toContain(NAMES_LOADING);
    await release();
    expect(rowOf("Only On An Invoice Ltd")).toBeDefined();
    expect(page()).not.toContain(NAMES_LOADING);
  });

  it("shows the credits warning from the start when the credits can't be read", async () => {
    h.db.tables.customers = customers(1);
    h.db.credits = null;
    hold("names");
    await open(CustomersPage);
    expect(rows()).toHaveLength(1);
    expect(page()).toContain(CUSTOMER_CREDITS_UNAVAILABLE);
  });

  it.each([["new", true], ["old", false]])("never says there are no customers, or none active, before the document names are in (%s look)", async (_look, newLook) => {
    h.db.newLook = newLook;
    h.db.tables.invoices = [{ id: "i1", customer: "Only On An Invoice Ltd" }];
    const release = hold("names");
    await open(CustomersPage);
    expect(page()).toContain(NAMES_LOADING);
    expect(page()).not.toContain("No customers yet");
    expect(page()).not.toContain("Active (0)");
    await release();
    expect(rowOf("Only On An Invoice Ltd")).toBeDefined();
    expect(page()).toContain("Active (1)");
  });

  it("does not say every customer is archived before the document names are in", async () => {
    h.db.tables.customers = customers(1);
    h.db.tables.record_archive_state = [{ record_table: "customers", record_id: "c1", state: "archived" }];
    h.db.tables.invoices = [{ id: "i1", customer: "Only On An Invoice Ltd" }];
    const release = hold("names");
    await open(CustomersPage);
    expect(page()).not.toContain("Every customer is archived");
    await release();
    expect(page()).toContain("Active (1)");
  });

  it("still says so once everything has been read and there are none", async () => {
    await open(CustomersPage);
    expect(page()).toContain("No customers yet");
    expect(page()).toContain("Active (0)");
    expect(page()).not.toContain(NAMES_LOADING);
  });
});

describe("a record saved elsewhere is never hidden by the cached list", () => {
  it("saveCustomer clears the saved company's cached customers, whoever calls it, and nothing else", async () => {
    for (const company of ["org-a", "org-b"]) writeDirectoryCache(company, "customers", ["cached"]);
    writeDirectoryCache("org-a", "suppliers", ["cached"]);
    await saveCustomer(newCustomerDraft("From A Quote Ltd"));
    expect(readDirectoryCache("org-a", "customers")).toBeNull();
    expect(readDirectoryCache("org-b", "customers")).toEqual(["cached"]);
    expect(readDirectoryCache("org-a", "suppliers")).toEqual(["cached"]);
  });

  it("saveSupplierToSupabase clears the saved company's cached suppliers, whoever calls it, and nothing else", async () => {
    for (const company of ["org-a", "org-b"]) writeDirectoryCache(company, "suppliers", ["cached"]);
    writeDirectoryCache("org-a", "customers", ["cached"]);
    await saveSupplierToSupabase({ name: "Steel Co", email: "" });
    expect(readDirectoryCache("org-a", "suppliers")).toBeNull();
    expect(readDirectoryCache("org-b", "suppliers")).toEqual(["cached"]);
    expect(readDirectoryCache("org-a", "customers")).toEqual(["cached"]);
  });

  it("imported customers show after one read, with the cached document names kept, while the documents are still being read", async () => {
    h.db.tables.customers = customers(1);
    h.db.tables.quotes = [{ id: "q1", customer: "Imported Ltd" }, { id: "q2", customer: "Only On A Quote Ltd" }];
    await open(CustomersPage);
    expect(rowOf("Imported Ltd")?.textContent).toContain("Not saved as a customer yet");
    await leave();
    h.db.tables.customers.push(customer(2, "Imported Ltd"));
    const release = hold("names");
    await open(CustomersPage);
    expect(rows()).toHaveLength(3);
    expect(rowOf("Imported Ltd")?.textContent).not.toContain("Not saved as a customer yet");
    expect(rowOf("Only On A Quote Ltd")?.textContent).toContain("Not saved as a customer yet");
    expect(page()).toContain(NAMES_LOADING);
    await release();
    expect(rows()).toHaveLength(3);
    expect(page()).not.toContain(NAMES_LOADING);
  });

  describe("the names found on documents, listed at once on a return visit and read again behind the list", () => {
    const nameReads = () => h.db.reads.filter((read) => read === "names").length;
    beforeEach(() => {
      h.db.tables.customers = customers(1);
      h.db.tables.quotes = [{ id: "q1", customer: "Only On A Quote Ltd" }];
    });
    afterEach(() => { vi.restoreAllMocks(); });

    it("a return visit straight after a quote was made for a new company: the kept names at once, then the new one", async () => {
      await open(CustomersPage);
      const first = nameReads();
      expect(first).toBeGreaterThan(0);
      await leave();
      h.db.tables.quotes = [{ id: "q2", customer: "Later Quote Ltd" }];
      const release = hold("names");
      await open(CustomersPage);
      expect(rowOf("Only On A Quote Ltd")).toBeDefined();
      expect(rowOf("Customer 0001")!.closest("[inert]")).toBeNull();
      expect(page()).toContain(NAMES_LOADING);
      await release();
      expect(nameReads()).toBe(first * 2);
      expect(rowOf("Later Quote Ltd")).toBeDefined();
      expect(rowOf("Only On A Quote Ltd")).toBeUndefined(); // no document says so any more
      expect(page()).not.toContain(NAMES_LOADING);
    });

    it("the documents aren't asked for until the list itself is in", async () => {
      await open(CustomersPage);
      const first = nameReads();
      await leave();
      const release = hold("customers");
      await open(CustomersPage);
      expect(nameReads()).toBe(first);
      await release();
      expect(nameReads()).toBe(first * 2);
    });

    it("a customer saved elsewhere in between: the kept names are still listed at once", async () => {
      await open(CustomersPage);
      await leave();
      invalidateDirectoryCache("org-a", "customers");
      hold("names");
      await open(CustomersPage);
      expect(rowOf("Only On A Quote Ltd")).toBeDefined();
    });

    it("a reading behind the list that fails leaves the kept names, says which documents, and isn't kept", async () => {
      h.db.tables.jobs = [{ id: "j1", customer: "Only On A Job Ltd" }];
      await open(CustomersPage);
      await leave();
      h.db.failing.add("quotes");
      h.db.tables.jobs.push({ id: "j2", customer: "Later Job Ltd" });
      await open(CustomersPage);
      for (const name of ["Only On A Quote Ltd", "Only On A Job Ltd", "Later Job Ltd"]) expect(rowOf(name), name).toBeDefined();
      expect(document.querySelector('[data-testid="customer-sources-incomplete"]')?.textContent).toMatch(/quotes/i);
      expect(readDirectoryCache<{ names: string[] }>("org-a", "document_customers")?.names).not.toContain("Later Job Ltd");
    });

    it("they are kept for five minutes from when the documents were read, whatever visits there were", async () => {
      const now = Date.now();
      await open(CustomersPage);
      await leave();
      const clock = vi.spyOn(Date, "now").mockReturnValue(now + 4 * 60_000);
      hold("names");
      await open(CustomersPage);
      await leave();
      expect(readDirectoryCache("org-a", "document_customers")).not.toBeNull();
      clock.mockReturnValue(now + 6 * 60_000);
      expect(readDirectoryCache("org-a", "document_customers")).toBeNull();
    });

    it("always after a customer is saved on the page", async () => {
      await open(CustomersPage);
      const first = nameReads();
      h.db.tables.quotes.push({ id: "q2", customer: "Later Quote Ltd" });
      await press("Edit", rowOf("Customer 0001"));
      await submitForm();
      expect(nameReads()).toBe(first * 2);
      expect(rowOf("Later Quote Ltd")).toBeDefined();
    });

    it("a reading that missed a kind of document says so, and is never used again: the next visit reads them all", async () => {
      h.db.failing.add("jobs");
      await open(CustomersPage);
      expect(document.querySelector('[data-testid="customer-sources-incomplete"]')).not.toBeNull();
      const first = nameReads();
      await leave();
      h.db.failing.clear();
      h.db.tables.jobs = [{ id: "j1", customer: "Only On A Job Ltd" }];
      const release = hold("names");
      await open(CustomersPage);
      expect(document.querySelector('[data-testid="customer-sources-incomplete"]')).not.toBeNull(); // still what the list on screen is
      await release();
      expect(nameReads()).toBeGreaterThan(first);
      expect(rowOf("Only On A Job Ltd")).toBeDefined();
      expect(document.querySelector('[data-testid="customer-sources-incomplete"]')).toBeNull();
    });

    it("another company's page never uses them", async () => {
      await open(CustomersPage);
      const first = nameReads();
      await leave();
      h.context.profile = { organization_id: "org-b" };
      h.db.tables.quotes = [];
      await open(CustomersPage);
      expect(nameReads()).toBeGreaterThan(first);
      expect(page()).not.toContain("Only On A Quote Ltd");
    });
  });

  it("the list kept from the last visit is shown at once, marked as updating, and nothing in it works until this visit's read is in", async () => {
    h.db.tables.customers = customers(2);
    await open(CustomersPage);
    await leave();
    h.db.tables.customers[0].email = "new@customer.example"; // a colleague's change meanwhile
    const release = hold("customers");
    await open(CustomersPage);
    expect(rows()).toHaveLength(2);
    expect(rows()[0].closest("[inert]")).not.toBeNull();
    expect(document.querySelector('[data-testid="list-updating"]')).not.toBeNull();
    await release();
    expect(rows()[0].closest("[inert]")).toBeNull();
    expect(document.querySelector('[data-testid="list-updating"]')).toBeNull();
    await press("Edit", rowOf("Customer 0001"));
    expect(document.querySelector<HTMLInputElement>('form input[name="email"]')?.defaultValue).toBe("new@customer.example");
  });

  it("Show works at once on the list kept from the last visit; its rows, their actions and Export wait for this visit's read, whatever is shown", async () => {
    h.db.tables.customers = customers(2);
    h.db.tables.record_archive_state = [{ record_table: "customers", record_id: "c2", state: "archived" }];
    await open(CustomersPage);
    await leave();
    const release = hold("customers");
    await open(CustomersPage);
    const button = (start: string) => [...document.querySelectorAll("button")].find((entry) => entry.textContent?.trim().startsWith(start))!;
    const waiting = (element: Element) => element.closest("[inert]") !== null;
    expect(waiting(button("Archived"))).toBe(false);
    await press("Archived (1)");
    expect(rows().map((row) => row.querySelector("th")?.textContent)).toEqual(["Customer 0002"]);
    expect(waiting(rows()[0])).toBe(true);
    expect(waiting(button("Export"))).toBe(true);
    await press("Active (1)");
    expect(rows().map((row) => row.querySelector("th")?.textContent)).toEqual(["Customer 0001"]);
    await release();
    expect(waiting(rows()[0])).toBe(false);
    expect(waiting(button("Export"))).toBe(false);
  });

  it("Export still waits when nothing of the kept list matches Show", async () => {
    h.db.tables.customers = customers(2);
    await open(CustomersPage);
    await leave();
    const release = hold("customers");
    await open(CustomersPage);
    await press("Archived (0)");
    const waiting = () => [...document.querySelectorAll("button")].find((entry) => entry.textContent?.trim() === "Export")!.closest("[inert]") !== null;
    expect(waiting()).toBe(true);
    expect(page()).not.toContain("No archived customers.");
    await release();
    expect(waiting()).toBe(false);
    expect(page()).toContain("No archived customers.");
  });

  it("a return visit whose read fails says so, and doesn't leave last visit's list standing as this one's", async () => {
    h.db.tables.customers = customers(2);
    await open(CustomersPage);
    await leave();
    h.db.failing.add("customers");
    await open(CustomersPage);
    expect(page()).toContain("Couldn’t load customers");
    expect(rows()).toHaveLength(0);
    expect(page()).not.toContain("No customers yet");
  });

  it("a link to a customer the cached list doesn't have waits for the fresh read, then opens it", async () => {
    h.db.tables.customers = customers(1);
    await open(CustomersPage);
    await leave();
    h.db.tables.customers.push(customer(2, "Imported Ltd"));
    window.history.replaceState(null, "", "/customers?customer=c2");
    const release = hold("customers");
    await open(CustomersPage);
    expect(rows()).toHaveLength(1);
    expect(h.db.messages).not.toContain(NOT_IN_LIST);
    await release();
    expect(h.db.messages).not.toContain(NOT_IN_LIST);
    expect(document.querySelector<HTMLInputElement>('input[name="name"]')?.value).toBe("Imported Ltd");
  });

  it("a link to a customer that really has gone still says so, but not when the list couldn't be read", async () => {
    h.db.tables.customers = customers(1);
    window.history.replaceState(null, "", "/customers?customer=gone");
    h.db.failing.add("customers");
    await open(CustomersPage);
    expect(h.db.messages).not.toContain(NOT_IN_LIST);
    h.db.failing.clear();
    await press("Retry");
    await settle();
    expect(h.db.messages).toContain(NOT_IN_LIST);
  });

  it("document names already listed for one company are never merged into another's list", async () => {
    h.db.tables.customers = customers(1);
    h.db.tables.quotes = [{ id: "q1", customer: "Company A Secret Ltd" }];
    await open(CustomersPage);
    expect(page()).toContain("Company A Secret Ltd");
    h.db.tables.customers = [customer(9, "Company B Customer")];
    h.db.tables.quotes = [];
    hold("names");
    h.context.profile = { organization_id: "org-b" };
    await act(async () => root!.render(createElement(CustomersPage)));
    await settle();
    expect(page()).toContain("Company B Customer");
    expect(page()).not.toContain("Company A Secret Ltd");
  });
});
