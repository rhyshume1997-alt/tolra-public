// @vitest-environment jsdom
/**
 * BOUNDARY (module 3, Quotes / Sales Orders / RFQs): e-mailing, marking as sent and looking up on the three real pages, mounted over made-up rows held
 * in memory (nothing leaves the test; POST /api/email/send is a stand-in that keeps what it was given). Output: pass / fail only.
 * Proves: nothing is posted before a person's Send; one e-mail holds one customer's documents, each with its own PDF; what can't go is left out by
 * name; only what the database confirmed shows as sent; "Mark selected as sent" names the quotes, posts nothing and uses the single quote's checks;
 * ticked rows the filters hide are left alone; the Customer and date boxes narrow the lists and untick.
 * Must not change: `db.updates` holds every quote update as it was asked for, with its conditions.
 */
import { act, type ComponentType, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;
type Post = { kind: string; record_id: string; to: string[]; subject: string; text: string; attachment: { filename: string }; more_quotes?: Array<{ record_id: string; attachment: { filename: string } }>; more_sales_orders?: Array<{ record_id: string; attachment: { filename: string } }> };

const fake = vi.hoisted(() => {
  const state = {
    issuedUnread: false, tables: {} as Record<string, Record<string, unknown>[]>, updates: [] as string[], saves: [] as string[], refuse: new Set<string>(), clock: 0, connected: true, toasts: [] as string[], drafts: [] as string[] };
  const stamp = () => new Date(Date.UTC(2026, 11, 1) + ++state.clock * 1000).toISOString();
  const from = (table: string) => {
    const where: Array<[string, (row: Record<string, unknown>) => boolean]> = [];
    let change: Record<string, unknown> | null = null;
    let range: [number, number] | null = null;
    let one = false;
    let columns = "";
    const run = async () => {
      if (state.issuedUnread && columns.includes("issuer_snapshot")) return { data: null, error: { message: "no answer" } };
      let rows = (state.tables[table] ?? []).filter((row) => where.every(([, test]) => test(row)));
      if (change) {
        rows = rows.filter((row) => !state.refuse.has(String(row.id)));
        if (table === "quotes") state.updates.push(`${JSON.stringify(Object.keys(change).sort())} where ${where.map(([words]) => words).join(", ")} -> ${rows.length}`);
        for (const row of rows) Object.assign(row, change, { updated_at: stamp() });
      }
      if (range) rows = rows.slice(range[0], range[1] + 1);
      const data = structuredClone(rows);
      return { data: one ? (data[0] ?? null) : data, error: null };
    };
    const builder: Record<string, unknown> = new Proxy({}, {
      get: (_target, key: string) => {
        if (key === "then") return (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => run().then(ok, bad);
        return (...args: unknown[]) => {
          const [column, value] = args as [string, unknown];
          if (key === "select") columns = String(args[0]);
          if (key === "eq") where.push([`${column}=${value}`, (row) => !(column in row) || row[column] === value]);
          if (key === "is") where.push([`${column} is ${value}`, (row) => (row[column] ?? null) === value]);
          if (key === "in") where.push([`${column} in`, (row) => (value as unknown[]).includes(row[column])]);
          if (key === "range") range = args as [number, number];
          if (key === "single" || key === "maybeSingle") one = true;
          if (key === "update") change = args[0] as Record<string, unknown>;
          return builder;
        };
      },
    });
    return builder;
  };
  const rpc = async (name: string, args: Record<string, unknown>) => {
    if (name === "replace_draft_quote") {
      const row = state.tables.quotes.find((quote) => quote.id === args.p_quote)!;
      if (row.updated_at !== args.p_expected_updated_at) return { data: null, error: { code: "40001", message: "changed" } };
      row.updated_at = stamp();
      state.saves.push(String(args.p_quote));
    }
    if (name === "set_sales_order_customer_po") {
      // As migration 058: an order with no PO yet takes the customer's number as its own.
      const row = state.tables.sales_orders.find((order) => order.id === args.p_order)!;
      Object.assign(row, { customer_po: args.p_customer_po, so_number: args.p_customer_po, updated_at: stamp() });
      return { data: { changed: true, so_number: row.so_number, customer_po: row.customer_po, job_no: null, job_updated: false }, error: null };
    }
    return { data: null, error: null };
  };
  return { state, supabase: { from, rpc, auth: { getUser: async () => ({ data: { user: { id: "u" } } }), getSession: async () => ({ data: { session: null }, error: null }) } } };
});
const db = fake.state;

vi.mock("@/lib/supabase", () => ({ supabase: fake.supabase, isSupabaseConfigured: true }));
vi.mock("@/lib/audit", () => ({ auditEvent: async () => {} }));
vi.mock("sonner", () => { const say = (message: string) => { fake.state.toasts.push(message); }; return { toast: Object.assign(say, { error: say, success: say, info: say, warning: say }) }; });
vi.mock("@/lib/use-user", () => {
  const useUser = () => ({ user: { id: "u" }, profile: { id: "u", role: "office", organization_id: "org-a" }, activeRole: "office", hiddenSections: [], loading: false, hasRole: () => true, hasAnyRole: () => true });
  return { useUser, useMaybeUser: useUser };
});
vi.mock("next/navigation", () => ({ useRouter: () => ({ push() {}, replace() {} }), usePathname: () => "/", useSearchParams: () => new URLSearchParams() }));
vi.mock("@/lib/email/provider-connected", async (original) => ({
  ...(await original<object>()), useEmailProviderConnected: () => fake.state.connected, emailProviderConnected: async () => fake.state.connected,
  emailProviderAnswer: async () => ({ connected: fake.state.connected, provider: null, setupNeeded: false }),
}));
vi.mock("@/lib/company", async (original) => {
  const real = await original<typeof import("@/lib/company")>();
  const profile = { ...real.JNR_PROFILE, name: "Practice Shop", defaultQuoteTerms: "Valid for 14 days" };
  return { ...real, requireCompanyProfile: async () => profile, useCompanyProfile: () => ({ profile, loading: false, error: null }) };
});
vi.mock("@/lib/customers", async (original) => {
  const customers = [{ id: "a", name: "Alpha Ltd", email: "buyer@alpha.example" }, { id: "b", name: "Beta Ltd", email: "buyer@beta.example" }, { id: "g", name: "Gamma Ltd", email: "" }];
  return { ...(await original<object>()), fetchCustomers: async () => customers, resolveCustomer: async (name: string) => customers.find((customer) => customer.name === name), resolveCustomerAddress: async (name: string) => [name] };
});
// Each PDF is a few bytes that hold its own document number.
vi.mock("@/lib/download-pdf", async (original) => ({
  ...(await original<object>()),
  pdfBlob: async (element: { props: { data: { number: string } } }) => { const bytes = new TextEncoder().encode(`%PDF-1.4 ${element.props.data.number}`); return { size: bytes.length, arrayBuffer: async () => bytes.buffer }; },
  openMailDraft: (to: string, subject: string) => { fake.state.drafts.push(`${to} ${subject}`); },
  downloadPdf: async () => true,
}));

import QuotesPage from "@/app/(dashboard)/quotes/page";
import RfqPage from "@/app/(dashboard)/rfq/page";
import SalesOrdersPage from "@/app/(dashboard)/sales-orders/page";
import { clearArchiveCache } from "@/lib/archive";
import { forgetKeptLists } from "@/lib/kept-lists";
import { clearSalesCache } from "@/lib/quotes/sales-cache";

let root: Root;
let posts: Post[] = [];
let answers: Array<() => Response> = [];
const settle = () => act(async () => { for (let turn = 0; turn < 12; turn++) await new Promise((done) => setTimeout(done, 5)); });
async function open(page: ComponentType) {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root.render(createElement(page)));
  await settle();
}
const button = (label: string) => [...document.querySelectorAll("button")].filter((b) => (b.textContent ?? "").trim() === label).at(-1);
async function press(label: string) {
  const found = button(label);
  if (!found) throw new Error(`There is no "${label}" to press`);
  await act(async () => { found.click(); });
  await settle();
}
/** "All" beside Open, Done and Archived (the status filters have an "All" too). */
async function showEverything() {
  await act(async () => { [...document.querySelectorAll<HTMLButtonElement>("[role='group'][aria-label='Show'] button")].find((b) => b.textContent!.trim().startsWith("All"))!.click(); });
}
const box = (ref: string) => document.querySelector<HTMLInputElement>(`input[aria-label="Select ${ref}"]`);
const tick = (...refs: string[]) => act(async () => { for (const ref of refs) box(ref)!.click(); });
const rowsShown = () => [...new Set([...document.querySelectorAll("input[type='checkbox']")].map((b) => b.getAttribute("aria-label") ?? "").filter((label) => /^Select (Q|SO|PO)-/.test(label)).map((label) => label.slice(7)))];
const cards = () => [...document.querySelectorAll('[data-testid="bulk-email"]')];
const dialog = () => document.querySelector("[role='dialog']");
const namesOf = (post: Post) => [post.attachment, ...(post.more_quotes ?? post.more_sales_orders ?? []).map((more) => more.attachment)].map((file) => file.filename);
async function choose(label: string, value: string) {
  const field = [...document.querySelectorAll("label")].find((entry) => entry.textContent!.startsWith(label))?.querySelector<HTMLInputElement | HTMLSelectElement>("select, input") ?? document.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, value);
    field.dispatchEvent(new Event(field.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
  });
}

