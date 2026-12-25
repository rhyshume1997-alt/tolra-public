// @vitest-environment jsdom
/**
 * BOUNDARY (module 4): the real Invoices, Delivery notes and Purchase orders pages on a return visit, and an issued invoice whose recorded
 * details can't be read; and "Email selected" on the last two. Inputs: a pretend database whose list answers can be held back. Outputs: what a
 * person can read, press, print and send.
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
    archiveFails: false,
    /** While set, a list read has seen its rows but its answer is still on its way. */
    held: null as Promise<void> | null,
    rpc: (async () => ({ data: null, error: null })) as (name: string, args?: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>,
    redesign: false,
    mailProvider: true,
    plainPdfs: false,
    said: { info: [] as string[], error: [] as string[], success: [] as string[] },
    /** The buttons messages came with. */
    offered: [] as string[],
    /** What the database answers a delete with, when it refuses it. */
    deleteFails: null as { code: string; message: string } | null,
    /** Every activity log entry asked for. */
    logged: [] as unknown[],
    filesRemoved: [] as string[],
    filesStick: false,
    pdfs: [] as Array<Record<string, unknown>>,
    sends: [] as Array<{ request: { pdf: { build: () => Promise<Blob> } } }>,
  };
  const failed = { data: null, error: { code: "57014", message: "canceling statement due to statement timeout" } };
  const lists = ["invoices", "delivery_notes", "purchase_orders"];
  function from(table: string) {
    let columns = "";
    let update: Record<string, unknown> | null = null;
    let ids: string[] | null = null;
    /** Statuses a change is limited to (`.in("status", [...])`): a row with another one is left alone and not answered. */
    let statuses: string[] | null = null;
    let first = 0;
    let deleting = false;
    let only: string | null = null;
    let one = false;
    async function run(): Promise<{ data: unknown; error: unknown }> {
      const rows = s.tables[table] ?? [];
      if (deleting) {
        if (s.deleteFails) return { data: null, error: s.deleteFails };
        const gone = rows.filter((row) => (ids ? ids.includes(String(row.id)) : String(row.id) === only) && (!statuses || statuses.includes(String(row.status))));
        s.tables[table] = rows.filter((row) => !gone.includes(row));
        return { data: gone.map((row) => ({ id: row.id })), error: null };
      }
      if (update) {
        const hit = (row: Record<string, unknown>) => ids!.includes(String(row.id)) && (!statuses || statuses.includes(String(row.status)));
        const changed = ids!.filter((id) => !statuses || rows.some((row) => String(row.id) === id && hit(row)));
        s.tables[table] = rows.map((row) => (hit(row) ? { ...row, ...update } : row));
        return { data: changed.map((id) => ({ id })), error: null };
      }
      if (columns === "issuer_snapshot, customer_snapshot") return s.snapshotFails ? failed : { data: s.snapshot, error: null };
      if (table === "invoice_line_items" && s.linesFail) return failed;
      if (one) return { data: null, error: null };
      if (table === "record_archive_state" && s.archiveFails) return failed;
      // Reading one note, or the emails with some statuses, as the delete question does.
      if (table === "delivery_notes" && only && statuses) return { data: structuredClone(rows.filter((row) => row.id === only && statuses!.includes(String(row.status)))), error: null };
      if (table === "email_history" && statuses) return { data: structuredClone(rows.filter((row) => statuses!.includes(String(row.status)))), error: null };
      const seen = structuredClone(first === 0 ? rows : []);
      if (lists.includes(table) && !ids) {
        const fails = s.listFails;
        if (s.held) await s.held;
        if (fails) return failed;
      }
      return { data: seen, error: null };
    }
    const query: Record<string, unknown> = { then: (ok: (a: unknown) => unknown, bad: (e: unknown) => unknown) => run().then(ok, bad) };
    for (const step of ["order", "not", "is", "limit", "neq", "ilike", "or"]) query[step] = () => query;
    query.eq = (column: string, value: string) => { if (column === "id") only = value; return query; };
    query.delete = () => { deleting = true; return query; };
    query.select = (value: string) => { columns ||= value; return query; };
    query.update = (value: Record<string, unknown>) => { update = value; return query; };
    query.in = (column: string, value: string[]) => { if (column === "status") statuses = value; else ids = value; return query; };
    query.range = (start: number) => { first = start; return query; };
    query.single = query.maybeSingle = () => { one = true; return query; };
    return query;
  }
  const supabase = {
    from,
    storage: { from: () => ({ remove: async (paths: string[]) => { s.filesRemoved.push(...paths); return { data: s.filesStick ? [] : paths, error: null }; } }) },
    rpc: (name: string, args?: Record<string, unknown>) => {
      const query: Record<string, unknown> = { then: (ok: (a: unknown) => unknown, bad: (e: unknown) => unknown) => (name === "customer_credit" ? Promise.resolve({ data: [], error: null }) : s.rpc(name, args)).then(ok, bad) };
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
  const say = (kind: "info" | "error" | "success") => (text: string, options?: { action?: { label: string } }) => { h.s.said[kind].push(text); if (options?.action) h.s.offered.push(options.action.label); };
  return { toast: Object.assign(say("info"), { info: say("info"), warning: say("info"), error: say("error"), success: say("success"), dismiss() {} }) };
});
vi.mock("@/lib/company", async (original) => ({ ...(await original<object>()), useCompanyProfile: () => ({ profile: h.company, loading: false }), requireCompanyProfile: async () => h.company }));
vi.mock("@/lib/customers", async (original) => ({ ...(await original<object>()), resolveCustomer: async () => null, resolveCustomerAddress: async (name: string) => [name, "Today's Address"] }));
vi.mock("@react-pdf/renderer", () => ({ Document: "div", Page: "div", View: "div", Text: "span", Image: "img", Font: { register() {}, registerHyphenationCallback() {} }, StyleSheet: { create: (styles: unknown) => styles }, pdf: (element: { props: { data: Record<string, unknown> } }) => { h.s.pdfs.push(element.props.data); return { toBlob: async () => new Blob() }; } }));
vi.mock("@/components/pdf/InvoicePDF", () => ({ InvoicePDF: () => null }));
// Two PDFs made at once: vitest gives the second import of a pretend module the real one, so nothing here depends on which one it gets.
vi.mock("@/lib/download-pdf", async (original) => {
  const real = await original<typeof import("@/lib/download-pdf")>();
  return { ...real, pdfBlob: async (element: Parameters<typeof real.pdfBlob>[0]) => (h.s.plainPdfs ? new Blob(["%PDF-"]) : real.pdfBlob(element)) };
});
vi.mock("@/lib/email/provider-connected", async (original) => ({ ...(await original<object>()), useEmailProviderConnected: () => h.s.mailProvider, emailProviderConnected: async () => h.s.mailProvider }));
vi.mock("@/lib/email/document-send", async (original) => ({ ...(await original<object>()), openDocumentSend: async (input: (typeof h.s.sends)[number]) => { h.s.sends.push(input); } }));
vi.mock("@/lib/audit", () => ({ auditEvent: async (entry: unknown) => { h.s.logged.push(entry); return true; } }));
vi.mock("@/lib/use-company-ui-switch", () => ({ useCompanyUiSwitch: () => h.s.redesign }));
vi.mock("@/lib/db-features", async (original) => ({ ...(await original<object>()), databaseHas124: async () => false }));
vi.mock("@/components/activity-panel", () => ({ ActivityPanel: () => null }));
vi.mock("@/components/credit-notes-panel", () => ({ CreditNotesPanel: () => null }));
vi.mock("@/components/invoice-delivery-notes", () => ({ InvoiceDeliveryNotes: () => null }));
vi.mock("@/components/document-attachments", () => ({ InvoiceDeliveryNoteFiles: () => null, DocumentAttachments: () => null }));
vi.mock("@/components/chase/chase-pause", () => ({ ChasePauseControl: () => null, ChasePausedBadge: () => null, useChasePauses: () => ({ invoices: new Set(), pausedFor: () => false, reload: async () => undefined }) }));
vi.mock("@/components/chase/customer-says-paid", () => ({ CustomerSaysPaid: () => null }));
vi.mock("@/components/invoice-from-delivery-notes", () => ({ InvoiceFromDeliveryNotes: () => null }));
vi.mock("@/components/customer-select", async () => {
  const react = await import("react");
  return { CustomerSelect: ({ name, value, onValueChange }: { name: string; value?: string; onValueChange?: (value: string) => void }) => react.createElement("input", { "aria-label": name, value: value ?? "", onChange: (event: { target: { value: string } }) => onValueChange?.(event.target.value) }) };
});
vi.mock("@/components/job-picker", () => ({ JobPicker: () => null }));
vi.mock("@/components/material-certs/material-certs-panel", () => ({ MaterialCertsPanel: () => null }));
vi.mock("@/components/goods-in/goods-in-panel", () => ({ GoodsInPanel: () => null }));
vi.mock("@/components/supplier-bills/po-bills-link", () => ({ PoBillsLink: () => null }));

