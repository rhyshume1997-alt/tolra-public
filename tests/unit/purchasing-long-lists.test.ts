// @vitest-environment jsdom
/**
 * BOUNDARY (module 4): the real Purchase orders and Delivery notes pages with long lists and slow second reads. Inputs: a pretend database whose
 * tables can be held back or fail. Outputs: what a person sees, ticks, exports and saves.
 * Must not change: drawing fewer rows never changes what is ticked, counted or exported; a link or an invoice whose details are still on their way,
 * or couldn't be read, is never shown as none; saving an order never clears its link; filters come back on a return visit but a link's filter wins.
 */
import { readFileSync } from "node:fs";

import { act, createElement, useInsertionEffect, type ComponentType } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;

const h = vi.hoisted(() => {
  const s = {
    tables: {} as Record<string, Array<Record<string, unknown>>>,
    fails: new Set<string>(),
    /** Answers for these tables wait until the promise is done. */
    held: new Map<string, Promise<void>>(),
    reads: [] as Array<{ table: string; columns: string; ids: string[] | null }>,
    updates: [] as Array<Record<string, unknown>>,
    exported: [] as Array<{ scope: Array<Record<string, unknown>> }>,
    rpc: [] as Array<Record<string, unknown>>,
    rpcFails: false,
    /** What the database does to a note when it is sent out. */
    onUpdate: null as null | ((row: Record<string, unknown>) => Record<string, unknown>),
  };
  const TIMEOUT = { code: "57014", message: "canceling statement due to statement timeout" };
  function from(table: string) {
    let columns = "";
    let ids: string[] | null = null;
    let update: Record<string, unknown> | null = null;
    let range = [0, 999];
    let one = false;
    async function run() {
      if (update) {
        s.updates.push(update);
        s.tables[table] = s.tables[table].map((row) => (ids!.includes(String(row.id)) ? { ...row, ...update, ...(s.onUpdate?.(row) ?? {}) } : row));
        return { data: ids!.map((id) => ({ id })), error: null };
      }
      s.reads.push({ table, columns, ids });
      const failed = s.fails.has(table);
      const rows = structuredClone((s.tables[table] ?? []).filter((row) => !ids || ids.includes(String(row.id))).slice(range[0], range[1] + 1));
      await s.held.get(table);
      if (failed) return { data: null, error: TIMEOUT };
      return { data: one ? (rows[0] ?? null) : rows, error: null };
    }
    const query: Record<string, unknown> = { then: (ok: (a: unknown) => unknown, bad: (e: unknown) => unknown) => run().then(ok, bad) };
    for (const step of ["order", "not", "is", "limit", "neq", "ilike", "or", "gte", "lte"]) query[step] = () => query;
    query.eq = (column: string, value: string) => { if (column === "id") ids = [value]; return query; };
    query.select = (value: string) => { columns ||= value; return query; };
    query.update = (value: Record<string, unknown>) => { update = value; return query; };
    query.in = (column: string, value: string[]) => { if (column === "id") ids = value; return query; };
    query.range = (a: number, b: number) => { range = [a, b]; return query; };
    query.single = query.maybeSingle = () => { one = true; return query; };
    return query;
  }
  const supabase = {
    from,
    rpc: async (name: string) => (name === "uninvoiced_delivery_notes" ? (s.rpcFails ? { data: null, error: TIMEOUT } : { data: s.rpc, error: null }) : { data: null, error: null }),
    auth: { getUser: async () => ({ data: { user: { id: "u1" } }, error: null }), getSession: async () => ({ data: { session: null } }) },
  };
  const company = { name: "Example Ltd", documentName: "Example Ltd", addressLines: [], vatRegistered: true, defaultVatRate: 20 };
  const user = { user: { id: "u1" }, profile: { id: "u1", organization_id: "org-a", role: "admin" }, loading: false, error: null, activeRole: "admin", organizations: [], hiddenSections: [], session: {}, hasRole: () => true, hasAnyRole: () => true };
  return { s, supabase, company, user };
});