const quote = (n: number, over: Row = {}): Row => ({
  id: `q${n}`, quote_ref: `Q-${n}`, customer: "Alpha Ltd", total_value: 100, status: "draft", description: "Part", created_at: `2026-12-0${n}T12:00:00Z`, updated_at: `2026-12-0${n}T12:00:00Z`, valid_until: "2099-01-01", vat_enabled: false, version: 1, sent_at: null, ...over,
});
const withLines = (quotes: Row[]) => ({ quotes, quote_line_items: quotes.map((row) => ({ id: `l-${row.id}`, quote_id: row.id, position: 0, description: "Bush", quantity: 1, unit_price: row.total_value, vat_pct: 0, vat_exempt: false })) });
const order = (n: number, over: Row = {}): Row => ({ id: `so${n}`, customer: "Alpha Ltd", customer_id: null, so_number: `SO-${n}`, customer_po: `PO-${n}`, order_date: `2026-1${n % 2}-0${n}`, delivery_date: "2099-01-15", total_value: 100, vat_enabled: false, status: "open", converted_to_job_id: null, updated_at: "2026-12-01T00:00:00Z", ...over });
const saved = (id: string) => db.tables.quotes.find((row) => row.id === id)!;

// Loaded once here, as the pages load them on the first PDF: a slow first load isn't what is tested.
beforeAll(async () => { await Promise.all([import("@/components/pdf/QuotePDF"), import("@/components/pdf/SalesOrderPDF")]); }, 60_000);

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
  Object.assign(db, { tables: {}, updates: [], saves: [], refuse: new Set(), clock: 0, connected: true, toasts: [], drafts: [], issuedUnread: false });
  posts = [];
  answers = [];
  window.localStorage.clear();
  window.history.replaceState(null, "", "/");
  window.matchMedia = ((media: string) => ({ media, matches: /min-width/.test(media), addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url !== "/api/email/send") return new Response("{}", { status: 404 });
    posts.push(JSON.parse(String(init?.body)));
    return answers.shift()?.() ?? Response.json({ status: "sent" });
  }));
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  clearSalesCache();
  forgetKeptLists();
  clearArchiveCache();
});
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ""; vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("Quotes: Email selected", () => {
  it("one ticked quote asks and opens as it always has", async () => {
    db.tables = withLines([quote(1), quote(2)]);
    await open(QuotesPage);
    await tick("Q-1");
    await press("Email selected");
    expect(dialog()!.textContent).toContain("Send Q-1 to buyer@alpha.example?");
    expect(posts).toEqual([]);
  });

  it("several of one customer: one e-mail with every PDF, posted only by Send, and then each is recorded as sent", async () => {
    db.tables = withLines([quote(1), quote(2, { valid_until: null, customer: "Alpha Ltd" }), quote(3, { customer: "Beta Ltd" }), quote(4, { status: "rejected" })]);
    await open(QuotesPage);
    await showEverything();
    await tick("Q-1", "Q-2");
    await press("Email selected");
    const send = document.querySelector("[role='dialog']")!;
    expect([...send.querySelectorAll('[data-testid="attached-pdfs"] li')].map((item) => item.textContent)).toEqual(["quote-Q-1.pdf", "quote-Q-2.pdf"]);
    expect(posts).toEqual([]);
    expect(db.updates).toEqual([]);
    expect(saved("q2").valid_until).toBeNull();

    await press("Send");
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ kind: "quote", record_id: "q1", to: ["buyer@alpha.example"], subject: "Quotes Q-1 and Q-2 from Practice Shop" });
    expect(namesOf(posts[0])).toEqual(["quote-Q-1.pdf", "quote-Q-2.pdf"]);
    expect([saved("q1").status, saved("q2").status, saved("q3").status, saved("q4").status]).toEqual(["sent", "sent", "draft", "rejected"]);
    // The single quote's own save: only a draft moves, and one with no date gets the date its PDF showed.
    expect(db.updates).toEqual([
      '["sent_at","status"] where id=q1, status=draft -> 1',
      '["sent_at","status","valid_until"] where id=q2, status=draft, valid_until is null -> 1',
    ]);
    expect(posts[0].text).toContain(`Q-2: £100.00, valid until ${String(saved("q2").valid_until).split("-").reverse().join("/")}`);
  });

  it.each([
    { what: "one quote", ticked: ["Q-1"], send: ["Send"] },
    { what: "several of one customer", ticked: ["Q-1", "Q-2"], send: ["Send"] },
    { what: "several customers", ticked: ["Q-1", "Q-3"], send: ["Send 2 emails"] },
  ])("$what whose issued details can't be read: nothing is e-mailed, opened in the mail app or recorded as sent", async ({ ticked, send }) => {
    db.tables = withLines([quote(1, { status: "sent" }), quote(2, { status: "sent" }), quote(3, { customer: "Beta Ltd", status: "sent" })]);
    db.issuedUnread = true;
    await open(QuotesPage);
    await tick(...ticked);
    await press("Email selected");
    for (const label of ["Yes, send", ...send]) if (button(label) && !button(label)!.disabled) await press(label);
    expect(posts).toEqual([]);
    expect(db.drafts).toEqual([]);
    expect(db.updates).toEqual([]);
    expect([...db.toasts, document.body.textContent].join(" ")).toContain("Couldn't read the company and customer details saved with this quote");
  });

  it("a draft edited while the box was open isn't sent", async () => {
    db.tables = withLines([quote(1), quote(2)]);
    await open(QuotesPage);
    await tick("Q-1", "Q-2");
    await press("Email selected");
    saved("q2").updated_at = "2026-12-20T00:00:00Z";
    await press("Send");
    expect(posts).toEqual([]);
    expect(saved("q1").status).toBe("draft");
  });

  it("several customers: every e-mail is shown first; each gets only its own, and what can't go is named", async () => {
    db.tables = withLines([quote(1), quote(2, { customer: "Beta Ltd", status: "sent" }), quote(3), quote(4, { customer: "Gamma Ltd" }), quote(5, { customer: "Beta Ltd", total_value: 0 }), quote(6, { customer: "Beta Ltd", status: "sent", valid_until: "2020-01-01" })]);
    await open(QuotesPage);
    await showEverything();
    await press("Select all 6 filtered");
    await press("Email selected");
    expect(cards()).toHaveLength(3);
    const leftOut = document.querySelector('[data-testid="bulk-left-out"]')!.textContent;
    expect(leftOut).toContain("Q-5 is £0.00");
    expect(leftOut).toContain("It expired on 01/01/2020. Send it on its own");
    expect(cards()[2].textContent).toContain("No email address on file for Gamma Ltd");
    expect(posts).toEqual([]);
    expect(db.updates).toEqual([]);
    // Each draft was made ready once.
    expect([...db.saves].sort()).toEqual(["q1", "q3", "q4"]);

    await press("Send 2 emails");
    expect(posts.map((post) => [post.to, namesOf(post)])).toEqual([[["buyer@alpha.example"], ["quote-Q-1.pdf", "quote-Q-3.pdf"]], [["buyer@beta.example"], ["quote-Q-2.pdf"]]]);
    expect(posts[1].subject).toBe("Quote Q-2 from Practice Shop");
    expect(["q1", "q3", "q4"].map((id) => saved(id).status)).toEqual(["sent", "sent", "draft"]);
  });

  it("an e-mail that is refused records nothing as sent; one that went but wasn't recorded is named", async () => {
    db.tables = withLines([quote(1), quote(2, { customer: "Beta Ltd" })]);
    db.refuse.add("q2");
    answers = [() => Response.json({ status: "failed", error: "Refused." }, { status: 502 })];
    await open(QuotesPage);
    await tick("Q-1", "Q-2");
    await press("Email selected");
    await press("Send 2 emails");
    expect(cards().map((card) => card.getAttribute("data-status"))).toEqual(["failed", "sent"]);
    expect([saved("q1").status, saved("q2").status]).toEqual(["draft", "draft"]);
    expect(dialog()!.textContent).toMatch(/Q-2/);
    expect(box("Q-2")!.checked).toBe(true);
  });

  it("with no mail provider the mail app opens for one customer, and nothing is recorded until the person says it went", async () => {
    db.connected = false;
    db.tables = withLines([quote(1), quote(2), quote(3, { customer: "Beta Ltd" })]);
    await open(QuotesPage);
    await tick("Q-1", "Q-2");
    await press("Email selected");
    expect(db.drafts).toEqual(["buyer@alpha.example Quotes Q-1 and Q-2 from Practice Shop"]);
    expect(db.updates).toEqual([]);
    await press("Not yet");
    await tick("Q-3");
    await press("Email selected");
    expect(db.toasts.at(-1)).toContain("2 different customers");
    expect(posts).toEqual([]);
  });
});