import DeliveryNotesPage from "@/app/(dashboard)/delivery-notes/page";
import InvoicesPage from "@/app/(dashboard)/invoices/page";
import PurchaseOrdersPage from "@/app/(dashboard)/purchase-orders/page";
import { clearInvoiceListCache, readModule4Cache, SNAPSHOT_UNREAD_MESSAGE, writeModule4Cache } from "@/lib/invoices/invoice-cache";
import { invoiceListOf } from "@/lib/invoices/list-early-read";
import { forgetKeptLists } from "@/lib/kept-lists";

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
  forgetKeptLists(); // the filters and lists a visit leaves behind for the next one
  window.localStorage.clear();
  Object.assign(h.s, {
    tables: { invoices: [invoice()], delivery_notes: [note()], purchase_orders: [order()], invoice_line_items: [{ description: "Bracket", quantity: 1, unit_price: 100, vat_pct: 20, vat_exempt: false }] },
    snapshot: AT_ISSUE, snapshotFails: false, linesFail: false, listFails: false, archiveFails: false, held: null, rpc: async (): Promise<Answer> => ({ data: null, error: null }), redesign: false, mailProvider: true, plainPdfs: false,
    said: { info: [], error: [], success: [] }, offered: [], deleteFails: null, logged: [], filesRemoved: [], filesStick: false, pdfs: [], sends: [],
  });
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(async () => {
  await leave();
  vi.restoreAllMocks();
});

