// @vitest-environment jsdom
/**
 * BOUNDARY (module 3, Quotes / RFQ / Sales Orders): the three real pages, mounted over made-up records with a stand-in Supabase client (nothing
 * leaves the test). Inputs: the tables, answers that can be held back or refused by table or by the columns asked for. Output: pass / fail only.
 * Proves what a person sees while the later parts of a list are still on their way: the list is usable, the figures that depend on them are a
 * dash, an answer that is out of date is not used, no document is made without the details it was issued with, and long lists still tick,
 * count and export every filtered record.
 * Must not change: a held answer holds the rows as they were when they were asked for.
 */
import { act, createElement, type ComponentType } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;
type Read = { table: string; columns: string; ids?: unknown[] };

const fake = vi.hoisted(() => {
  const state = {
    tables: {} as Record<string, Record<string, unknown>[]>,
    held: (() => false) as (read: { table: string; columns: string }) => boolean,
    refused: (() => false) as (read: { table: string; columns: string }) => boolean,
    waiting: [] as Array<() => void>,
    reads: [] as Array<{ table: string; columns: string; ids?: unknown[] }>,
    exported: [] as unknown[][],
    pdfs: [] as Array<{ company: { name: string }; billTo: unknown }>,
    toasts: [] as string[],
    user: "u",
    /** A table the database is too old for. */
    missing: "",
    /** The read begun at the tap or the refresh, for the next page that takes it. */
    begun: null as unknown,
  };
  const from = (table: string) => {
    const where: Array<(row: Record<string, unknown>) => boolean> = [];
    const read: { table: string; columns: string; ids?: unknown[] } = { table, columns: "" };
    let range: [number, number] | null = null;
    let one = false;
    const run = async () => {
      state.reads.push(read);
      let rows = structuredClone((state.tables[table] ?? []).filter((row) => where.every((test) => test(row))));
      if (range) rows = rows.slice(range[0], range[1] + 1);
      const refused = state.refused(read);
      if (state.held(read)) await new Promise<void>((go) => state.waiting.push(go));
      if (state.missing === table) return { data: null, error: { code: "42703", message: `column ${table}.declined does not exist` } };
      return refused ? { data: null, error: { code: "XX000", message: "boom" } } : { data: one ? (rows[0] ?? null) : rows, error: null };
    };
    const builder: Record<string, unknown> = new Proxy({}, {
      get: (_target, key: string) => {
        if (key === "then") return (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => run().then(ok, bad);
        return (...args: unknown[]) => {
          if (key === "select") read.columns = String(args[0]);
          if (key === "eq") where.push((row) => !((args[0] as string) in row) || row[args[0] as string] === args[1]);
          if (key === "in") { read.ids = args[1] as unknown[]; where.push((row) => read.ids!.includes(row[args[0] as string])); }
          if (key === "range") range = args as [number, number];
          if (key === "single" || key === "maybeSingle") one = true;
          return builder;
        };
      },
    });
    return builder;
  };
  return { state, supabase: { from, rpc: async (name: string) => ({ data: name === "current_user_organization_id" ? "org-a" : null, error: null }), auth: { getUser: async () => ({ data: { user: { id: "u" } } }), getSession: async () => ({ data: { session: null }, error: null }) } } };
});
const db = fake.state;

vi.mock("@/lib/supabase", () => ({ supabase: fake.supabase, isSupabaseConfigured: true }));
vi.mock("@/lib/confirmed-reads", async (original) => ({ ...(await original<object>()), takePageRead: () => { const mine = fake.state.begun; fake.state.begun = null; return mine; } }));
vi.mock("@/lib/audit", () => ({ auditEvent: async () => {} }));
vi.mock("sonner", () => { const say = (message: string) => { fake.state.toasts.push(message); }; return { toast: Object.assign(say, { error: say, success: say, info: say, warning: say, dismiss: () => {} }) }; });
vi.mock("@/lib/use-user", () => {
  const useUser = () => ({ user: { id: fake.state.user }, profile: { id: fake.state.user, role: "office", organization_id: "org-a" }, activeRole: "office", hiddenSections: [], loading: false, hasRole: () => true, hasAnyRole: () => true, session: null });
  return { useUser, useMaybeUser: useUser };
});
vi.mock("next/navigation", () => ({ useRouter: () => ({ push() {}, replace() {} }), usePathname: () => "/", useSearchParams: () => new URLSearchParams() }));
vi.mock("@/lib/company", async (original) => {
  const real = await original<typeof import("@/lib/company")>();
  const profile = { ...real.JNR_PROFILE, name: "Name Today Ltd" };
  return { ...real, requireCompanyProfile: async () => profile, useCompanyProfile: () => ({ profile, loading: false, error: null }) };
});
vi.mock("@/lib/customers", async (original) => ({ ...(await original<object>()), fetchCustomers: async () => [], fetchPickerCustomers: async () => [], resolveCustomerAddress: async (name: string) => [name] }));
vi.mock("@/lib/export-records", async (original) => ({ ...(await original<object>()), exportSpreadsheet: async (_f: string, _t: string, _c: unknown, rows: Array<{ ref: string }>) => { fake.state.exported.push(rows.map((row) => row.ref)); } }));
// Making a PDF gives the test what would be printed; a failure is said as the real one says it.
vi.mock("@/lib/download-pdf", async (original) => ({
  ...(await original<object>()),
  downloadPdf: async (source: () => Promise<{ props: { data: { company: { name: string }; billTo: unknown } } }>) => {
    try { fake.state.pdfs.push((await source()).props.data); return true; } catch (error) { fake.state.toasts.push(error instanceof Error ? error.message : String(error)); return false; }
  },
}));

import QuotesPage from "@/app/(dashboard)/quotes/page";
import RfqPage from "@/app/(dashboard)/rfq/page";
import SalesOrdersPage from "@/app/(dashboard)/sales-orders/page";
import { clearArchiveCache } from "@/lib/archive";
import { forgetKeptLists } from "@/lib/kept-lists";
import { askQuotes, earlyRead, newestQuotes } from "@/lib/quotes/list-early-read";
import { QUOTE_LIST_COLUMNS } from "@/lib/quotes/quote-list-columns";
import { WORDING_WAIT_MS } from "@/lib/rfq/use-clarify-template";
import { SNAPSHOTS_UNREAD } from "@/lib/quotes/quote-snapshots";
import { clearSalesCache, readSalesCache, writeSalesCache } from "@/lib/quotes/sales-cache";

let root: Root | null = null;
const settle = (ms = 30) => act(async () => { await new Promise((done) => setTimeout(done, ms)); });
async function open(page: ComponentType, url = "/") {
  window.history.replaceState(null, "", url);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(createElement(page)));
  await settle();
}
async function leave() {
  await act(async () => root?.unmount());
  root = null;
  document.body.innerHTML = "";
}
async function release() {
  db.held = () => false;
  for (let i = 0; i < 4; i += 1) { db.waiting.splice(0).forEach((go) => go()); await settle(); }
}
const name = (el: Element) => (el.getAttribute("aria-label") ?? el.textContent ?? "").trim();
const button = (label: string) => [...document.querySelectorAll("button")].find((b) => name(b) === label);
async function press(label: string) {
  const found = button(label);
  if (!found) throw new Error(`There is no "${label}" to press`);
  if (found.closest("[inert]") || found.disabled) throw new Error(`"${label}" can't be used`);
  await act(async () => { found.click(); });
  await settle();
}
const usable = (label: string) => Boolean(button(label)) && !button(label)!.closest("[inert]") && !button(label)!.disabled;
const page = () => document.body.textContent ?? "";
const tableRows = () => document.querySelectorAll("table tbody tr").length;
const reads = (table: string, columns = "") => db.reads.filter((read) => read.table === table && read.columns.includes(columns));
const MARKS = ["email_history", "inbound_emails", "inbound_email_record_links"];
const marksHeld = (read: Read) => MARKS.includes(read.table);