describe("Quotes: Mark selected as sent", () => {
  it("names the drafts first, e-mails nobody, and moves only those", async () => {
    db.tables = withLines([quote(1), quote(2, { customer: "Beta Ltd", valid_until: null }), quote(3, { status: "sent" }), quote(4, { valid_until: "2020-01-01" })]);
    await open(QuotesPage);
    await showEverything();
    await press("Select all 4 filtered");
    await press("Mark selected as sent");
    expect(dialog()!.textContent).toContain("Mark 2 quotes as sent?");
    expect([...dialog()!.querySelectorAll("ul li")].map((item) => item.querySelector("span")!.textContent)).toEqual(["Q-1", "Q-2"]);
    expect(dialog()!.textContent).toContain("Q-3: It is already marked as sent.");
    expect(dialog()!.textContent).toContain("Q-4: It is only valid until 01/01/2020");
    expect(dialog()!.textContent).toContain("(set now, because it has no date)");
    expect([db.updates, db.saves]).toEqual([[], []]);
    await press("Cancel");
    expect(db.updates).toEqual([]);

    await press("Mark selected as sent");
    await press("Mark 2 as sent");
    expect(["q1", "q2", "q3", "q4"].map((id) => saved(id).status)).toEqual(["sent", "sent", "sent", "draft"]);
    expect(saved("q2").valid_until).toBeTruthy();
    expect(db.toasts).toContain("2 quotes recorded as sent");
    expect(posts).toEqual([]);
    expect([box("Q-1")!.checked, box("Q-2")!.checked, box("Q-3")!.checked]).toEqual([false, false, true]);
  });

  it("one the database doesn't confirm, or whose lines don't add up to its total, is named and stays a draft", async () => {
    db.tables = withLines([quote(1), quote(2), quote(3)]);
    db.tables.quote_line_items[2].unit_price = 5;
    db.refuse.add("q2");
    await open(QuotesPage);
    await press("Select all 3 filtered");
    await press("Mark selected as sent");
    await press("Mark 3 as sent");
    expect(["q1", "q2", "q3"].map((id) => saved(id).status)).toEqual(["sent", "draft", "draft"]);
    const told = db.toasts.find((text) => text.startsWith("These couldn't be marked as sent."))!;
    expect(told).toContain("Q-2 was changed elsewhere");
    expect(told).toContain("Q-3");
  });

  it("a ticked quote the filters hide is left alone", async () => {
    db.tables = withLines([quote(1), quote(2, { customer: "Beta Ltd" })]);
    await open(QuotesPage);
    await press("Select all 2 filtered");
    await press("Archived (0)");
    await press("Mark selected as sent");
    expect(db.toasts.at(-1)).toBe("Tick at least one quote first");
    expect(dialog()).toBeNull();
  });
});

