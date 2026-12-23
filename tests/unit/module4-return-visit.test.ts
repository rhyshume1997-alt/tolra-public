// @vitest-environment jsdom
/**
 * BOUNDARY (module 4): the real Invoices, Delivery notes and Purchase orders pages on a return visit, and an issued invoice whose recorded
 * details can't be read. Inputs: a pretend database whose list answers can be held back. Outputs: what a person can read, press, print and send.
 * Must not change: last visit's rows can be seen but not used until this visit's own read lands; a link opens only what that read has; an
 * issued invoice is never shown, printed or sent with today's company or customer details in place of the ones recorded at issue.
 */
import { act, createElement, type ComponentType } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;
type Answer = { data: unknown; error: unknown };

const h = vi.hoisted(() => {
  const s = {
    tables: {} as Record<string, Array<Record<string, unknown>>>,
    snapshot: null as Record<string, unknown> | null,
    snapshotFails: false,
    linesFail: false,
    listFails: false,
    /** While set, a list read has seen its rows but its answer is still on its way. */
    held: null as Promise<void> | null,
    rpc: (async () => ({ data: null, error: null })) as (name: string) => Promise<{ data: unknown; error: unknown }>,
    redesign: false,
    mailProvider: true,
    said: { info: [] as string[], error: [] as string[], success: [] as string[] },
    pdfs: [] as Array<Record<string, unknown>>,
    sends: [] as Array<{ request: { pdf: { build: () => Promise<Blob> } } }>,
  };
  const failed = { data: null, error: { code: "57014", message: "canceling statement due to statement timeout" } };
  const lists = ["invoices", "delivery_notes", "purchase_orders"];
  function from(table: string) {
    let columns = "";
    let update: Record<string, unknown> | null = null;
    let ids: string[] | null = null;
    let first = 0;
    let one = false;
    async function run(): Promise<{ data: unknown; error: unknown }> {
      const rows = s.tables[table] ?? [];
      if (update) {
        s.tables[table] = rows.map((row) => (ids!.includes(String(row.id)) ? { ...row, ...update } : row));
        return { data: ids!.map((id) => ({ id })), error: null };
      }
      if (columns === "issuer_snapshot, customer_snapshot") return s.snapshotFails ? failed : { data: s.snapshot, error: null };
      if (table === "invoice_line_items" && s.linesFail) return failed;
      if (one) return { data: null, error: null };
      const seen = structuredClone(first === 0 ? rows : []);
      if (lists.includes(table) && !ids) {
        const fails = s.listFails;
        if (s.held) await s.held;
        if (fails) return failed;
      }
      return { data: seen, error: null };
    }
    const query: Record<string, unknown> = { then: (ok: (a: unknown) => unknown, bad: (e: unknown) => unknown) => run().then(ok, bad) };
    for (const step of ["order", "not", "is", "eq", "limit", "neq"]) query[step] = () => query;
    query.select = (value: string) => { columns ||= value; return query; };
    query.update = (value: Record<string, unknown>) => { update = value; return query; };
    query.in = (_: string, value: string[]) => { ids = value; return query; };
    query.range = (start: number) => { first = start; return query; };
    query.single = query.maybeSingle = () => { one = true; return query; };
    return query;
  }
  const supabase = {
    from,
    rpc: (name: string) => {
      const query: Record<string, unknown> = { then: (ok: (a: unknown) => unknown, bad: (e: unknown) => unknown) => (name === "customer_credit" ? Promise.resolve({ data: [], error: null }) : s.rpc(name)).then(ok, bad) };
      for (const step of ["order", "limit", "eq", "select"]) query[step] = () => query;
      return query;
    },
    auth: { getUser: async () => ({ data: { user: { id: "u1" } }, error: null }), getSession: async () => ({ data: { session: null } }) },
  };
  const company = {
    name: "Today Ltd", documentName: "Today Ltd", addressLines: ["1 New Street"], phone: "", fax: "", email: "", website: "", vatNumber: "GB-TODAY", vatRegistered: true,
    defaultVatRate: 20, defaultInvoiceTerms: "30 days", defaultQuoteTerms: "", defaultCustomerMessage: [], defaultInvoiceMessage: [],
  };
  const user = {
    user: { id: "u1" }, profile: { id: "u1", organization_id: "org-a", role: "admin" }, loading: false, error: null, activeRole: "admin", organizations: [], hiddenSections: [], session: {},
    hasRole: () => true, hasAnyRole: () => true,
  };
  return { s, supabase, company, user };
});