describe("Email Customer on a delivery note linked to another customer than it is made out to", () => {
  const wrong = (fields: Row = {}) => { h.s.tables.delivery_notes = [note({ customer: "Beta", customer_id: "a", ...fields })]; h.s.tables.customers = [{ id: "a", name: "Acme", email: "buyer@acme.example" }]; };

  it.each([["with a mail provider", true], ["with none, so no editor with Open in email app", false]])("%s: names both, says what to do and opens nothing", async (_, mailProvider) => {
    h.s.mailProvider = mailProvider;
    wrong();
    await visit(DeliveryNotesPage, "/delivery-notes");
    await press("Email Customer");
    expect(h.s.said.error).toEqual([expect.stringMatching(/^DLN-1: It is made out to Beta but linked to Acme\. Correct the customer first: press Edit/)]);
    expect(document.querySelector("[role=dialog]")).toBeNull();
    expect(h.s.sends).toEqual([]);
  });

  it("the editor's Send now checks again: the linked customer was renamed while it was open", async () => {
    h.s.mailProvider = false;
    wrong({ customer: "Acme" });
    await visit(DeliveryNotesPage, "/delivery-notes");
    await press("Email Customer");
    expect(h.s.said.error).toEqual([]);
    h.s.tables.customers = [{ id: "a", name: "Other", email: "buyer@acme.example" }];
    await press("Send now");
    expect(h.s.said.error).toEqual([expect.stringMatching(/^DLN-1: It is made out to Acme but linked to Other\./)]);
    expect(h.s.sends).toEqual([]);
  });

  it("one with its own address opens the box to that address", async () => {
    wrong({ customer_email: "site@beta.example" });
    await visit(DeliveryNotesPage, "/delivery-notes");
    await press("Email Customer");
    expect(h.s.said.error).toEqual([]);
    expect([...dialog()!.querySelectorAll("input")].map((field) => field.value)).toContain("site@beta.example");
  });

  it("saving it from Edit takes the wrong link off", async () => {
    wrong();
    await visit(DeliveryNotesPage, "/delivery-notes");
    await press("Edit");
    await press("Save Changes");
    expect(h.s.tables.delivery_notes).toMatchObject([{ customer: "Beta", customer_id: null }]);
  });

  it.each([["with a mail provider", true], ["with none", false]])("%s: an address that is the linked customer's own doesn't count as the note's", async (_, mailProvider) => {
    h.s.mailProvider = mailProvider;
    wrong({ customer_email: "Buyer@acme.example" });
    await visit(DeliveryNotesPage, "/delivery-notes");
    await press("Email Customer");
    expect(h.s.said.error).toEqual([expect.stringMatching(/^DLN-1: It is made out to Beta but linked to Acme\./)]);
  });

  it("changing the customer in Edit takes the old customer's address off, saved and on screen", async () => {
    wrong({ customer: "Acme", customer_email: "buyer@acme.example" });
    h.s.tables.customers.push({ id: "b", name: "Beta", email: "orders@beta.example" });
    await visit(DeliveryNotesPage, "/delivery-notes");
    await press("Edit");
    await type("edit_customer", "Beta");
    await press("Save Changes");
    expect(h.s.tables.delivery_notes).toMatchObject([{ customer: "Beta", customer_id: "b", customer_email: null }]);
    h.s.tables.customers.shift(); // this pretend database gives every customer whatever id is asked for, so leave only the linked one
    await press("Email Customer");
    expect(h.s.said.error).toEqual([]);
    expect(dialog()).not.toBeNull();
    expect([...dialog()!.querySelectorAll("input")].map((field) => field.value)).not.toContain("buyer@acme.example");
  });

  it("another customer has exactly the note's name: refused, and Edit then Save with the name untouched moves the link there", async () => {
    wrong({ customer: "Acme Limited", customer_email: "buyer@acme.example" });
    h.s.tables.customers = [{ id: "a", name: "Acme Ltd", email: "buyer@acme.example" }, { id: "a2", name: "Acme Limited", email: "orders@acme2.example" }];
    await visit(DeliveryNotesPage, "/delivery-notes");
    await press("Email Customer");
    expect(h.s.said.error).toEqual([expect.stringMatching(/^DLN-1: It is made out to Acme Limited but linked to Acme Ltd\./)]);
    await press("Edit");
    await press("Save Changes");
    expect(h.s.tables.delivery_notes).toMatchObject([{ customer: "Acme Limited", customer_id: "a2", customer_email: null }]);
  });

  it("an imported note keeps its link and address when only something else is edited", async () => {
    wrong({ customer: "Acme  Limited", customer_email: "site@acme.example" });
    h.s.tables.customers[0].name = "Acm\u00e9 Ltd.";
    await visit(DeliveryNotesPage, "/delivery-notes");
    await press("Edit");
    await type("Ship via", "Courier");
    await press("Save Changes");
    expect(h.s.tables.delivery_notes).toMatchObject([{ customer: "Acme  Limited", customer_id: "a", customer_email: "site@acme.example", ship_via: "Courier" }]);
  });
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
    expect(h.s.tables.delivery_notes).toMatchObject([{ status: "awaiting" }]);
    await press("Mark despatched");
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

describe("Mark Despatched on a delivery note asks first", () => {
  it("says it can't be undone and that no e-mail goes; Not yet and Escape leave the note waiting", async () => {
    await visit(DeliveryNotesPage, "/delivery-notes");
    await press("Mark Despatched");
    expect(dialog()!.textContent).toContain("Mark DLN-1 as despatched?");
    expect(dialog()!.textContent).toContain("can't be edited, deleted or put back");
    expect(dialog()!.textContent).toContain("Nothing is emailed to the customer.");
    await press("Not yet");
    expect(dialog()).toBeNull();
    await press("Mark Despatched");
    await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    await settle();
    expect(dialog()).toBeNull();
    expect(h.s.tables.delivery_notes).toMatchObject([{ status: "awaiting" }]);
    expect(h.s.said.success).toEqual([]);
  });

  it("offers the draft invoice once it has gone out, as before", async () => {
    h.s.tables.invoice_queue_events = [{ outcome: "drafted", invoice_id: "i1" }];
    await visit(DeliveryNotesPage, "/delivery-notes");
    await press("Mark Despatched");
    await press("Mark despatched");
    expect(dialog()).toBeNull();
    expect(h.s.said.success).toEqual(["DLN-1 marked as despatched"]);
    expect(h.s.offered).toEqual(["Open draft invoice"]);
  });

  it("changes nothing when someone else has signed it meanwhile, says so and reads the list again", async () => {
    await visit(DeliveryNotesPage, "/delivery-notes");
    await press("Mark Despatched");
    h.s.tables.delivery_notes = [note({ status: "signed", signed_by_name: "B. Driver", signed_at: new Date().toISOString() })];
    await press("Mark despatched");
    expect(h.s.tables.delivery_notes).toMatchObject([{ status: "signed", signed_by_name: "B. Driver" }]);
    expect(h.s.said.success).toEqual([]);
    expect(h.s.said.error).toEqual(["DLN-1 wasn't changed. Someone may have already marked it. Refresh and check."]);
    expect(dialog()).toBeNull();
    expect(reachable("Mark Despatched")).toEqual([]);
  });

  it("Mark Signed says a waiting note is also marked as gone out, and says nothing of it for one that has gone", async () => {
    await visit(DeliveryNotesPage, "/delivery-notes");
    await press("Mark Signed");
    expect(dialog()!.textContent).toContain("This also marks it as gone out.");
    await leave();
    clearInvoiceListCache();
    h.s.tables.delivery_notes = [note({ status: "despatched" })];
    await visit(DeliveryNotesPage, "/delivery-notes");
    await press("Mark Signed");
    expect(dialog()!.textContent).toContain("Mark DLN-1 as signed");
    expect(dialog()!.textContent).not.toContain("gone out");
  });
});

describe("Delete delivery note", () => {
  const as = async (role: string, work: () => Promise<void>) => {
    const user = h.user as { activeRole: string };
    user.activeRole = role;
    try { await work(); } finally { user.activeRole = "admin"; }
  };
  const ask = async () => { await press("View"); await press("Delete delivery note"); };
  const confirm = () => press("Delete delivery note");
  const refs = () => h.s.tables.delivery_notes.map((row) => row.dn_number);

  it("says what will happen; Keep it changes nothing", async () => {
    h.s.tables.delivery_notes = [note({ sales_order_id: "s1" })];
    await visit(DeliveryNotesPage, "/delivery-notes");
    await ask();
    const question = [...document.querySelectorAll<HTMLElement>("[role=dialog]")].at(-1)!.textContent!;
    for (const words of ["Delete DLN-1?", "It has not gone out.", "puts its quantities back on the order", "files attached to it are deleted too", "so is any draft email about it", "number is not used again", "This can't be undone.", "An admin can see who deleted it in Activity."]) expect(question).toContain(words);
    expect(question).not.toContain("It was emailed");
    await press("Keep it");
    expect(refs()).toEqual(["DLN-1"]);
    expect(dialog()!.textContent).toContain("Delivery note detail");
    expect(h.s.said).toEqual({ info: [], error: [], success: [] });
  });

  it("takes the note off the list with its files, and drops the kept lists of all three", async () => {
    h.s.tables.delivery_notes = [note({ sales_order_id: "s1", status: "pending" }), note({ id: "d2", dn_number: "DLN-2", delivery_date: "2026-12-01" })];
    h.s.tables.document_attachments = [{ storage_path: "org-a/delivery-notes/d1/1-photo.png" }];
    await visit(DeliveryNotesPage, "/delivery-notes");
    for (const scope of ["invoices", "purchase_orders"]) writeModule4Cache("org-a", scope, []);
    await press("Select DLN-1");
    await ask();
    await confirm();
    expect(refs()).toEqual(["DLN-2"]);
    expect(h.s.filesRemoved).toEqual(["org-a/delivery-notes/d1/1-photo.png"]);
    expect(h.s.said).toEqual({ info: [], error: [], success: ["DLN-1 deleted. Its quantities are back on the order."] });
    expect(dialog()).toBeNull();
    expect(reachable("Select DLN-1")).toEqual([]);
    expect(screen()).toContain("0 selected of 1 filtered record");
    for (const scope of ["invoices", "delivery_notes", "purchase_orders"]) expect(cached(scope), scope).toBeNull();
    expect(h.s.sends).toEqual([]);
  });

  it("claims no order for a note made by hand, and warns when a file stays behind", async () => {
    h.s.tables.document_attachments = [{ storage_path: "org-a/delivery-notes/d1/1-photo.png" }];
    h.s.filesStick = true;
    await visit(DeliveryNotesPage, "/delivery-notes");
    await ask();
    expect(screen()).not.toContain("back on the order");
    await confirm();
    expect(h.s.said).toEqual({ info: ["DLN-1 deleted. Some of its attached files couldn't be removed from storage."], error: [], success: [] });
  });

  it("says so when the customer already has it by email", async () => {
    h.s.tables.delivery_notes = [note({ emailed_at: "2026-12-21T09:00:00Z" })];
    await visit(DeliveryNotesPage, "/delivery-notes");
    await ask();
    expect(screen()).toMatch(/It was emailed on .*2026\. The customer may still have that copy, so let them know\. Nothing is sent for you\./);
  });

  it("is offered to the office, not to the workshop, nor on a note that has gone out", async () => {
    for (const [role, status, offered] of [["office", "awaiting", 1], ["workshop", "awaiting", 0], ["admin", "despatched", 0], ["admin", "delivered", 0], ["office", "signed", 0]] as const) {
      await as(role, async () => {
        clearInvoiceListCache();
        h.s.tables.delivery_notes = [note({ status })];
        await visit(DeliveryNotesPage, "/delivery-notes?note=d1");
        expect(dialog()!.textContent, `${role} ${status}`).toContain("Delivery note detail");
        expect(reachable("Delete delivery note"), `${role} ${status}`).toHaveLength(offered);
        await leave();
      });
    }
  });

  it("deletes nothing when someone else has sent it out meanwhile, says why and reads the list again", async () => {
    await visit(DeliveryNotesPage, "/delivery-notes");
    await ask();
    h.s.tables.delivery_notes = [note({ status: "despatched" })];
    await confirm();
    expect(refs()).toEqual(["DLN-1"]);
    expect(h.s.said).toEqual({ info: [], error: ["DLN-1 wasn't deleted. It may have gone out already, or your access may have changed. Refresh and check."], success: [] });
    expect(dialog()).toBeNull();
    expect(reachable("Mark Despatched")).toEqual([]);
    expect(h.s.filesRemoved).toEqual([]);
  });

  it("shows the database's own reason when it is on an invoice", async () => {
    h.s.deleteFails = { code: "42501", message: "Delivery note DLN-1 has been invoiced, so it can't be deleted." };
    await visit(DeliveryNotesPage, "/delivery-notes");
    await ask();
    await confirm();
    expect(h.s.said).toEqual({ info: [], error: ["Delivery note DLN-1 has been invoiced, so it can't be deleted."], success: [] });
    expect(refs()).toEqual(["DLN-1"]);
  });

  const EMAILED = /It was emailed on .*2026\. The customer may still have that copy, so let them know\./;
  const mail = (fields: Row) => ({ id: "e1", related_to_type: "delivery_note", related_to_id: "d1", subject: "Delivery note", body: "Hello", sent_at: null, drafted_at: "2026-12-21T09:00:00Z", ...fields });

  it("says so when it was emailed from the open detail just before", async () => {
    h.s.plainPdfs = true;
    h.s.tables.delivery_notes = [note({ customer_email: "goods@acme.example" })];
    h.s.tables.delivery_note_items = [{ description: "Bracket", quantity: 2, position: 0 }];
    const before = globalThis.fetch;
    vi.stubGlobal("fetch", async () => Response.json({ status: "sent" }));
    try {
      await visit(DeliveryNotesPage, "/delivery-notes");
      await press("View");
      await press("Email Customer");
      await press("Send");
      // Making the PDF loads its code first, which can take a while.
      await vi.waitFor(async () => { await settle(2); expect(h.s.tables.delivery_notes[0].emailed_at).toBeTruthy(); }, { timeout: 20_000 });
      await press("Close");
      expect(dialog()!.textContent).toContain("Delivery note detail");
      await press("Delete delivery note");
      expect(screen()).toMatch(/It was emailed on .*\. The customer may still have that copy, so let them know\./);
    } finally {
      vi.stubGlobal("fetch", before);
    }
  }, 30_000);

  it("says so when only the email history knows, and when a colleague emailed it after the list was read", async () => {
    h.s.tables.email_history = [mail({ status: "sent_manually", sent_at: "2026-12-21T09:00:00Z" })];
    await visit(DeliveryNotesPage, "/delivery-notes");
    await ask();
    expect(screen()).toMatch(EMAILED);
    await press("Keep it");
    h.s.tables.email_history = [];
    await press("Delete delivery note");
    expect(screen()).not.toContain("It was emailed on");
    await press("Keep it");
    h.s.tables.delivery_notes = [note({ emailed_at: "2026-12-22T09:00:00Z" })];
    await press("Delete delivery note");
    expect(screen()).toMatch(EMAILED);
  });

  it("asks nothing and keeps the note while an email about it may have been sent", async () => {
    h.s.tables.email_history = [mail({ status: "unknown" })];
    await visit(DeliveryNotesPage, "/delivery-notes");
    await ask();
    expect(h.s.said).toEqual({ info: [], error: ["An email about DLN-1 may have been sent. Check it in Needs Approval first, then delete the note."], success: [] });
    expect(screen()).not.toContain("Delete DLN-1?");
    expect(refs()).toEqual(["DLN-1"]);
  });

  it("takes a draft email about it, even a skipped one, with the note", async () => {
    h.s.tables.email_history = [mail({ status: "drafted", skipped_until: "2099-12-30T09:00:00Z" })];
    await visit(DeliveryNotesPage, "/delivery-notes");
    await ask();
    expect(h.s.tables.email_history).toHaveLength(1);
    await confirm();
    expect(refs()).toEqual([]);
    expect(h.s.tables.email_history).toEqual([]);
    expect(h.s.said).toEqual({ info: [], error: [], success: ["DLN-1 deleted."] });
    // Logged as Needs Approval's "Throw away" logs one: the database keeps no history of e-mails itself.
    expect(h.s.logged).toContainEqual(expect.objectContaining({ action: "DELETE", entityTable: "email_history", metadata: expect.objectContaining({ thrown_away: true, related_to_type: "delivery_note" }) }));
  });
});

describe("many rows at once", () => {
  const box = (name: string) => reachable(name)[0] as HTMLInputElement;
  const shiftClick = async (name: string) => {
    await act(async () => { box(name).dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, shiftKey: true, detail: 1 })); });
  };
  const tickedRows = () => [...document.querySelectorAll<HTMLInputElement>("tbody input[type=checkbox]")].filter((el) => el.checked).map((el) => el.getAttribute("aria-label"));
  /** Records what the database is asked to archive; the ids in `refuse` fail. */
  const archiveCalls = (refuse: string[] = []) => {
    const calls: Row[] = [];
    h.s.rpc = async (name, args) => {
      if (name !== "set_archive_state") return { data: null, error: null };
      calls.push(args!);
      return { data: null, error: refuse.includes(String(args!.p_id)) ? { code: "42501", message: "not allowed" } : null };
    };
    return calls;
  };
  const five = [1, 2, 3, 4, 5];
  const lists: Array<[string, ComponentType, string, string, string, (n: number) => string, () => void]> = [
    ["Invoices", InvoicesPage, "/invoices", "invoices", "invoice", (n) => `INV-000${n}`, () => { h.s.tables.invoices = five.map((n) => invoice({ id: `i${n}`, invoice_ref: `INV-000${n}`, invoice_date: `2026-12-0${6 - n}` })); }],
    ["Delivery notes", DeliveryNotesPage, "/delivery-notes", "delivery_notes", "delivery note", (n) => `DLN-${n}`, () => { h.s.tables.delivery_notes = five.map((n) => note({ id: `d${n}`, dn_number: `DLN-${n}`, delivery_date: `2026-12-0${6 - n}` })); }],
    ["Purchase orders", PurchaseOrdersPage, "/purchase-orders", "purchase_orders", "purchase order", (n) => `PO-${n}`, () => { h.s.tables.purchase_orders = five.map((n) => order({ id: `p${n}`, po_ref: `PO-${n}`, order_date: `2026-12-0${6 - n}` })); }],
  ];

  it.each(lists)("%s: Shift-click ticks the rows between, archiving unticks the saved ones and keeps a refused one ticked", async (_, page, url, table, noun, ref, fill) => {
    fill();
    await visit(page, url);
    await press(`Select ${ref(2)}`);
    await shiftClick(`Select ${ref(4)}`);
    expect(tickedRows()).toEqual([2, 3, 4].map((n) => `Select ${ref(n)}`));
    const idOf = (n: number) => String(h.s.tables[table][n - 1].id);

    const calls = archiveCalls([idOf(3)]);
    await press("Archive selected (3)");
    expect(calls).toEqual([]);
    await press(`Archive 3 ${noun}s`);
    expect(calls.map((call) => [call.p_table, call.p_id, call.p_state])).toEqual([2, 3, 4].map((n) => [table, idOf(n), "archived"]));
    expect(document.querySelector("[data-testid=archive-failed]")!.textContent).toContain(ref(3));
    await press("Close");
    expect(tickedRows()).toEqual([`Select ${ref(3)}`]);
    expect(reachable(`Select ${ref(2)}`)).toEqual([]);
    expect(reachable(`Select ${ref(1)}`)).toHaveLength(1);
  });

  it.each(lists)("%s: a tick whose row a filter has hidden is not counted or archived", async (_, page, url, table, _noun, ref, fill) => {
    fill();
    const rows = h.s.tables[table];
    h.s.tables[table] = rows.map((row, i) => (i === 0 ? { ...row, status: { invoices: "paid", delivery_notes: "signed", purchase_orders: "received" }[table], paid_at: new Date().toISOString(), signed_at: new Date().toISOString() } : row));
    await visit(page, url);
    await press(`Select ${ref(2)}`);
    await press(/^Done/);
    expect(tickedRows()).toEqual([]);
    expect(screen()).toContain("0 selected of 1 filtered record");
    expect(reachable("Archive selected")).toEqual([]);
    await press(`Select ${ref(1)}`);
    const calls = archiveCalls();
    await press("Archive selected (1)");
    await press(/^Archive 1 /);
    expect(calls.map((call) => call.p_id)).toEqual([rows[0].id]);
  });

  it.each(lists)("%s: a tick a filter has hidden is said to be hidden and stays when the rows on screen are ticked; Print keeps it", async (_, page, url, table, _noun, ref, fill) => {
    fill();
    h.s.tables[table] = h.s.tables[table].map((row, i) => (i === 0 ? { ...row, status: { invoices: "paid", delivery_notes: "signed", purchase_orders: "received" }[table], paid_at: new Date().toISOString(), signed_at: new Date().toISOString() } : row));
    await visit(page, url);
    await press(`Select ${ref(2)}`);
    await press(/^Done/);
    expect(screen()).toContain("1 more ticked record is hidden by the filters: still in");
    // The header box leaves the hidden tick alone.
    await press(/^Select all 1 filtered .+s$/);
    await press(/^Select all 1 filtered .+s$/);
    expect(tickedRows()).toEqual([]);
    expect(screen()).toContain("1 more ticked record is hidden by the filters");
    if (table !== "invoices") {
      let printed = "";
      vi.spyOn(window, "open").mockReturnValue({ document: { open() {}, write: (html: string) => { printed += html; }, close() {} }, focus() {}, print() {} } as unknown as Window);
      await press("Print Selected");
      expect(printed).toContain(`<h2>${ref(2)}</h2>`);
      expect(printed.match(/<section>/g)).toHaveLength(1);
      expect(reachable(table === "delivery_notes" ? "Mark Selected Signed" : "Mark Selected Received")).toEqual([]);
    }
    await press("Clear selection");
    expect(screen()).not.toContain("hidden by the filters");
  });

  it.each([["Invoices", InvoicesPage, "/invoices", "Select INV-0001", "Overdue"], ["Purchase orders", PurchaseOrdersPage, "/purchase-orders", "Select PO-1", "Draft"]] as const)("%s: an export is still only the ticked records after a filter hides them, never everything", async (name, page, url, box1, filter) => {
    h.s.tables.invoices = [invoice(), invoice({ id: "i2", invoice_ref: "INV-0002", customer: "Beta", due_date: "2026-12-02" })];
    h.s.tables.purchase_orders = [order(), order({ id: "p2", po_ref: "PO-2", status: "draft" })];
    h.s.tables.invoice_payments = ["i1", "i2"].map((id) => ({ id: `pay-${id}`, invoice_id: id, amount: 5, paid_on: "2026-12-03", created_at: "2026-12-03T09:00:00Z" }));
    const saved: string[] = [];
    vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => { void (blob as Blob).text().then((text) => saved.push(text)); return "blob:x"; });
    await visit(page, url);
    await press(box1);
    await press(filter);
    expect(tickedRows()).toEqual([]);
    const choose = async (item: string) => {
      await act(async () => { reachable("Export")[0].dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); });
      await act(async () => { [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((el) => el.textContent === item)!.click(); });
      await settle();
    };
    await choose("CSV");
    if (name === "Invoices") await choose("Payments CSV");
    expect(saved).toHaveLength(name === "Invoices" ? 2 : 1);
    for (const file of saved) {
      expect(file).toContain(name === "Invoices" ? "INV-0001" : "PO-1");
      expect(file).not.toMatch(/INV-0002|PO-2/);
    }
  });

  it.each(lists)("%s: nothing can be archived in bulk when the archive settings couldn't be read", async (_, page, url, _table, _noun, ref, fill) => {
    fill();
    h.s.archiveFails = true;
    await visit(page, url);
    await press(`Select ${ref(1)}`);
    expect(screen()).toContain("Archive selected (1)");
    expect(reachable("Archive selected (1)")).toEqual([]);
  });

  it.each([["the full table", false], ["the compact list", true]])("Invoices, %s: after the header box, and after a bulk action, Shift-click is a plain click", async (_, compact) => {
    lists[0][6]();
    await visit(InvoicesPage, "/invoices");
    if (compact) await press("Compact list");
    await press("Select INV-0001");
    const header = "Select all 5 filtered invoices";
    await press(header);
    await shiftClick("Select INV-0003");
    // From the first row this would have unticked three.
    expect(tickedRows()).toEqual([1, 2, 4, 5].map((n) => `Select INV-000${n}`));
    await press("Clear selection");

    // Marked as sent: the tick goes, the invoice stays in the list.
    await press("Select INV-0001");
    await press("Mark as sent");
    await press("Mark 1 as sent");
    expect(tickedRows()).toEqual([]);
    await shiftClick("Select INV-0003");
    expect(tickedRows()).toEqual(["Select INV-0003"]);
  });

  it.each(lists)("%s: the Archive dialog names the ticked records in the order the list shows them, not the order they were loaded", async (_, page, url, table, noun, ref, fill) => {
    fill();
    h.s.tables[table] = [4, 2, 5, 1, 3].map((n) => h.s.tables[table][n - 1]);
    await visit(page, url);
    await press("Select all 5 filtered");
    await press("Archive selected (5)");
    expect(dialog()!.textContent).toContain(`Archive 5 ${noun}s?`);
    expect(document.querySelector("[data-testid=archive-labels]")!.textContent).toBe(five.map(ref).join(", "));
  });

  it("an archived record can be ticked and restored", async () => {
    h.s.tables.record_archive_state = [{ record_id: "p1", state: "archived" }];
    await visit(PurchaseOrdersPage, "/purchase-orders");
    await press(/^Archived/);
    await press("Select PO-1");
    const calls = archiveCalls();
    await press("Restore selected (1)");
    await press("Restore 1 purchase order");
    expect(calls).toEqual([{ p_table: "purchase_orders", p_id: "p1", p_state: "auto" }]);
    expect(reachable("Select PO-1")).toEqual([]);
  });

  it("a hidden invoice is never offered for payment", async () => {
    h.s.tables.invoices = [invoice(), invoice({ id: "i2", invoice_ref: "INV-0002", customer: "Beta", due_date: "2026-12-02" })];
    await visit(InvoicesPage, "/invoices");
    await press("Select INV-0001");
    await press("Overdue");
    expect(tickedRows()).toEqual([]);
    await press("Pay Selected in Full");
    expect(h.s.said.error).toEqual(["Select at least one invoice first"]);
    expect(dialog()).toBeNull();
  });

  it.each([["the full table", false], ["the compact list", true]])("Invoices, %s: the page and the whole filtered list are ticked separately", async (_, compact) => {
    h.s.tables.invoices = Array.from({ length: 130 }, (__, i) => invoice({ id: `i${i}`, invoice_ref: `INV-${1000 + i}` }));
    await visit(InvoicesPage, "/invoices");
    if (compact) await press("Compact list");
    expect(Boolean(document.querySelector("[data-testid=compact-invoice-list]"))).toBe(compact);

    await press("Select this page (100)");
    expect(screen()).toContain("100 selected of 130 filtered records");
    expect(screen()).toContain("100 rows are ticked. Bulk actions apply to all of them");
    const header = "Select the 100 invoices on this page";
    expect(box(header).checked).toBe(true);
    await press("Clear selection");
    await press(header);
    expect(screen()).toContain("100 selected of 130 filtered records");
    await press("Select all 130 filtered");
    expect(screen()).toContain("130 selected of 130 filtered records");
    await press(header);
    expect(screen()).toContain("30 selected of 130 filtered records");

    await press("Clear selection");
    const names = [...document.querySelectorAll("tbody input[type=checkbox]")].map((el) => el.getAttribute("aria-label")!);
    await press(names[9]);
    await shiftClick(names[4]);
    expect(tickedRows()).toEqual(names.slice(4, 10));

    await press("Show 30 more");
    expect(reachable(/^Select this page/)).toEqual([]);
    await press("Select all 130 filtered invoices");
    expect(screen()).toContain("130 selected of 130 filtered records");
  }, 20_000); // draws 130 invoices many times over: about 3 s alone, more on a busy machine

  it("a person who can't manage the archive isn't offered it", async () => {
    const role = h.user.activeRole;
    h.user.activeRole = "workshop";
    try {
      await visit(DeliveryNotesPage, "/delivery-notes");
      await press("Select DLN-1");
      expect(reachable("Mark Selected Signed")).toHaveLength(1);
      expect(reachable(/^Archive/).filter((el) => /selected/.test(el.textContent!))).toEqual([]);
    } finally {
      h.user.activeRole = role;
    }
  });
});