describe("Sales orders", () => {
  it("the Customer and Order date boxes narrow the list and the counts, and untick; Show all looks everywhere", async () => {
    db.tables = { sales_orders: [order(1), order(2), order(3, { customer: "Beta Ltd" }), order(4, { status: "closed", order_date: "2020-09-04", delivery_date: "2020-09-05" })] };
    await open(SalesOrdersPage);
    expect(rowsShown()).toEqual(["PO-1", "PO-2", "PO-3"]);
    expect(document.querySelector("[data-label='Order Date']")!.textContent).toMatch(/^\d\d\/\d\d\/2026(October|November) 2026$/);
    await tick("PO-1", "PO-3");
    await choose("Customer", "alpha ltd");
    expect(rowsShown()).toEqual(["PO-1", "PO-2"]);
    expect(button("Open (2)")).toBeDefined();
    expect(box("PO-1")!.checked).toBe(false);
    await choose("Order date from", "2026-10-01");
    await choose("Order date to", "2026-10-31");
    expect(rowsShown()).toEqual(["PO-2"]);
    await choose("Order date from", "2020-09-01");
    await choose("Order date to", "2020-09-30");
    expect(document.body.textContent).toContain("Nothing for this customer and these dates in what Show and Filters are set to.");
    await press("Show all");
    expect(rowsShown()).toEqual(["PO-4"]);
    await act(async () => { document.querySelector<HTMLButtonElement>('[aria-label="Clear customer and dates"]')!.click(); });
    expect(rowsShown()).toHaveLength(4);
  });

  it("Email selected is only there when the company sends from Tolra; one order opens its own box", async () => {
    db.connected = false;
    db.tables = { sales_orders: [order(1)] };
    await open(SalesOrdersPage);
    expect(button("Email selected")).toBeUndefined();
    expect(button("Download PDFs (.zip)")).toBeDefined();
    expect(button("Print selected PDFs")).toBeUndefined();
    await act(async () => root.unmount());
    db.connected = true;
    clearSalesCache();
    await open(SalesOrdersPage);
    await tick("PO-1");
    await press("Email selected");
    expect(dialog()!.querySelector<HTMLTextAreaElement>("textarea")!.value).toContain("We confirm it as our sales order SO-1");
    expect(posts).toEqual([]);
  });

  it("several of one customer share one e-mail under our numbers; one changed since the list was loaded stops it", async () => {
    db.tables = { sales_orders: [order(1), order(2), order(3, { so_number: null })] };
    await open(SalesOrdersPage);
    await press("Select all 3 filtered");
    await press("Email selected");
    expect(db.toasts).toContain("Left out, with no number of ours yet: PO-3.");
    expect(posts).toEqual([]);
    await press("Send");
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ kind: "sales_order", to: ["buyer@alpha.example"] });
    expect(namesOf(posts[0])).toEqual(["sales-order-SO-2.pdf", "sales-order-SO-1.pdf"]);
    await press("Close");

    db.tables.sales_orders[0].total_value = 999;
    await press("Email selected");
    expect(db.toasts.at(-1)).toContain("SO-1 has changed since this list was loaded. Nothing was sent.");
    expect(posts).toHaveLength(1);
  });

  it("several customers are reviewed first, by the linked customer record; an order edited meanwhile doesn't go", async () => {
    db.tables = { sales_orders: [order(1, { customer_id: "a" }), order(2, { customer: "Beta Ltd" }), order(3, { customer: "Alpha Ltd", customer_id: "a" })] };
    await open(SalesOrdersPage);
    await press("Select all 3 filtered");
    await press("Email selected");
    expect(cards()).toHaveLength(2);
    expect(posts).toEqual([]);
    db.tables.sales_orders[1].updated_at = "2026-12-02T00:00:00Z";
    await press("Send 2 emails");
    expect(posts.map((post) => [post.to, namesOf(post)])).toEqual([[["buyer@alpha.example"], ["sales-order-SO-1.pdf", "sales-order-SO-3.pdf"]]]);
    expect(cards().map((card) => card.getAttribute("data-status"))).toEqual(["sent", "failed"]);
  });
});