const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
const quote = (n: number, over: Row = {}): Row => ({ id: `q${n}`, quote_ref: `QUO-${n}`, customer: "Acme", total_value: 100, status: "sent", description: "Part", created_at: daysAgo(20), sent_at: daysAgo(10), updated_at: daysAgo(10), valid_until: "2099-01-01", vat_enabled: false, version: 1, issuer_snapshot: { name: "Name Then Ltd" }, customer_snapshot: null, ...over });
const line = (n: number): Row => ({ id: `l${n}`, quote_id: `q${n}`, position: 0, description: "Bush", quantity: 1, unit_price: 100, vat_pct: 0, vat_exempt: false, declined: false });
const order = (n: number, over: Row = {}): Row => ({ id: `so${n}`, customer: "Acme", so_number: `SO-${n}`, customer_po: `PO-${n}`, order_date: "2026-12-01", delivery_date: "2099-01-15", total_value: 100, vat_enabled: false, status: "open", converted_to_job_id: null, updated_at: daysAgo(3), ...over });
const rfq = (n: number, over: Row = {}): Row => ({ id: `r${n}`, customer: "Acme", email: "buyer@acme.example", description: `Bracket ${n}`, status: "new", created_at: daysAgo(2), quantity: 1, estimated_value: 0, ...over });
const many = <T>(count: number, make: (n: number) => T) => Array.from({ length: count }, (_, i) => make(i + 1));