vi.mock("@/lib/supabase", () => ({ supabase: h.supabase, isSupabaseConfigured: true }));
vi.mock("@/lib/use-user", () => ({ useUser: () => h.user, useMaybeUser: () => h.user }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push() {}, replace() {} }), usePathname: () => "/", useSearchParams: () => new URLSearchParams(window.location.search) }));
vi.mock("sonner", () => {
  const say = (kind: "info" | "error" | "success") => (text: string) => { h.s.said[kind].push(text); };
  return { toast: Object.assign(say("info"), { info: say("info"), warning: say("info"), error: say("error"), success: say("success"), dismiss() {} }) };
});
vi.mock("@/lib/company", async (original) => ({ ...(await original<object>()), useCompanyProfile: () => ({ profile: h.company, loading: false }), requireCompanyProfile: async () => h.company }));
vi.mock("@/lib/customers", async (original) => ({ ...(await original<object>()), resolveCustomer: async () => null, resolveCustomerAddress: async (name: string) => [name, "Today's Address"] }));
vi.mock("@react-pdf/renderer", () => ({ pdf: (element: { props: { data: Record<string, unknown> } }) => { h.s.pdfs.push(element.props.data); return { toBlob: async () => new Blob() }; } }));
vi.mock("@/components/pdf/InvoicePDF", () => ({ InvoicePDF: () => null }));
vi.mock("@/lib/email/provider-connected", () => ({ useEmailProviderConnected: () => h.s.mailProvider, emailProviderConnected: async () => h.s.mailProvider }));
vi.mock("@/lib/email/document-send", () => ({ openDocumentSend: async (input: (typeof h.s.sends)[number]) => { h.s.sends.push(input); } }));
vi.mock("@/lib/audit", () => ({ auditEvent: async () => undefined }));
vi.mock("@/lib/use-company-ui-switch", () => ({ useCompanyUiSwitch: () => h.s.redesign }));
vi.mock("@/lib/db-features", async (original) => ({ ...(await original<object>()), databaseHas124: async () => false }));
vi.mock("@/components/activity-panel", () => ({ ActivityPanel: () => null }));
vi.mock("@/components/credit-notes-panel", () => ({ CreditNotesPanel: () => null }));
vi.mock("@/components/invoice-delivery-notes", () => ({ InvoiceDeliveryNotes: () => null }));
vi.mock("@/components/document-attachments", () => ({ InvoiceDeliveryNoteFiles: () => null, DocumentAttachments: () => null }));
vi.mock("@/components/chase/chase-pause", () => ({ ChasePauseControl: () => null, ChasePausedBadge: () => null, useChasePauses: () => ({ invoices: new Set(), pausedFor: () => false, reload: async () => undefined }) }));
vi.mock("@/components/chase/customer-says-paid", () => ({ CustomerSaysPaid: () => null }));
vi.mock("@/components/invoice-from-delivery-notes", () => ({ InvoiceFromDeliveryNotes: () => null }));
vi.mock("@/components/customer-select", () => ({ CustomerSelect: () => null }));
vi.mock("@/components/job-picker", () => ({ JobPicker: () => null }));
vi.mock("@/components/material-certs/material-certs-panel", () => ({ MaterialCertsPanel: () => null }));
vi.mock("@/components/goods-in/goods-in-panel", () => ({ GoodsInPanel: () => null }));
vi.mock("@/components/supplier-bills/po-bills-link", () => ({ PoBillsLink: () => null }));