describe("Sales orders: what must not go", () => {
  it.each([["the VAT was switched on", { vat_enabled: true, vat_pct: 20 }], ["the delivery date was cleared", { delivery_date: null }]])("%s since the list was loaded: no box opens", async (_label, change) => {
    db.tables = { sales_orders: [order(1), order(2)] };
    await open(SalesOrdersPage);
    Object.assign(db.tables.sales_orders[0], change);
    await press("Select all 2 filtered");
    await press("Email selected");
    expect(db.toasts.at(-1)).toContain("SO-1 has changed since this list was loaded. Nothing was sent.");
    expect(dialog()).toBeNull();
  });

  it("an order whose customer was edited but still links to the old one is left out by name, in one e-mail and in the review", async () => {
    db.tables = { sales_orders: [order(1, { customer_id: "a" }), order(2, { customer: "Beta Ltd", customer_id: "a" }), order(3, { customer_id: "a" }), order(4, { customer: "Beta Ltd", customer_id: "b" })] };
    await open(SalesOrdersPage);
    const words = "It is made out to Beta Ltd but linked to Alpha Ltd.";
    await tick("PO-1", "PO-2", "PO-3");
    await press("Email selected");
    expect(db.toasts.join(" ")).toContain(`Left out. SO-2: ${words}`);
    await press("Send");
    expect(posts.map((post) => namesOf(post).sort())).toEqual([["sales-order-SO-1.pdf", "sales-order-SO-3.pdf"]]);
    await press("Close");

    await tick("PO-4");
    await press("Email selected");
    expect(document.querySelector('[data-testid="bulk-left-out"]')!.textContent).toContain(words);
    await press("Send 2 emails");
    expect(posts.slice(1).flatMap(namesOf)).not.toContain("sales-order-SO-2.pdf");
    expect(posts).toHaveLength(3);
  });
});