vi.mock("@/lib/supabase", () => ({ supabase: h.supabase, isSupabaseConfigured: true }));
vi.mock("@/lib/use-user", () => ({ useUser: () => h.user, useMaybeUser: () => h.user }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push() {}, replace() {} }), usePathname: () => "/", useSearchParams: () => new URLSearchParams(window.location.search) }));
vi.mock("sonner", () => ({ toast: Object.assign(() => undefined, { info() {}, warning() {}, error() {}, success() {}, dismiss() {} }) }));
vi.mock("@/lib/company", async (original) => ({ ...(await original<object>()), useCompanyProfile: () => ({ profile: h.company, loading: false }), requireCompanyProfile: async () => h.company }));
vi.mock("@/lib/audit", () => ({ auditEvent: async () => true }));
vi.mock("@/lib/use-company-ui-switch", () => ({ useCompanyUiSwitch: () => false }));
vi.mock("@/lib/db-features", async (original) => ({ ...(await original<object>()), databaseHas124: async () => true }));
vi.mock("@/lib/export-records", () => ({ exportSpreadsheet: async (_kind: string, _name: string, _columns: unknown, scope: Row[]) => { h.s.exported.push({ scope }); } }));
vi.mock("@/components/activity-panel", () => ({ ActivityPanel: () => null }));
vi.mock("@/components/document-attachments", () => ({ DocumentAttachments: () => null }));
vi.mock("@/components/material-certs/material-certs-panel", () => ({ MaterialCertsPanel: ({ jobNo }: { jobNo: string | null }) => createElement("p", { "data-testid": "certs-job" }, String(jobNo)) }));

import DeliveryNotesPage from "@/app/(dashboard)/delivery-notes/page";
import PurchaseOrdersPage from "@/app/(dashboard)/purchase-orders/page";
import { DeliveryNoteTable } from "@/components/delivery-notes/delivery-note-table";
import { PurchaseOrderTable } from "@/components/purchase-orders/purchase-order-table";
import { toDeliveryNoteRow } from "@/lib/delivery-notes/delivery-note-row";
import { forgetKeptLists } from "@/lib/kept-lists";
import { startListAfresh, writeKeptView } from "@/lib/kept-view";
import { toPurchaseOrderRow } from "@/lib/purchase-orders/purchase-order-row";

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("min-width"), media: query, addEventListener() {}, removeEventListener() {} }));
Object.assign(Element.prototype, { scrollIntoView() {}, hasPointerCapture: () => false });

let root: Root | null = null;
const settle = async () => { for (let i = 0; i < 14; i += 1) await act(async () => { await new Promise((done) => setTimeout(done, 4)); }); };
async function visit(page: ComponentType, url: string) {
  window.history.replaceState(null, "", url);
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(createElement(page)));
  await settle();
}
/** A link pressed inside the app: the address changes only as the new page is put on the screen, after it was first drawn (as next/navigation does). */
async function follow(page: ComponentType, url: string) {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const Arrive = () => { useInsertionEffect(() => { window.history.pushState(null, "", url); }, []); return createElement(page); };
  await act(async () => root!.render(createElement(Arrive)));
  await settle();
}
async function leave() {
  if (root) await act(async () => root!.unmount());
  root = null;
  document.body.innerHTML = "";
}
function hold(table: string) {
  let done!: () => void;
  h.s.held.set(table, new Promise<void>((resolve) => { done = resolve; }));
  return async () => { h.s.held.delete(table); done(); await settle(); };
}
const named = (name: string | RegExp) => [...document.querySelectorAll<HTMLElement>("button, input, a")].filter((el) => {
  const label = el.getAttribute("aria-label") ?? el.textContent!.trim();
  return (typeof name === "string" ? label === name : name.test(label)) && !el.closest("[inert], [aria-hidden=true]");
});
async function press(name: string | RegExp) {
  const [target] = named(name);
  if (!target) throw new Error(`Nothing to press: ${name}`);
  await act(async () => target.click());
  await settle();
}
const rows = () => document.querySelectorAll("tbody tr").length;
const text = (id: string) => document.querySelector(`[data-testid=${id}]`)?.textContent ?? null;
const orders = (count: number, fields: (n: number) => Row = () => ({})) => Array.from({ length: count }, (_, i): Row => ({
  id: `p${i}`, po_ref: `PO-${i}`, supplier: "Steel Co", order_date: "2026-12-20", expected_delivery: "2099-12-30", total_value: 10, status: "issued", items: [], quote_id: null, job_id: null, linked_net: null, ...fields(i),
}));
const notes = (count: number, fields: (n: number) => Row = () => ({})) => Array.from({ length: count }, (_, i): Row => ({
  id: `d${i}`, dn_number: `DLN-${i}`, customer: "Example Ltd", delivery_date: "2026-12-20", status: "despatched", invoice_id: null, ...fields(i),
}));