import DeliveryNotesPage from "@/app/(dashboard)/delivery-notes/page";
import InvoicesPage from "@/app/(dashboard)/invoices/page";
import PurchaseOrdersPage from "@/app/(dashboard)/purchase-orders/page";
import { clearInvoiceListCache, readModule4Cache, SNAPSHOT_UNREAD_MESSAGE, writeModule4Cache } from "@/lib/invoices/invoice-cache";

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
Object.defineProperty(navigator, "locks", { configurable: true, value: { request: async (name: string, a: unknown, b?: unknown) => ((b ?? a) as (lock: unknown) => unknown)({ name }) } });
Object.assign(Element.prototype, { scrollIntoView() {}, hasPointerCapture: () => false });
Object.assign(URL, { createObjectURL: () => "blob:x", revokeObjectURL() {} });
HTMLAnchorElement.prototype.click = () => undefined;

const invoice = (fields: Row = {}): Row => ({
  id: "i1", invoice_ref: "INV-0001", customer: "Acme", status: "sent", total: 120, subtotal: 100, vat: 20, amount_paid: 0, vat_enabled: true, carriage_vat: true, carriage: 0,
  invoice_date: "2026-12-01", created_at: "2026-12-01T09:00:00Z", due_date: "2099-12-31", ...fields,
});
const note = (fields: Row = {}): Row => ({
  id: "d1", dn_number: "DLN-1", customer: "Acme", job_ref: "J-1", delivery_date: "2026-12-20", ship_date: "2026-12-20", ship_via: "Van", status: "awaiting", created_at: "2026-12-20T09:00:00Z", ...fields,
});
const order = (fields: Row = {}): Row => ({
  id: "p1", po_ref: "PO-1", supplier: "Steel", order_date: "2026-12-20", expected_delivery: "2099-12-30", total_value: 10, status: "issued", notes: "", items: [], ...fields,
});
const AT_ISSUE = { issuer_snapshot: { name: "Issued Ltd", vatNumber: "GB-ISSUED", addressLines: ["Old Yard"], defaultInvoiceMessage: [] }, customer_snapshot: { name: "Acme", address: "Address At Issue" } };