describe("Sales orders: a cancelled order", () => {
  const offered = () => [...document.querySelectorAll("button")].map((b) => (b.textContent ?? "").trim());
  const NEVER = ["Despatch", "Convert to Job", "Add customer PO", "Change customer PO", "Send acknowledgement", "Put back to open"];

  it("offers none of the next steps on its row or in its detail", async () => {
    db.tables = { sales_orders: [order(1, { status: "closed" }), order(2, { status: "closed", customer_po: null })] };
    await open(SalesOrdersPage);
    await showEverything();
    expect(rowsShown()).toEqual(expect.arrayContaining(["PO-1", "SO-2"]));
    for (const label of NEVER) expect(offered(), label).not.toContain(label);
    await press("View");
    expect(dialog()!.textContent).toContain("closed");
    for (const label of NEVER) expect(offered(), label).not.toContain(label);
    expect(offered()).toContain("Put back");
  });

  it("cancelled since the list was loaded: one is not e-mailed, and neither are several", async () => {
    db.tables = { sales_orders: [order(1), order(2)] };
    await open(SalesOrdersPage);
    db.tables.sales_orders[0].status = "closed";
    await tick("PO-1");
    await press("Email selected");
    expect(db.toasts.at(-1)).toBe("SO-1: It is cancelled or closed, so there is nothing to acknowledge. Nothing was sent.");
    await tick("PO-2");
    await press("Email selected");
    expect(db.toasts.at(-1)).toBe("SO-1: It is cancelled or closed, so there is nothing to acknowledge. Nothing was sent.");
    expect(dialog()).toBeNull();
    expect(posts).toEqual([]);
  });
});