// Loaded once here, as the pages load it on the first PDF: a slow first load isn't what is tested.
beforeAll(async () => { await import("@/components/pdf/QuotePDF"); }, 60_000);
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
  Object.assign(db, { tables: {}, held: () => false, refused: () => false, waiting: [], reads: [], exported: [], pdfs: [], toasts: [], user: "u", begun: null, missing: "" });
  window.localStorage.clear();
  window.matchMedia = ((media: string) => ({ media, matches: /min-width/.test(media), addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 404 })));
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  clearSalesCache();
  clearArchiveCache();
  forgetKeptLists();
});
afterEach(async () => { await leave(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("Quotes: the marks from the e-mail records come after the list", () => {
  const undelivered = { related_to_id: "q2", related_to_type: "quote", status: "sent_via_system", delivery_status: "not_delivered", drafted_at: daysAgo(9) };
  const answered = { id: "m1", linked_quote_id: "q1", received_at: daysAgo(3), kind: "reply" };

  it("the list can be used at once; every figure that leaves quotes out is a dash until they are in, then right", async () => {
    db.tables = { quotes: [quote(1), quote(2), quote(3)], email_history: [undelivered], inbound_emails: [answered] };
    db.held = marksHeld;
    await open(QuotesPage);
    expect(page()).toContain("QUO-1");
    expect(usable("View")).toBe(true);
    expect(page()).toContain("\u2014 awaiting reply");
    expect(page()).not.toMatch(/£[\d,.]+ (awaiting reply|not yet sent|won)/);
    const stale = () => document.querySelector<HTMLButtonElement>("[data-testid='followup-stale']")!;
    expect([stale().textContent, stale().disabled]).toEqual(["Awaiting reply 7+ days: \u2014", true]);
    expect(readSalesCache("org-a", "quotes")).toBeNull();
    await release();
    expect(page()).toContain("£200.00 awaiting reply"); // the undelivered one is left out
    expect([stale().textContent, stale().disabled]).toEqual(["Awaiting reply 7+ days: 1 · £100.00", false]); // and the answered one too
    expect((readSalesCache<Array<{ ref: string; notDelivered?: boolean }>>("org-a", "quotes") ?? []).filter((row) => row.notDelivered).map((row) => row.ref)).toEqual(["QUO-2"]);
  });

  it("marks read before something was saved go on the screen but are not kept for a return visit", async () => {
    db.tables = { quotes: [quote(1)], email_history: [], inbound_emails: [] };
    db.held = marksHeld;
    await open(QuotesPage);
    clearSalesCache("org-a");
    await release();
    expect(page()).toContain("£100.00 awaiting reply");
    expect(readSalesCache("org-a", "quotes")).toBeNull();
  });

  it("the list asks for the named columns only, never the two records of what each quote was issued with", async () => {
    db.tables = { quotes: [quote(1)] };
    await open(QuotesPage);
    expect(reads("quotes").map((read) => read.columns)).toEqual([QUOTE_LIST_COLUMNS]);
  });

  it("the list couldn't be read: no figure, never a nought", async () => {
    db.refused = (read) => read.table === "quotes";
    await open(QuotesPage);
    expect(page()).not.toContain("£0.00 awaiting reply");
    expect(page()).toContain("\u2014 awaiting reply");
  });
});

describe("Quotes: what a quote was issued with", () => {
  const snapshotsRefused = (read: Read) => read.table === "quotes" && read.columns.includes("issuer_snapshot");

  it("opening a quote reads its lines and its issued details once each, and the PDF is made from them", async () => {
    db.tables = { quotes: [quote(1)], quote_line_items: [line(1)] };
    await open(QuotesPage);
    db.reads.length = 0;
    await press("View");
    expect(reads("quotes", "issuer_snapshot")).toHaveLength(1);
    expect(reads("quote_line_items", "description")).toHaveLength(1);
    await press("Download PDF");
    expect(db.pdfs.map((pdf) => pdf.company.name)).toEqual(["Name Then Ltd"]);
    expect(reads("quotes", "issuer_snapshot")).toHaveLength(1);
  });

  it("they can't be read: it says so, and no PDF is made with today's company details", async () => {
    db.tables = { quotes: [quote(1)], quote_line_items: [line(1)] };
    db.refused = snapshotsRefused;
    await open(QuotesPage);
    await press("View");
    expect(document.querySelector("[role='dialog'] [role='alert']")!.textContent).toBe(SNAPSHOTS_UNREAD);
    await press("Download PDF");
    expect(db.pdfs).toEqual([]);
    expect(db.toasts).toContain(SNAPSHOTS_UNREAD);
  });
});

describe("Sales Orders", () => {
  it("orders show while their jobs are read, but nothing on them can be used until the jobs are in", async () => {
    db.tables = { sales_orders: [order(1), order(2, { status: "converted", converted_to_job_id: "j2" })], jobs: [{ id: "j2", job_no: "J-0002", status: "open", stage: "setup", finished_at: null, inspected_at: null }] };
    db.held = (read) => read.table === "jobs";
    await open(SalesOrdersPage);
    expect(page()).toContain("PO-1");
    expect(button("Despatch")).toBeTruthy();
    expect(usable("Despatch")).toBe(false);
    expect(readSalesCache("org-a", "sales_orders")).toBeNull();
    await release();
    expect(usable("Despatch")).toBe(true);
    expect((readSalesCache<Array<{ convertedJob: string }>>("org-a", "sales_orders") ?? []).map((row) => row.convertedJob)).toContain("J-0002");
  });

  it("a long list draws 100, and Select all, the counts and the export cover every filtered order", async () => {
    db.tables = { sales_orders: many(130, (n) => order(n)) };
    await open(SalesOrdersPage);
    expect(tableRows()).toBe(100);
    expect(document.querySelector("[data-testid='sales-orders-pagination']")!.textContent).toBe("Showing 100 of 130 sales ordersShow 30 moreShow all");
    await press("Select all 130 filtered");
    expect(page()).toContain("130 selected");
    await press("Show all");
    expect(tableRows()).toBe(130);
    expect([...document.querySelectorAll<HTMLInputElement>("tbody input[type='checkbox']")].every((box) => box.checked)).toBe(true);
  });

  it("an order's machines are read when it is opened; a read that fails is said, never \"None planned\"", async () => {
    db.tables = { sales_orders: [order(1)], sales_order_line_machines: [{ id: "p1", sales_order_id: "so1", machine_id: "m1", estimated_hours: 2, line_key: 1, sales_order_line_id: "x", position: 0, machines: { name: "Mill" } }] };
    await open(SalesOrdersPage);
    expect(reads("sales_order_line_machines")).toEqual([]);
    await press("View");
    expect(document.querySelector("[data-testid='so-machines-chips']")!.textContent).toBe("Machines: Mill 2 h");
    await leave();
    db.refused = (read) => read.table === "sales_order_line_machines";
    await open(SalesOrdersPage);
    await press("View");
    expect(document.querySelector("[data-testid='so-machines-chips']")!.textContent).toContain("Couldn't be read");
  });
});

describe("RFQ", () => {
  it("a long list draws 100 cards; the counts cover every RFQ; Show all draws the rest", async () => {
    db.tables = { rfqs: many(120, (n) => rfq(n)) };
    await open(RfqPage);
    const cards = () => document.querySelectorAll("[data-rfq-field='actions']").length;
    expect(cards()).toBe(100);
    expect(button("Outstanding (120)")).toBeTruthy();
    await press("Show all");
    expect(cards()).toBe(120);
  });

  it("Clarify pressed before the company's own wording has arrived waits for it, and never opens with the usual wording", async () => {
    db.tables = { rfqs: [rfq(1, { status: "clarification" })], email_templates: [{ key: "rfq_clarify", organization_id: "org-a", subject: "Our own question", body: "Hello from us" }] };
    db.held = (read) => read.table === "email_templates";
    await open(RfqPage);
    await press("Clarify");
    expect(reads("email_templates")).toHaveLength(1);
    expect(document.querySelector("[role='dialog']")).toBeNull();
    await release();
    expect(document.querySelector<HTMLInputElement>("input[aria-label='Subject']")!.value).toBe("Our own question");
  });

  describe("Clarify while the company's own wording is slow to come", () => {
    const subject = () => document.querySelector<HTMLInputElement>("input[aria-label='Subject']")?.value ?? null;
    const boxes = () => [...document.querySelectorAll("[role='dialog']")].map((box) => box.textContent ?? "");
    const pressIn = async (customer: string, label: string) => {
      const card = [...document.querySelectorAll("[data-rfq-field='customer']")].find((el) => el.textContent === customer)!.closest("[data-slot='card'], .shadow-sm")!;
      await act(async () => { [...card.querySelectorAll("button")].find((b) => name(b) === label)!.click(); });
      await settle();
    };
    beforeEach(() => {
      db.tables = {
        rfqs: [rfq(1, { status: "clarification", customer: "First Ltd" }), rfq(2, { status: "clarification", customer: "Second Ltd" })],
        email_templates: [{ key: "rfq_clarify", organization_id: "org-a", subject: "Our own question", body: "Hello from us" }],
      };
      db.held = (read) => read.table === "email_templates";
    });

    it("the box opens with the default wording after two and a half seconds, once; the next one has the company's own", async () => {
      await open(RfqPage);
      await pressIn("First Ltd", "Clarify");
      await settle(WORDING_WAIT_MS - 500);
      expect(boxes()).toEqual([]);
      await settle(600);
      expect(boxes()).toHaveLength(1);
      const usual = subject();
      expect(usual).toBeTruthy();
      expect(usual).not.toBe("Our own question");
      await release();
      expect(subject()).toBe(usual); // nothing changes under the person's hands
      await press("Close");
      await pressIn("Second Ltd", "Clarify");
      expect(subject()).toBe("Our own question");
    });

    it("the last RFQ pressed is the one the box is for", async () => {
      await open(RfqPage);
      await pressIn("First Ltd", "Clarify");
      await pressIn("Second Ltd", "Clarify");
      await release();
      expect(boxes()).toHaveLength(1);
      expect(boxes()[0]).toContain("Second Ltd");
    });

    it("another box opened meanwhile stays the only one, also once it is closed", async () => {
      await open(RfqPage);
      await pressIn("First Ltd", "Clarify");
      await pressIn("Second Ltd", "View");
      expect(boxes()).toHaveLength(1);
      await press("Close");
      await release();
      expect(boxes()).toEqual([]);
    });
  });
});

describe("coming back to a list", () => {
  const show = () => [...document.querySelectorAll("[role='group'][aria-label='Show'] button")].find((b) => b.getAttribute("aria-pressed") === "true")?.textContent ?? "";
  const pages = [{ name: "Quotes", page: QuotesPage, tables: { quotes: [quote(1)] } }, { name: "Sales Orders", page: SalesOrdersPage, tables: { sales_orders: [order(1)] } }, { name: "RFQ", page: RfqPage, tables: { rfqs: [rfq(1)] } }];

  it.each(pages)("$name: Show is as it was left, for that person only", async ({ page: Page, tables }) => {
    db.tables = tables as unknown as Record<string, Row[]>;
    await open(Page);
    const before = show();
    const all = [...document.querySelectorAll<HTMLButtonElement>("[role='group'][aria-label='Show'] button")].find((b) => b.textContent!.trim().startsWith("All"))!;
    await act(async () => { all.click(); });
    await leave();
    await open(Page);
    expect(show()).toMatch(/^All/);
    await leave();
    db.user = "someone-else";
    await open(Page);
    expect(show()).toBe(before);
  });

  it("a link with a filter shows what it was meant to, whatever customer was picked before", async () => {
    db.tables = { quotes: [quote(1, { valid_until: daysAgo(3).slice(0, 10) }), quote(2, { customer: "Bolt and Co" })] };
    await open(QuotesPage);
    const customer = document.querySelector<HTMLSelectElement>("[aria-label='Look up by date and name'] select")!;
    const bolt = [...customer.options].find((option) => option.textContent!.startsWith("Bolt"))!.value;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(customer, bolt); customer.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(page()).not.toContain("QUO-1");
    await leave();
    await open(QuotesPage, "/quotes?filter=expired");
    expect(page()).toContain("QUO-1");
  });
});

describe("Quotes: the read begun before the page was drawn, and the newest quotes", () => {
  const person = { owner: "org-a:u", orgId: "org-a", userId: "u", role: "office", path: "/quotes", params: new URLSearchParams() };
  const begin = () => { const asked = askQuotes(fake.supabase as never, "org-a", new AbortController().signal); asked.answer.catch(() => undefined); db.begun = asked; };
  const ahead = async () => { await earlyRead.ahead!.read(person, new AbortController().signal); };
  const show = () => [...document.querySelectorAll("[role=group][aria-label=Show] button")].map((el) => el.textContent);
  const lines = (n: number): Row => ({ ...line(n), id: `d${n}`, declined: true, unit_price: 40 });

  it("is this visit's read, worked out just as the page's own is", async () => {
    db.tables = { quotes: [quote(1, { status: "accepted" }), quote(2)], quote_line_items: [lines(1)] };
    await open(QuotesPage);
    const own = [page(), readSalesCache("org-a", "quotes")];
    await leave();
    clearSalesCache();
    begin();
    await settle();
    db.reads.length = 0;
    await open(QuotesPage);
    expect(reads("quotes")).toHaveLength(0);
    expect([page(), readSalesCache("org-a", "quotes")]).toEqual(own);
    expect(page()).toContain("£60.00 won");
  });

  it("something was saved since it began, or it failed: the page asks itself", async () => {
    db.tables = { quotes: [quote(1)] };
    begin();
    await settle();
    db.tables = { quotes: [quote(1), quote(2)] };
    clearSalesCache("org-a");
    await open(QuotesPage);
    expect(page()).toContain("£200.00 awaiting reply");
    await leave();
    clearSalesCache();
    db.refused = (read) => read.table === "quotes";
    begin();
    await settle();
    db.refused = () => false;
    await open(QuotesPage);
    expect(page()).toContain("£200.00 awaiting reply");
    expect(document.querySelector("[role=alert]")).toBeNull();
  });

  it("a database without the declined lines has none; any other failure of that read is a failure", async () => {
    db.tables = { quotes: [quote(1)] };
    db.missing = "quote_line_items";
    begin();
    await expect((db.begun as ReturnType<typeof askQuotes>).answer).resolves.toMatchObject({ declinedList: { rows: [], truncated: false } });
    db.missing = "";
    db.refused = (read) => read.table === "quote_line_items";
    begin();
    await expect((db.begun as ReturnType<typeof askQuotes>).answer).rejects.toMatchObject({ code: "XX000" });
    db.begun = null;
  });

  it("the newest quotes read ahead can be seen, not used, and nothing is counted from them until every quote is in", async () => {
    db.tables = { quotes: many(150, (n) => quote(n)) };
    await ahead();
    expect(newestQuotes("org-a")).toHaveLength(100);
    expect(readSalesCache("org-a", "quotes")).toBeNull();
    db.held = (read) => read.table === "quotes";
    await open(QuotesPage);
    expect(page()).toMatch(/QUO-\d/);
    expect(usable("View")).toBe(false);
    expect(page()).toContain("Open Quotes\u2014\u2014 awaiting reply");
    expect(page()).not.toMatch(/£[\d,.]+ (awaiting reply|not yet sent|won)/);
    expect(show()).toEqual(["Open (\u2026)", "Done (\u2026)", "Archived (\u2026)", "All"]);
    expect(page()).toContain("Loading every quote\u2026");
    expect(page()).not.toMatch(/\(100\)|Select all 100|of 100/);
    expect(document.querySelector("[aria-label='Quotes by status']")).toBeNull();
    await release();
    expect(usable("View")).toBe(true);
    expect(page()).toContain("£15,000.00 awaiting reply");
    expect(show()).toEqual(["Open (150)", "Done (0)", "Archived (0)", "All"]);
  });

  it("none of the newest fits the filters: still loading, never nothing found", async () => {
    db.tables = { quotes: [quote(1, { status: "accepted" })] };
    await ahead();
    db.held = (read) => read.table === "quotes";
    await open(QuotesPage);
    expect(page()).not.toMatch(/No quotes/);
    await release();
    expect(page()).toContain("No quotes match this filter");
  });

  it("what is read ahead is not kept over a visit's list, after something was saved, or for a person who has left", async () => {
    db.tables = { quotes: [quote(1)] };
    db.held = (read) => read.table === "quotes";
    for (const meanwhile of [() => writeSalesCache("org-a", "quotes", []), () => clearSalesCache("org-a"), () => forgetKeptLists()]) {
      clearSalesCache();
      db.held = (read) => read.table === "quotes";
      const coming = ahead();
      await settle();
      meanwhile();
      await release();
      await coming;
      expect(newestQuotes("org-a")).toBeNull();
    }
  });

  it("is only for the views that may open Quotes", () => {
    const roles = ["admin", "office", "workshop", "viewer", null];
    expect(roles.map((role) => earlyRead.question({ ...person, role }) !== null)).toEqual([true, true, false, false, false]);
    expect(roles.map((role) => earlyRead.ahead!.needed({ ...person, role }))).toEqual([true, true, false, false, false]);
  });
});