beforeEach(() => {
  forgetKeptLists();
  window.localStorage.clear();
  Object.assign(h.s, { tables: {}, fails: new Set(), held: new Map(), reads: [], updates: [], exported: [], rpc: [], rpcFails: false, onUpdate: null });
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(async () => {
  await leave();
  vi.restoreAllMocks();
});

describe.each([
  ["Purchase orders", PurchaseOrdersPage, "/purchase-orders", "purchase orders", () => { h.s.tables.purchase_orders = orders(250); }],
  ["Delivery notes", DeliveryNotesPage, "/delivery-notes", "delivery notes", () => { h.s.tables.delivery_notes = notes(250, () => ({ status: "awaiting" })); }],
] as Array<[string, ComponentType, string, string, () => void]>)("%s: a list of 250", (_, page, url, noun, fill) => {
  const footer = `${url.slice(1)}-pagination`;

  it("draws 100, says so, and draws more when asked", async () => {
    fill();
    await visit(page, url);
    expect(rows()).toBe(100);
    expect(text(footer)).toContain(`Showing 100 of 250 ${noun}`);
    await press("Show 100 more");
    expect(rows()).toBe(200);
    await press("Show 50 more");
    expect(rows()).toBe(250);
    expect(text(footer)).toBeNull();
  });

  it("the header box ticks the page; Select all ticks every filtered row, drawn or not", async () => {
    fill();
    await visit(page, url);
    await press(`Select the 100 ${noun} on this page`);
    expect(named("Archive selected (100)")).toHaveLength(1);
    await press("Select all 250 filtered");
    expect(named("Archive selected (250)")).toHaveLength(1);
    expect(rows()).toBe(100);
  });

  it("a return visit draws the rows asked for before; another filter, and another person, start at one page", async () => {
    fill();
    await visit(page, url);
    await press("Show all");
    expect(rows()).toBe(250);
    await leave();
    await visit(page, url);
    expect(rows()).toBe(250);
    await press(/^(Issued|Awaiting)$/); // every record has this status, so only the filter changed
    expect(rows()).toBe(100);
    await leave();
    forgetKeptLists();
    await visit(page, url);
    expect(rows()).toBe(100);
  });
});

describe("the first rows", () => {
  const shared = {
    total: 60, view: "table", isVisible: () => true, saving: false, canArchive: false, setArchive: async () => undefined, onTick: () => undefined, onHeader: () => undefined,
    drawnTicked: false, isTicked: () => false, phaseOf: () => "open" as const, manual: new Map(),
  };
  const none = () => undefined;
  const drawnFirst = (html: string) => html.split("<tbody")[1].match(/<tr/g)!.length;

  it("20 are drawn before the rest, so that the list shows at once", () => {
    const po = createElement(PurchaseOrderTable, {
      ...shared, rows: orders(60).map(toPurchaseOrderRow), vat: { registered: true, standardRate: 20 }, actions: { view: none, edit: none, issue: none, recordSent: none, markReceived: none },
    });
    const dn = createElement(DeliveryNoteTable, {
      ...shared, rows: notes(60).map(toDeliveryNoteRow), canEmail: true, invoiceOf: () => null, actions: { view: none, edit: none, despatch: none, sign: none, email: none },
    });
    expect(drawnFirst(renderToStaticMarkup(po))).toBe(20);
    expect(drawnFirst(renderToStaticMarkup(dn))).toBe(20);
  });
});

describe("a list whose order or note the page has just moved", () => {
  /** Types into a field the way a person does, so React sees it. */
  const type = (field: HTMLInputElement | HTMLTextAreaElement, value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const cells = () => document.querySelector("tbody")!.textContent!;

  it.each([
    { name: "Mark Received", page: PurchaseOrdersPage, url: "/purchase-orders", moved: "PO-0", other: "PO-1", go: () => press("Mark Received") },
    { name: "Cancel order", page: PurchaseOrdersPage, url: "/purchase-orders", moved: "PO-0", other: "PO-1", go: async () => {
      await press("View");
      await press("Cancel order");
      await type(document.querySelector("textarea[maxlength]")!, "Ordered twice");
      await act(async () => [...document.querySelectorAll<HTMLElement>("[role=alertdialog] button, [role=dialog] button")].filter((el) => el.textContent!.trim() === "Cancel order").at(-1)!.click());
      await settle();
    } },
    { name: "Mark Signed", page: DeliveryNotesPage, url: "/delivery-notes", moved: "DLN-0", other: "DLN-1", go: async () => {
      await press("Mark Signed");
      const signedBy = document.querySelector<HTMLInputElement>("input[name=signed_by_name]")!;
      signedBy.value = "Sam Example";
      await act(async () => { signedBy.closest("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
      await settle();
    } },
  ])("$name shows it where it went; the next visit starts from Open with the rest, not from that jump", async ({ page, url, moved, other, go }) => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    h.s.tables.purchase_orders = orders(3);
    h.s.tables.delivery_notes = notes(3);
    await visit(page, url);
    expect(rows()).toBe(3);
    await go();
    expect(h.s.updates).toHaveLength(1);
    expect(rows()).toBe(1);
    expect(cells()).toContain(moved);
    await leave();
    await visit(page, url);
    expect(cells()).toContain(other);
    expect(rows()).toBe(2);
  });

  it("a link to the list from another page opens it as if for the first time; the menu opens it as it was left", async () => {
    h.s.tables.purchase_orders = orders(2, (n) => (n ? { status: "received", received_at: "2026-12-20T00:00:00Z" } : { expected_delivery: "2026-12-01" }));
    await visit(PurchaseOrdersPage, "/purchase-orders");
    await press(/^Done/);
    await leave();
    await follow(PurchaseOrdersPage, "/purchase-orders");
    expect(cells()).toContain("PO-1");
    expect(cells()).not.toContain("PO-0");
    await leave();
    startListAfresh("/purchase-orders");
    await follow(PurchaseOrdersPage, "/purchase-orders");
    expect(cells()).toContain("PO-0");
  });
});

describe("Purchase orders", () => {
  it("an export with nothing ticked is every filtered order, not only the drawn ones", async () => {
    h.s.tables.purchase_orders = orders(130);
    await visit(PurchaseOrdersPage, "/purchase-orders");
    await act(async () => { named("Export")[0].dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); });
    await settle();
    await act(async () => [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((el) => el.textContent!.trim() === "CSV")!.click());
    await settle();
    expect(h.s.exported[0].scope).toHaveLength(130);
  });

  it("the filter chosen is still there on a return visit, and a ?filter= link is not mixed with it", async () => {
    h.s.tables.purchase_orders = orders(3, (n) => ({ status: n ? "issued" : "draft", expected_delivery: n === 1 ? "2020-01-01" : "2099-12-30" }));
    await visit(PurchaseOrdersPage, "/purchase-orders");
    await press("Draft");
    expect(rows()).toBe(1);
    await leave();
    await visit(PurchaseOrdersPage, "/purchase-orders");
    expect(rows()).toBe(1);
    await leave();
    await visit(PurchaseOrdersPage, "/purchase-orders?filter=late");
    expect(document.querySelector("tbody")!.textContent).toContain("PO-1");
    expect(rows()).toBe(1);
    await press("Show everything");
    expect(rows()).toBe(3);
  });

  it.each([
    { name: "Purchase orders", page: PurchaseOrdersPage, path: "purchase-orders", filter: "late", chip: "Draft" },
    { name: "Delivery notes", page: DeliveryNotesPage, path: "delivery-notes", filter: "not-invoiced", chip: "Awaiting" },
  ])("$name: a ?filter= link pressed inside the app shows all of its records, whoever and whatever was chosen earlier", async ({ page, path, filter, chip }) => {
    h.s.tables.purchase_orders = orders(3, (n) => ({ supplier: n ? "Steel Co" : "Bolt Co", expected_delivery: "2020-01-01" }));
    h.s.tables.delivery_notes = notes(3, (n) => ({ customer: n ? "Example Ltd" : "Bolt Co" }));
    writeKeptView("org-a:u1", path, "lookup", { name: "bolt co", from: "", to: "" });
    await visit(page, `/${path}`);
    expect(rows()).toBe(1);
    await press(chip);
    await leave();
    await follow(page, `/${path}?filter=${filter}`);
    expect(rows()).toBe(3);
    await press("Show everything");
    expect(rows()).toBe(3);
  });

  it("the orders show before the linked jobs' numbers; an opened order says its link is loading, then its number", async () => {
    h.s.tables.purchase_orders = orders(1, () => ({ job_id: "j1" }));
    h.s.tables.jobs = [{ id: "j1", job_no: "J-7", customer: "Example Ltd" }];
    const release = hold("jobs");
    await visit(PurchaseOrdersPage, "/purchase-orders");
    expect(rows()).toBe(1);
    await press("View");
    expect(text("po-view-link")).toContain("Job (loading…)");
    expect(text("certs-job")).toBeNull();
    await release();
    expect(text("po-view-link")).toContain("Job J-7 - Example Ltd");
    expect(text("certs-job")).toBe("J-7");
  });

  it("a job that can't be read is still shown as a link, and is asked for again when the order is opened", async () => {
    h.s.tables.purchase_orders = orders(1, () => ({ job_id: "j1" }));
    h.s.tables.jobs = [{ id: "j1", job_no: "J-7", customer: "Example Ltd" }];
    h.s.fails.add("jobs");
    await visit(PurchaseOrdersPage, "/purchase-orders");
    await press("View");
    expect(text("po-view-link")).toContain("Job (job)");
    await press("Close");
    h.s.fails.clear();
    await press("View");
    expect(text("po-view-link")).toContain("Job J-7");
  });

  it("saving an order while its job's number is loading, or couldn't be read, keeps the link", async () => {
    h.s.tables.purchase_orders = orders(1, () => ({ job_id: "j1", linked_net: 4 }));
    const release = hold("jobs");
    await visit(PurchaseOrdersPage, "/purchase-orders");
    await press("Edit");
    expect(text("po-edit-link")).toContain("Job (loading…)");
    await press("Save Changes");
    expect(h.s.updates).toHaveLength(1);
    expect(h.s.updates[0]).toMatchObject({ quote_id: null, job_id: "j1", linked_net: 4 });
    h.s.fails.add("jobs");
    await release();
    await press("Edit");
    await press("Save Changes");
    expect(h.s.updates[1]).toMatchObject({ quote_id: null, job_id: "j1", linked_net: 4 });
  });

  it("the rows' links are not loaded ahead: each would cost a server check for a page few people open", () => {
    for (const file of ["components/purchase-orders/purchase-order-table.tsx", "components/delivery-notes/delivery-note-table.tsx"]) {
      const links = readFileSync(file, "utf8").match(/<Link [^>]*>/g)!;
      expect(links.length, file).toBeGreaterThan(0);
      for (const link of links) expect(link, file).toContain("prefetch={false}");
    }
  });
});

describe("Delivery notes: what happened to the invoice", () => {
  const states = () => [...document.querySelectorAll("[data-testid=note-invoice-state]")].map((el) => el.textContent);
  const linkReads = () => h.s.reads.filter((read) => read.table === "delivery_notes" && read.columns === "id, invoice_id");

  it("uses the invoice each note came with, and asks only for the drawn notes' invoices", async () => {
    h.s.tables.delivery_notes = notes(150, (n) => ({ invoice_id: `i${n}` }));
    h.s.tables.invoices = Array.from({ length: 150 }, (_, n) => ({ id: `i${n}`, status: n ? "issued" : "draft", invoice_ref: n ? `INV-${n}` : null }));
    await visit(DeliveryNotesPage, "/delivery-notes");
    expect(linkReads()).toEqual([]);
    expect(states()).toHaveLength(100);
    expect(states()).toContain("Draft invoice created");
    expect(h.s.reads.filter((read) => read.table === "invoices").map((read) => read.ids!.length)).toEqual([100]);
    await press("Show 50 more");
    expect(states()).toHaveLength(150);
    expect(h.s.reads.filter((read) => read.table === "invoices").map((read) => read.ids!.length)).toEqual([100, 50]);
  });

  it("says it is checking, then what it found; a void invoice is none", async () => {
    h.s.tables.delivery_notes = notes(2, (n) => ({ invoice_id: `i${n}` }));
    h.s.tables.invoices = [{ id: "i0", status: "issued", invoice_ref: "INV-9" }, { id: "i1", status: "void", invoice_ref: "INV-8" }];
    const release = hold("invoices");
    await visit(DeliveryNotesPage, "/delivery-notes");
    expect(document.querySelector("tbody")!.textContent).toContain("Checking its invoice…");
    await release();
    expect(states()).toEqual(["Invoiced INV-9"]);
    expect(document.querySelector("tbody")!.textContent).not.toContain("Checking its invoice…");
  });

  it("an invoice that can't be read is not shown as no invoice", async () => {
    h.s.tables.delivery_notes = notes(1, () => ({ invoice_id: "i0" }));
    h.s.fails.add("invoices");
    await visit(DeliveryNotesPage, "/delivery-notes");
    expect(states()).toEqual(["Couldn't check its invoice"]);
  });

  it("nor is a note whose reason can't be read; with an answer, the reason shows", async () => {
    h.s.tables.delivery_notes = notes(1);
    h.s.rpcFails = true;
    await visit(DeliveryNotesPage, "/delivery-notes");
    expect(states()).toEqual(["Couldn't check its invoice"]);
    await leave();
    forgetKeptLists();
    h.s.rpcFails = false;
    await visit(DeliveryNotesPage, "/delivery-notes");
    expect(states()).toEqual([]);
  });

  it("a note sent out now is asked about by itself: the database may have drafted its invoice", async () => {
    h.s.tables.delivery_notes = notes(2, (n) => ({ status: n ? "despatched" : "awaiting", invoice_id: n ? "i1" : null }));
    h.s.tables.invoices = [{ id: "i1", status: "issued", invoice_ref: "INV-1" }, { id: "i0", status: "draft", invoice_ref: null }];
    h.s.onUpdate = () => ({ invoice_id: "i0" });
    await visit(DeliveryNotesPage, "/delivery-notes");
    expect(states()).toEqual(["Invoiced INV-1"]);
    await press("Mark Despatched");
    await press("Mark despatched");
    expect(linkReads().map((read) => read.ids)).toEqual([["d0"]]);
    expect(states().sort()).toEqual(["Draft invoice created", "Invoiced INV-1"]);
  });
});

describe("New delivery note", () => {
  it("doesn't ask about jobs until the form opens, and a choice made before the answer is kept", async () => {
    h.s.tables.delivery_notes = notes(1);
    h.s.tables.jobs = [{ id: "j1", job_no: "J-1" }];
    const release = hold("jobs");
    await visit(DeliveryNotesPage, "/delivery-notes");
    expect(h.s.reads.filter((read) => read.table === "jobs")).toEqual([]);
    await press("New delivery note");
    expect(h.s.reads.filter((read) => read.table === "jobs").length).toBeGreaterThan(0);
    expect(document.querySelector("[role=dialog]")!.textContent).toContain("Loading…");
    await press("Without an order");
    await release();
    expect(named("Without an order")[0].getAttribute("aria-pressed")).toBe("true");
  });

  it("opens on a job when there is one to pick, and on a sales order when there is none", async () => {
    h.s.tables.delivery_notes = notes(1);
    h.s.tables.jobs = [{ id: "j1", job_no: "J-1" }];
    await visit(DeliveryNotesPage, "/delivery-notes");
    await press("New delivery note");
    expect(named("From a job")[0].getAttribute("aria-pressed")).toBe("true");
    await leave();
    h.s.tables.jobs = [];
    await visit(DeliveryNotesPage, "/delivery-notes");
    await press("New delivery note");
    expect(named("From a sales order")[0].getAttribute("aria-pressed")).toBe("true");
  });
});