describe("Sales orders: one acknowledgement", () => {
  const acknowledge = async () => { await press("View"); await press("Send acknowledgement"); };
  const textbox = () => [...document.querySelectorAll<HTMLTextAreaElement>("[role='dialog'] textarea")].at(-1);

  it("an order linked to another customer opens no box and names both; saving its customer from Edit links it to that one, and it then goes there", async () => {
    db.tables = { sales_orders: [order(1, { customer: "Beta Ltd", customer_id: "a" })], customers: [{ id: "a", name: "Alpha Ltd", email: "buyer@alpha.example" }, { id: "b", name: "Beta Ltd", email: "buyer@beta.example" }] };
    await open(SalesOrdersPage);
    await acknowledge();
    expect(db.toasts.at(-1)).toMatch(/^SO-1: It is made out to Beta Ltd but linked to Alpha Ltd\. Correct the customer first: press Edit/);
    expect(textbox()).toBeUndefined();
    await press("Close");
    await press("Edit");
    await press("Save Changes");
    expect(db.tables.sales_orders[0]).toMatchObject({ customer: "Beta Ltd", customer_id: "b" });
    await acknowledge();
    expect(textbox()!.value).toContain("We confirm it as our sales order SO-1");
    await press("Send");
    expect(posts.map((post) => post.to)).toEqual([["buyer@beta.example"]]);
  });

  it("a customer PO added just now isn't taken for a change made by someone else", async () => {
    db.tables = { sales_orders: [order(1, { customer_po: null })], customers: [{ id: "a", name: "Alpha Ltd", email: "buyer@alpha.example" }] };
    await open(SalesOrdersPage);
    await press("Add customer PO");
    await choose("Customer PO", "77-A");
    await press("Save customer PO");
    await acknowledge();
    expect(textbox()!.value).toContain("your order 77-A");
  });

  it("a customer PO corrected just now shows at once, and isn't taken for a change made by someone else", async () => {
    db.tables = { sales_orders: [order(1, { so_number: "PO-1" })], customers: [{ id: "a", name: "Alpha Ltd", email: "buyer@alpha.example" }], delivery_notes: [] };
    await open(SalesOrdersPage);
    await press("View");
    await press("Change customer PO");
    expect(button("Save customer PO")!.disabled).toBe(true); // unchanged
    await choose("The customer's order number", "  ");
    expect(button("Save customer PO")!.disabled).toBe(true);
    expect(document.querySelector('[data-testid="old-po-in-text"]')).toBeNull();
    await choose("The customer's order number", "77-B");
    await press("Save customer PO");
    expect(db.toasts.at(-1)).toBe("Customer PO on this order is now 77-B.");
    expect(document.body.textContent).toContain("Customer PO: 77-B");
    expect(document.body.textContent).not.toContain("PO-1");
    await press("Send acknowledgement");
    expect(textbox()!.value).toContain("your order 77-B");
  });

  it("an order with a job says where the old number may stay in typed text", async () => {
    db.tables = { sales_orders: [order(1, { status: "converted", converted_to_job_id: "j1" })], jobs: [{ id: "j1", job_no: "J-1" }] };
    await open(SalesOrdersPage);
    await showEverything();
    await press("View");
    await press("Change customer PO");
    expect(document.querySelector('[data-testid="old-po-in-text"]')!.textContent).toContain("the job's specification and in lines already on delivery notes or invoices");
  });

  it("Edit corrects the order date and notes; the notes show in the detail and never in the acknowledgement", async () => {
    db.tables = { sales_orders: [order(1, { notes: "Old note" })], customers: [{ id: "a", name: "Alpha Ltd", email: "buyer@alpha.example" }] };
    await open(SalesOrdersPage);
    await press("Edit");
    await press("Save Changes");
    expect(db.tables.sales_orders[0].notes).toBe("Old note");
    await press("Edit");
    const box = [...document.querySelectorAll<HTMLTextAreaElement>("[role='dialog'] textarea")].at(-1)!;
    expect(box.value).toBe("Old note");
    const day = document.querySelector<HTMLInputElement>("[role='dialog'] input[type='date']")!; // the first: Order date
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(day, "2026-11-30"); day.dispatchEvent(new Event("input", { bubbles: true })); });
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box, "Ring before delivery"); box.dispatchEvent(new Event("input", { bubbles: true })); });
    await press("Save Changes");
    expect(db.tables.sales_orders[0]).toMatchObject({ order_date: "2026-11-30", notes: "Ring before delivery" });
    await press("View");
    expect(document.querySelector('[data-testid="so-notes"]')!.textContent).toBe("Notes (staff only): Ring before delivery");
    await press("Send acknowledgement");
    expect(textbox()!.value).toContain("We confirm it as our sales order SO-1");
    expect(textbox()!.value).not.toContain("Ring before delivery");
  });

  it("Edit doesn't save over an order somebody else changed", async () => {
    db.tables = { sales_orders: [order(1)] };
    await open(SalesOrdersPage);
    await press("Edit");
    db.tables.sales_orders[0].notes = "Added by a colleague";
    await press("Save Changes");
    expect(db.toasts.at(-1)).toContain("This order wasn't saved. It may have been changed since you opened it.");
    expect(dialog()).not.toBeNull();
    expect(db.tables.sales_orders[0].notes).toBe("Added by a colleague");
  });

  it("an order changed since the list was loaded opens no box; one changed while the box is open isn't sent", async () => {
    db.tables = { sales_orders: [order(1)], customers: [{ id: "a", name: "Alpha Ltd", email: "buyer@alpha.example" }] };
    await open(SalesOrdersPage);
    db.tables.sales_orders[0].total_value = 999;
    await acknowledge();
    expect(db.toasts.at(-1)).toContain("SO-1 has changed since this list was loaded. Nothing was sent.");
    expect(textbox()).toBeUndefined();
    db.tables.sales_orders[0].total_value = 100;
    await press("Send acknowledgement");
    db.tables.sales_orders[0].updated_at = "2026-12-20T00:00:00Z";
    await press("Send");
    expect(posts).toEqual([]);
  });
});