let root: Root | null = null;
const settle = async (rounds = 14) => { for (let i = 0; i < rounds; i += 1) await act(async () => { await new Promise((done) => setTimeout(done, 4)); }); };
async function visit(page: ComponentType, url: string) {
  window.history.replaceState(null, "", url);
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(createElement(page)));
  await settle();
}
async function leave() {
  if (root) await act(async () => root!.unmount());
  root = null;
  document.body.innerHTML = "";
}
/** The answers of list reads made from now on are held back until the returned function is called. */
function holdLists() {
  let release!: () => void;
  h.s.held = new Promise<void>((done) => { release = done; });
  return async () => { h.s.held = null; release(); await settle(); };
}
/** The buttons and boxes a person can reach: switched on, not in an inert area and not behind an open dialog (jsdom would click those all the same). */
const reachable = (name: string | RegExp) => [...document.querySelectorAll<HTMLElement>("button, input, a")].filter((el) => {
  const label = el.getAttribute("aria-label") ?? el.textContent!.trim();
  return (typeof name === "string" ? label === name : name.test(label)) && !el.closest("[inert], [aria-hidden=true]") && !(el as HTMLButtonElement).disabled;
});
async function press(name: string | RegExp) {
  const [target] = reachable(name);
  if (!target) throw new Error(`Nothing to press: ${name}`);
  await act(async () => target.click());
  await settle();
}
async function type(label: string, value: string) {
  const [field] = reachable(label) as HTMLInputElement[];
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const screen = () => document.body.textContent!;
const dialog = () => document.querySelector<HTMLElement>("[role=dialog]");
const updating = () => document.querySelector("[role=status][data-testid=list-updating]")?.textContent ?? null;
const alerts = () => [...document.querySelectorAll("[role=alert]")].map((el) => el.textContent).join(" | ");
const cached = (scope: string) => readModule4Cache("org-a", scope);

beforeEach(() => {
  clearInvoiceListCache();
  window.localStorage.clear();
  Object.assign(h.s, {
    tables: { invoices: [invoice()], delivery_notes: [note()], purchase_orders: [order()], invoice_line_items: [{ description: "Bracket", quantity: 1, unit_price: 100, vat_pct: 20, vat_exempt: false }] },
    snapshot: AT_ISSUE, snapshotFails: false, linesFail: false, listFails: false, held: null, rpc: async (): Promise<Answer> => ({ data: null, error: null }), redesign: false, mailProvider: true,
    said: { info: [], error: [], success: [] }, pdfs: [], sends: [],
  });
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(async () => {
  await leave();
  vi.restoreAllMocks();
});

describe("an issued invoice's recorded company and customer details", () => {
  it("are what is shown, printed and sent", async () => {
    await visit(InvoicesPage, "/invoices");
    await press("View");
    expect(dialog()!.textContent).toContain("Address At Issue");
    await press("Download PDF");
    await press("Send to Customer");
    await h.s.sends[0].request.pdf.build();
    expect(h.s.pdfs).toHaveLength(2);
    for (const pdf of h.s.pdfs) expect(pdf).toMatchObject({ company: { name: "Issued Ltd", vatNumber: "GB-ISSUED" }, billTo: ["Acme", "Address At Issue"] });
    expect(h.s.said.error).toEqual([]);
  });

  it.each([["the read fails", true], ["the read finds no invoice", false]])("when %s: an error with Retry, and nothing printed or sent with today's details", async (_, fails) => {
    if (fails) h.s.snapshotFails = true;
    else h.s.snapshot = null;
    await visit(InvoicesPage, "/invoices");
    await press("View");
    expect(alerts()).toContain(SNAPSHOT_UNREAD_MESSAGE);
    expect(dialog()!.textContent).not.toContain("Today's Address");

    await press("Download PDF");
    await press("Send to Customer");
    expect(h.s.said.error).toEqual([SNAPSHOT_UNREAD_MESSAGE, SNAPSHOT_UNREAD_MESSAGE]);
    expect(h.s.pdfs).toEqual([]);
    expect(h.s.sends).toEqual([]);

    Object.assign(h.s, { snapshotFails: false, snapshot: AT_ISSUE });
    await press("Retry");
    expect(alerts()).toBe("");
    expect(dialog()!.textContent).toContain("Address At Issue");
    expect(dialog()!.textContent).toContain("Bracket");
    await press("Download PDF");
    expect(h.s.pdfs).toMatchObject([{ company: { name: "Issued Ltd" } }]);
  });

  it("don't get in the way of Retry when only the line items couldn't be read", async () => {
    h.s.linesFail = true;
    await visit(InvoicesPage, "/invoices");
    await press("View");
    expect(alerts()).toContain("Couldn't load the line items.");
    h.s.linesFail = false;
    await press("Retry");
    expect(alerts()).toBe("");
    expect(dialog()!.textContent).toContain("Bracket");
  });

  it("stop Email now too", async () => {
    Object.assign(h.s, { snapshotFails: true, mailProvider: false });
    await visit(InvoicesPage, "/invoices");
    await press("View");
    await press("Email now");
    expect(h.s.said.error).toEqual([SNAPSHOT_UNREAD_MESSAGE]);
    expect(h.s.sends).toEqual([]);
  });

  it("are today's only for an invoice that really has none", async () => {
    h.s.snapshot = { issuer_snapshot: null, customer_snapshot: null };
    await visit(InvoicesPage, "/invoices");
    await press("View");
    expect(alerts()).toBe("");
    expect(dialog()!.textContent).toContain("Today's Address");
    await press("Download PDF");
    expect(h.s.pdfs).toMatchObject([{ company: { name: "Today Ltd" }, billTo: ["Acme", "Today's Address"] }]);
  });
});

describe.each([["the present layout", true], ["the earlier layout", false]])("a return visit, %s", (_, redesign) => {
  beforeEach(() => { h.s.redesign = redesign; });

  it("Invoices: last visit's rows can be seen but not used until they are read again", async () => {
    await visit(InvoicesPage, "/invoices");
    await leave();
    h.s.tables.invoices = [invoice({ status: "partial", amount_paid: 50 })];
    const land = holdLists();
    await visit(InvoicesPage, "/invoices");

    expect(updating()).toBe("Updating the list…");
    expect(screen()).toContain("INV-0001");
    for (const name of ["View", "Record payment", /^Select all/, "Select INV-0001", "Pay Selected in Full", /Payments CSV|Export/, "Chase All Overdue"]) expect(reachable(name), String(name)).toEqual([]);
    expect(reachable("New invoice")).toHaveLength(1);

    await land();
    expect(updating()).toBeNull();
    await press("View");
    expect(dialog()!.textContent).toContain("£50.00 received");
    await press("Download PDF");
    expect(h.s.pdfs).toMatchObject([{ payments: 50 }]);
  });

  it("Delivery notes: a note can't be edited or despatched from last visit's row", async () => {
    await visit(DeliveryNotesPage, "/delivery-notes");
    await leave();
    h.s.tables.delivery_notes = [note({ job_ref: "J-2" })];
    const land = holdLists();
    await visit(DeliveryNotesPage, "/delivery-notes");

    expect(updating()).toBe("Updating the list…");
    expect(screen()).toContain("DLN-1");
    for (const name of ["Edit", "Mark Despatched", "Mark Signed", "Print", "Email Customer", /^Select all/, "Select DLN-1"]) expect(reachable(name), String(name)).toEqual([]);
    expect(reachable("New delivery note")).toHaveLength(1);

    await land();
    expect(updating()).toBeNull();
    await press("Edit");
    await type("Ship via", "DHL");
    await press("Save Changes");
    // Only what was typed changed: the job someone else set meanwhile is kept.
    expect(h.s.tables.delivery_notes).toMatchObject([{ job_ref: "J-2", ship_via: "DHL" }]);
  });

  it("Purchase orders: an order can't be edited or received from last visit's row", async () => {
    await visit(PurchaseOrdersPage, "/purchase-orders");
    await leave();
    const land = holdLists();
    await visit(PurchaseOrdersPage, "/purchase-orders");
    expect(updating()).toBe("Updating the list…");
    expect(screen()).toContain("PO-1");
    for (const name of ["View", "Edit", "Mark Received", "Mark Selected Received", "Record Sent", "Print PO", /^Select all/]) expect(reachable(name), String(name)).toEqual([]);
    expect(reachable("New purchase order")).toHaveLength(1);
    await land();
    expect(updating()).toBeNull();
    expect(reachable("Mark Received")).toHaveLength(1);
  });

  it.each<[string, ComponentType, string, string, string]>([
    ["Invoices", InvoicesPage, "/invoices", "INV-0001", "Couldn't load invoices."],
    ["Delivery notes", DeliveryNotesPage, "/delivery-notes", "DLN-1", "Couldn't load delivery notes."],
    ["Purchase orders", PurchaseOrdersPage, "/purchase-orders", "PO-1", "Couldn't load purchase orders."],
  ])("%s: when that read fails, last visit's rows go and the normal error with Retry shows", async (name, page, url, ref, message) => {
    await visit(page, url);
    await leave();
    h.s.listFails = true;
    await visit(page, url);
    expect(updating()).toBeNull();
    expect(screen()).not.toContain(ref);
    expect(screen()).toContain(message);
    h.s.listFails = false;
    await press("Retry");
    expect(screen()).toContain(ref);
    expect(screen()).not.toContain(message);
  });
});

describe("a link to one record", () => {
  it("opens an invoice made since the last visit", async () => {
    await visit(InvoicesPage, "/invoices");
    await leave();
    h.s.tables.invoices.unshift(invoice({ id: "i2", invoice_ref: null, status: "draft", customer: "Beta" }));
    const land = holdLists();
    await visit(InvoicesPage, "/invoices?invoice=i2");
    expect(h.s.said.info).toEqual([]);
    await land();
    expect(dialog()!.textContent).toContain("Beta");
    expect(h.s.said.info).toEqual([]);
  });

  it("opens a purchase order made since the last visit", async () => {
    await visit(PurchaseOrdersPage, "/purchase-orders");
    await leave();
    h.s.tables.purchase_orders.unshift(order({ id: "p2", po_ref: "PO-2" }));
    const land = holdLists();
    await visit(PurchaseOrdersPage, "/purchase-orders?po=p2");
    expect(h.s.said.info).toEqual([]);
    await land();
    expect(dialog()!.textContent).toContain("PO-2");
    expect(h.s.said.info).toEqual([]);
  });

  it("does not open one from last visit's rows that is gone now, and says so once the list is read", async () => {
    await visit(PurchaseOrdersPage, "/purchase-orders");
    await leave();
    h.s.tables.purchase_orders = [order({ id: "p2", po_ref: "PO-2" })];
    await visit(PurchaseOrdersPage, "/purchase-orders?po=p1");
    expect(dialog()).toBeNull();
    expect(h.s.said.info).toEqual(["That purchase order isn't in your list any more."]);
  });

  it("waits for Retry when the list couldn't be read", async () => {
    h.s.listFails = true;
    await visit(PurchaseOrdersPage, "/purchase-orders?po=p1");
    expect(h.s.said.info).toEqual([]);
    h.s.listFails = false;
    await press("Retry");
    expect(dialog()!.textContent).toContain("PO-1");
  });
});

describe("a change on one page drops the kept lists of all three", () => {
  const keepOthers = (...scopes: string[]) => { for (const scope of scopes) writeModule4Cache("org-a", scope, []); };
  const allGone = () => { for (const scope of ["invoices", "delivery_notes", "purchase_orders"]) expect(cached(scope), scope).toBeNull(); };

  it("a payment, which also stays on screen", async () => {
    await visit(InvoicesPage, "/invoices");
    keepOthers("delivery_notes", "purchase_orders");
    h.s.rpc = async (name) => ({ data: name === "record_invoice_payment" ? { status: "paid", amount_paid: 120, balance_due: 0 } : null, error: null });
    await press(/^Select all \d/);
    await press("Pay Selected in Full");
    await press(/^Confirm/);
    await press(/^Yes, mark/);
    expect(h.s.said.success).toEqual(["1 invoice paid in full - £120.00"]);
    expect(document.querySelector(".text-5xl")!.textContent).toBe("£0.00");
    allGone();
  });

  it("a payment whose answer was lost", async () => {
    await visit(InvoicesPage, "/invoices");
    keepOthers("delivery_notes", "purchase_orders");
    h.s.rpc = async (name) => (name === "record_invoice_payment" ? { data: null, error: { code: "", message: "TypeError: Failed to fetch" } } : { data: null, error: null });
    await press(/^Select all \d/);
    await press("Pay Selected in Full");
    await press(/^Confirm/);
    await press(/^Yes, mark/);
    expect(h.s.said.success).toEqual([]);
    expect(h.s.said.error.join()).toContain("could not be confirmed");
    allGone();
  });

  it("a despatch", async () => {
    await visit(DeliveryNotesPage, "/delivery-notes");
    keepOthers("invoices", "purchase_orders");
    await press("Mark Despatched");
    expect(h.s.tables.delivery_notes).toMatchObject([{ status: "despatched" }]);
    expect(reachable("Mark Despatched")).toEqual([]);
    allGone();
  });

  it("a purchase order recorded as sent", async () => {
    await visit(PurchaseOrdersPage, "/purchase-orders");
    keepOthers("invoices", "delivery_notes");
    await press("Record Sent");
    await press("I\u2019ve sent it");
    expect(h.s.tables.purchase_orders[0].sent_at).toBeTruthy();
    allGone();
  });
});