describe("the ticked rows' buttons on the pages", () => {
  const attached = () => [...document.querySelectorAll("[data-testid=attached-pdfs] li")].map((el) => el.textContent);
  const posted = vi.fn(async () => Response.json({ status: "sent" }));
  /** Making the PDFs loads their code first, which can take a while: wait for a box or an error, not for a time. */
  const emailSelected = async () => {
    await press("Email selected");
    await vi.waitFor(async () => { await settle(2); expect(Boolean(document.querySelector("[data-testid=attached-pdfs], [data-testid=bulk-email]")) || dialog()?.textContent?.includes("Send by e-mail") || h.s.said.error.length > 0).toBe(true); }, { timeout: 20_000, interval: 50 });
  };
  beforeEach(() => {
    posted.mockClear();
    h.s.plainPdfs = true;
    vi.stubGlobal("fetch", posted);
    h.s.tables.delivery_note_items = [{ description: "Bracket", quantity: 2, position: 0 }];
    h.s.tables.customers = [{ id: "c1", name: "Acme", email: "goods@acme.example" }];
    h.s.tables.suppliers = [{ id: "s1", name: "Steel", email: "orders@steel.example" }];
  });

  it("Delivery notes: two for one customer open one send box; nothing is posted until Send", async () => {
    h.s.tables.delivery_notes = [note(), note({ id: "d2", dn_number: "DLN-2" })];
    await visit(DeliveryNotesPage, "/delivery-notes");
    await press("Select DLN-1");
    await press("Select DLN-2");
    await emailSelected();
    expect(h.s.said.error).toEqual([]);
    expect(attached().sort()).toEqual(["delivery-note-DLN-1.pdf", "delivery-note-DLN-2.pdf"]);
    expect(posted).not.toHaveBeenCalled();
  }, 30_000);

  it("Delivery notes: two customers open the review; one ticked note opens the usual single email", async () => {
    h.s.tables.delivery_notes = [note(), note({ id: "d2", dn_number: "DLN-2", customer: "Beta" })];
    await visit(DeliveryNotesPage, "/delivery-notes");
    await press("Select DLN-1");
    await press("Select DLN-2");
    await emailSelected();
    expect(document.querySelectorAll("[data-testid=bulk-email]")).toHaveLength(2);
    await leave();
    await visit(DeliveryNotesPage, "/delivery-notes");
    await press("Select DLN-1");
    await emailSelected();
    expect(document.querySelectorAll("[data-testid=bulk-email]")).toHaveLength(0);
    expect(dialog()!.textContent).toContain("Send by e-mail");
    expect(posted).not.toHaveBeenCalled();
  }, 30_000);

  it("Delivery notes: /delivery-notes?note=<id> opens that note once; one that isn't there is said", async () => {
    await visit(DeliveryNotesPage, "/delivery-notes?note=d1");
    expect(dialog()!.textContent).toContain("DLN-1");
    expect(window.location.search).toBe("");
    await leave();
    await visit(DeliveryNotesPage, "/delivery-notes?note=gone");
    expect(dialog()).toBeNull();
    expect(h.s.said.info).toEqual(["That delivery note isn't in your list any more."]);
  });

  it("Purchase orders: two for one supplier open one send box, two suppliers open the review", async () => {
    h.s.tables.purchase_orders = [order(), order({ id: "p2", po_ref: "PO-2" }), order({ id: "p3", po_ref: "PO-3", supplier: "Copper" })];
    await visit(PurchaseOrdersPage, "/purchase-orders");
    await press("Select PO-1");
    await press("Select PO-2");
    await emailSelected();
    expect(h.s.said.error).toEqual([]);
    expect(attached().sort()).toEqual(["purchase-order-PO-1.pdf", "purchase-order-PO-2.pdf"]);
    await leave();
    await visit(PurchaseOrdersPage, "/purchase-orders");
    await press("Select PO-1");
    await press("Select PO-3");
    await emailSelected();
    expect(document.querySelectorAll("[data-testid=bulk-email]")).toHaveLength(2);
    expect(posted).not.toHaveBeenCalled();
  }, 30_000);
});