describe("a link to one sales order (quick search)", () => {
  const openAt = async (id: string) => { window.history.replaceState(null, "", `/sales-orders?order=${id}`); await open(SalesOrdersPage); };

  it("opens that order once the list has loaded, even one the filters don't show, and leaves the address", async () => {
    db.tables = { sales_orders: [order(1), order(2, { status: "closed", order_date: "2020-01-01", delivery_date: "2020-01-02" })] };
    await openAt("so2");
    expect(rowsShown()).toEqual(["PO-1"]);
    expect(dialog()!.textContent).toContain("Sales order detail");
    expect(dialog()!.textContent).toContain("PO-2");
    expect(window.location.search).toBe("");
  });

  it("says so when the order isn't in the list", async () => {
    db.tables = { sales_orders: [order(1)] };
    await openAt("gone");
    expect(dialog()).toBeNull();
    expect(db.toasts).toContain("That sales order isn't in your list any more.");
  });
});

describe("RFQs", () => {
  const rfq = (n: number, customer: string, day: string, status = "new"): Row => ({ id: `r${n}`, customer, email: "", phone: "", description: `Part ${n}`, estimated_value: 0, status, created_at: day });
  const shown = () => [1, 2, 3].filter((n) => document.body.textContent!.includes(`Part ${n}`));

  it("the Customer and Received date boxes narrow the list, on UK days; there are no tick boxes", async () => {
    // Half past eleven at night in UTC on 30 June is already 1 July in the UK.
    db.tables = { rfqs: [rfq(1, "Alpha Ltd", "2026-06-30T23:30:00Z"), rfq(2, "Alpha Ltd", "2026-06-30T12:00:00Z"), rfq(3, "Beta Ltd", "2026-06-30T12:00:00Z")] };
    await open(RfqPage);
    expect(shown()).toEqual([1, 2, 3]);
    expect(document.querySelectorAll("input[type='checkbox']")).toHaveLength(0);
    await choose("Customer", "alpha ltd");
    expect(shown()).toEqual([1, 2]);
    expect(button("Outstanding (2)")).toBeDefined();
    await choose("Received date to", "2026-06-30");
    expect(shown()).toEqual([2]);
    await choose("Received date to", "2020-01-01");
    expect(document.body.textContent).toContain("Nothing for this customer and these dates in what Show and Filters are set to. Choose All in both to look everywhere.");
  });
});