describe("Invoices while only the newest ones are in", () => {
  const LATE = { invoice_date: "2026-01-01", due_date: "2026-02-01" };
  const newest = () => invoice({ id: "i2", invoice_ref: "INV-0002", ...LATE });
  const part = () => writeModule4Cache("org-a", "invoices", { ...invoiceListOf([newest()], []), part: true });
  const totals = () => [...document.querySelectorAll("[data-testid=compact-invoice-totals]")].length;
  const show = () => [...document.querySelectorAll("[role=group][aria-label=Show] button")].map((el) => el.textContent);

  it.each([["the table", false], ["the compact list", true]])("%s: the rows can be seen, and no figure, count or total is made from them; then every one is right", async (_, compact) => {
    h.s.tables.invoices = [newest(), invoice(), invoice({ id: "i3", invoice_ref: "INV-0003", ...LATE })];
    h.s.redesign = true;
    part();
    const release = holdLists();
    await visit(InvoicesPage, "/invoices");
    if (compact) await press("Compact list");
    const people = () => [...document.querySelectorAll("[aria-label='Look up by date and name'] option")].map((el) => el.textContent);
    expect(people()).toEqual(["All customers"]);
    expect(reachable("Chase All Overdue")).toEqual([]);
    expect(document.querySelector("[title='Loading every invoice…']")?.className).not.toContain("bg-amber-500");
    expect(screen()).toContain("INV-0002");
    expect(updating()).toBe("Updating the list…");
    expect(document.querySelector("[data-testid=aged-debtors]")).toBeNull();
    expect(screen()).toContain("Money Dashboard—Loading…");
    expect(screen()).toContain("Current—1-30 days late—31-60 days late—60+ days late—");
    expect(screen()).not.toContain("No customers have overdue invoices");
    expect(screen()).toContain("Invoices Raised—");
    expect(show()).toEqual(["Open (…)", "Done (…)", "Archived (…)", "All"]);
    expect(screen()).toContain("Loading every invoice…");
    expect(screen()).not.toMatch(/Select all 1 |Acme \(1\)|0 overdue|Showing \d/);
    expect(document.querySelector("[aria-label^='Select all']")).toBeNull();
    expect(totals()).toBe(0);
    expect(document.querySelector("[title='No overdue invoices']")).toBeNull();
    await release();
    expect(updating()).toBeNull();
    expect(people()).toEqual(["All customers", "Acme (3)"]);
    expect(reachable("Chase All Overdue")).toHaveLength(1);
    expect(screen()).toContain("£360.00Across 3 outstanding invoices");
    expect(show()).toEqual(["Open (3)", "Done (0)", "Archived (0)", "All"]);
    expect(totals()).toBe(compact ? 1 : 0);
    if (compact) expect(screen()).toContain("Totals (3 invoices)");
    expect(cached("invoices")).not.toHaveProperty("part");
  });

  it("none of them fits the filters: still loading, never nothing found; and a link is not answered from them", async () => {
    h.s.tables.invoices = [invoice({ id: "i2", invoice_ref: "INV-0002", status: "paid", amount_paid: 120, paid_at: "2026-12-02" }), invoice()];
    writeModule4Cache("org-a", "invoices", { ...invoiceListOf([h.s.tables.invoices[0]], []), part: true });
    const release = holdLists();
    await visit(InvoicesPage, "/invoices?invoice=i1");
    expect(screen()).not.toMatch(/No invoices/);
    expect(h.s.said.info).toEqual([]);
    expect(dialog()).toBeNull();
    await release();
    expect(dialog()?.textContent).toContain("INV-0001");
  });
});
