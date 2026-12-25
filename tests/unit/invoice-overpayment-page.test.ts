// @vitest-environment jsdom
/**
 * BOUNDARY (Invoices, payments; p207): the real Invoices page recording more than an invoice owes. Inputs: a pretend database that keeps
 * payments as the two functions do (the functions themselves are proved in tests/db/invoice-overpayment-207.test.ts), can lack p207, change
 * a figure in between, or lose its answer. Outputs: what is asked, what is sent, what is stored and what the person is told.
 * Must not change: nothing above the balance is sent without its own yes; one yes is one payment; without p207 the old refusal, word for word.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;

const h = vi.hoisted(() => {
  type R = Record<string, unknown>;
  const s = {
    invoices: [] as R[],
    payments: [] as R[],
    has207: true,
    /** What happens to the next saved answer: it is lost on the way back, or the request never arrives. */
    lose: null as null | "answer" | "request",
    calls: [] as { name: string; args: R }[],
    /** What the database says each customer's credit is. */
    credit: [] as R[],
    said: { info: [] as string[], error: [] as string[], success: [] as string[] },
    pdfs: [] as R[],
  };
  const money = (n: number) => `£${n.toFixed(2)}`;
  const refuse = (message: string) => ({ data: null, error: { code: "22023", message } });
  const offline = { data: null, error: { code: "", message: "TypeError: Failed to fetch" } };
  function record(name: string, a: R) {
    if (a.p_request_id == null) return refuse("A request id is required.");
    if (s.lose === "request") { s.lose = null; return offline; }
    const inv = s.invoices.find((i) => i.id === a.p_invoice)!;
    const amount = Number(a.p_amount);
    const paid = Number(inv.amount_paid);
    const balance = Number(inv.total) - paid;
    const over = name === "record_invoice_overpayment";
    if (!s.payments.some((p) => p.request_id === a.p_request_id)) {
      if (!over && inv.status === "paid") return refuse(`${inv.invoice_ref} is already paid in full.`);
      if (!over && amount > balance) return refuse(`That is more than the balance due on ${inv.invoice_ref} (${money(balance)} of ${money(Number(inv.total))}): nothing was recorded.`);
      if (over && Number(a.p_credit) !== amount - Math.max(balance, 0)) return refuse(`What ${inv.invoice_ref} owes has changed (now ${money(Math.max(balance, 0))}): nothing was recorded. Close this box, check the invoice and try again.`);
      if (over && Number(a.p_seen_paid) !== paid) return refuse(`${inv.invoice_ref} has had a payment recorded or reversed since this box was opened (${money(paid)} received so far): nothing was recorded. Close this box, check the invoice and try again.`);
      s.payments.push({ id: `p${s.payments.length + 1}`, invoice_id: inv.id, amount, paid_on: a.p_paid_on, method: a.p_method, reference: a.p_reference, request_id: a.p_request_id, source: "recorded" });
      inv.amount_paid = paid + amount;
      if (Number(inv.amount_paid) >= Number(inv.total)) { if (inv.status !== "paid") inv.paid_at = `${a.p_paid_on}T12:00:00Z`; inv.status = "paid"; } else inv.status = "partial";
    }
    if (s.lose === "answer") { s.lose = null; return offline; }
    return { data: { status: inv.status, amount_paid: inv.amount_paid, balance_due: Math.max(0, Number(inv.total) - Number(inv.amount_paid)) }, error: null };
  }
  function from(table: string) {
    const where: [string, unknown][] = [];
    let first = 0;
    let one = false;
    async function run(): Promise<{ data: unknown; error: unknown }> {
      const stored = table === "invoices" ? s.invoices : table === "invoice_payments" ? s.payments : table === "invoice_line_items" ? [{ description: "Bracket", quantity: 1, unit_price: 100, vat_pct: 0, vat_exempt: false }] : [];
      const rows = structuredClone(stored.filter((row) => where.every(([k, v]) => !(k in row) || row[k] === v)));
      return { data: one ? rows[0] ?? null : first === 0 ? rows : [], error: null };
    }
    const query: R = { then: (ok: (a: unknown) => unknown, bad: (e: unknown) => unknown) => run().then(ok, bad) };
    for (const step of ["order", "not", "is", "limit", "neq", "ilike", "select", "in", "gte", "lte", "or"]) query[step] = () => query;
    query.eq = (k: string, v: unknown) => { where.push([k, v]); return query; };
    query.range = (start: number) => { first = start; return query; };
    query.single = query.maybeSingle = () => { one = true; return query; };
    return query;
  }
  async function rpc(name: string, args: R = {}) {
    if (name === "record_invoice_overpayment" || name === "record_invoice_payment") {
      if (args.p_request_id != null) s.calls.push({ name, args });
      if (name === "record_invoice_overpayment" && !s.has207) return { data: null, error: { code: "PGRST202", message: "Could not find the function" } };
      return record(name, args);
    }
    if (name === "customer_credit") return { data: structuredClone(s.credit), error: null };
    if (name === "confirm_invoice_payments") {
      // A flagged invoice's credit counts from the moment its payments are confirmed.
      const inv = s.invoices.find((i) => i.id === args.p_invoice)!;
      inv.payment_unverified = false;
      s.credit = [{ customer: inv.customer, credit: Number(inv.amount_paid) + Number(inv.credited_amount) - Number(inv.total) }];
    }
    return { data: name === "org_members" ? [] : null, error: null };
  }
  const supabase = {
    from,
    rpc: (name: string, args?: R) => {
      const query: R = { then: (ok: (a: unknown) => unknown, bad: (e: unknown) => unknown) => rpc(name, args).then(ok, bad) };
      for (const step of ["order", "limit", "eq", "select"]) query[step] = () => query;
      return query;
    },
    auth: { getUser: async () => ({ data: { user: { id: "u1" } }, error: null }), getSession: async () => ({ data: { session: null } }) },
  };
  const company = { name: "Example Ltd", documentName: "Example Ltd", addressLines: ["1 New Street"], phone: "", fax: "", email: "", website: "", vatNumber: "", vatRegistered: true, defaultVatRate: 20, defaultInvoiceTerms: "30 days", defaultQuoteTerms: "", defaultCustomerMessage: [], defaultInvoiceMessage: [] };
  const user = { user: { id: "u1" }, profile: { id: "u1", organization_id: "org-a", role: "admin" }, loading: false, error: null, activeRole: "admin", organizations: [], hiddenSections: [], session: {}, hasRole: () => true, hasAnyRole: () => true };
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
vi.mock("@/lib/customers", async (original) => ({ ...(await original<object>()), resolveCustomer: async () => null, resolveCustomerAddress: async (name: string) => [name] }));
vi.mock("@react-pdf/renderer", () => ({ Document: "div", Page: "div", View: "div", Text: "span", Image: "img", Font: { register() {}, registerHyphenationCallback() {} }, StyleSheet: { create: (styles: unknown) => styles }, pdf: () => ({ toBlob: async () => new Blob() }) }));
vi.mock("@/components/pdf/InvoicePDF", () => ({ InvoicePDF: () => null }));
vi.mock("@/lib/email/provider-connected", () => ({ useEmailProviderConnected: () => true, emailProviderConnected: async () => true }));
vi.mock("@/lib/audit", () => ({ auditEvent: async () => undefined }));
vi.mock("@/lib/use-company-ui-switch", () => ({ useCompanyUiSwitch: () => false }));
vi.mock("@/lib/db-features", async (original) => ({ ...(await original<object>()), databaseHas124: async () => false }));
vi.mock("@/components/activity-panel", () => ({ ActivityPanel: () => null }));
vi.mock("@/components/credit-notes-panel", () => ({ CreditNotesPanel: () => null }));
vi.mock("@/components/invoice-delivery-notes", () => ({ InvoiceDeliveryNotes: () => null }));
vi.mock("@/components/document-attachments", () => ({ InvoiceDeliveryNoteFiles: () => null, DocumentAttachments: () => null }));
vi.mock("@/components/chase/chase-pause", () => ({ ChasePauseControl: () => null, ChasePausedBadge: () => null, useChasePauses: () => ({ invoices: new Set(), pausedFor: () => false, reload: async () => undefined }) }));
vi.mock("@/components/chase/customer-says-paid", () => ({ CustomerSaysPaid: () => null }));
vi.mock("@/components/invoice-from-delivery-notes", () => ({ InvoiceFromDeliveryNotes: () => null }));
vi.mock("@/components/invoices/invoice-remittance-suggestion", () => ({ InvoiceRemittanceSuggestion: () => null, RemittanceAmountHint: () => null }));
vi.mock("@/components/customer-select", () => ({ CustomerSelect: () => null }));
vi.mock("@/components/job-picker", () => ({ JobPicker: () => null }));

import InvoicesPage from "@/app/(dashboard)/invoices/page";
import { resetDatabaseFeatureCache } from "@/lib/db-features";
import { clearInvoiceListCache } from "@/lib/invoices/invoice-cache";

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
Object.defineProperty(navigator, "locks", { configurable: true, value: { request: async (name: string, a: unknown, b?: unknown) => ((b ?? a) as (lock: unknown) => unknown)({ name }) } });
Object.assign(Element.prototype, { scrollIntoView() {}, hasPointerCapture: () => false });

const invoice = (fields: Row = {}): Row => ({ id: "i1", invoice_ref: "INV-0001", customer: "Acme", status: "sent", total: 100, subtotal: 100, vat: 0, amount_paid: 0, credited_amount: 0, refunded_amount: 0, vat_enabled: false, carriage_vat: false, carriage: 0, invoice_date: "2026-12-01", created_at: "2026-12-01T09:00:00Z", due_date: "2099-12-31", ...fields });
const paid = { status: "paid", amount_paid: 100, paid_at: "2026-12-02T12:00:00Z" };
const OLD_REFUSAL = "That is more than the balance due (£100.00).";
const ASKS = /^That is £50\.00 more than INV-0001 owes \(£100\.00\)\./;

let root: Root | null = null;
const settle = async (rounds = 14) => { for (let i = 0; i < rounds; i += 1) await act(async () => { await new Promise((done) => setTimeout(done, 4)); }); };
async function visit(url = "/invoices") {
  window.history.replaceState(null, "", url);
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(createElement(InvoicesPage)));
  await settle();
}
async function leave() {
  if (root) await act(async () => root!.unmount());
  root = null;
  document.body.innerHTML = "";
}
const reachable = (name: string | RegExp) => [...document.querySelectorAll<HTMLElement>("button")].filter((el) => {
  const label = el.getAttribute("aria-label") ?? el.textContent!.trim();
  return (typeof name === "string" ? label === name : name.test(label)) && !el.closest("[inert], [aria-hidden=true]") && !(el as HTMLButtonElement).disabled;
});
/** One click; `detail` 2 is the second click of a double click. */
async function press(name: string | RegExp, detail = 1) {
  const found = reachable(name);
  const target = found.find((el) => el.closest("form")) ?? found[0]; // the list's row has a "Check and save" too, behind the open box
  if (!target) throw new Error(`Nothing to press: ${name}`);
  await act(async () => { target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail })); });
  await settle();
}
const box = (name: string) => document.querySelector<HTMLInputElement>(`input[name=${name}]`);
async function type(name: string, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(box(name), value);
    box(name)!.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const question = () => document.querySelector("[role=alert][aria-label='More than is owed'] p")?.textContent ?? null;
const problem = () => [...document.querySelectorAll("form [role=alert]:not([aria-label])")].map((el) => el.textContent).join(" | ");
const credit = () => document.querySelector("section[aria-label='Customer credit']")?.textContent ?? "";
const amounts = () => h.s.payments.map((p) => p.amount);
async function ask(amount = "150") {
  await visit();
  await press("Record payment");
  await type("payment_amount", amount);
  await press("Save payment");
}

beforeEach(() => {
  clearInvoiceListCache();
  resetDatabaseFeatureCache();
  window.localStorage.clear();
  Object.assign(h.s, { invoices: [invoice()], payments: [], has207: true, lose: null, calls: [], credit: [], said: { info: [], error: [], success: [] } });
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(async () => { await leave(); vi.restoreAllMocks(); });

describe("customer credit held, above the list", () => {
  it("is read again as soon as an imported invoice's payments are confirmed", async () => {
    h.s.invoices = [invoice({ amount_paid: 100, credited_amount: 20, payment_unverified: true })];
    await visit("/invoices?invoice=i1");
    const held = () => document.querySelector("[data-testid='customer-credit-held']")?.textContent ?? "";
    expect(held()).toBe("");
    await press("Confirm Still Owed");
    await act(async () => {
      const note = document.querySelector<HTMLTextAreaElement>("textarea[name=confirm_note]")!;
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(note, "Checked");
      note.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await press("Confirm payments complete");
    expect(h.s.said.success).toEqual(["INV-0001: payments confirmed, now counted as owed for the balance"]);
    expect(held()).toContain("£20.00");
  });
});

describe("more than the invoice owes", () => {
  it("is asked about, with nothing sent; yes saves one payment and shows the credit at once", async () => {
    await ask();
    expect(question()).toMatch(ASKS);
    expect(document.activeElement?.textContent).toBe("Go back");
    expect(h.s.calls).toEqual([]);
    await press("Yes, record £150.00");
    expect(h.s.calls).toHaveLength(1);
    expect(h.s.calls[0]).toMatchObject({ name: "record_invoice_overpayment", args: { p_invoice: "i1", p_amount: 150, p_credit: 50, p_seen_paid: 0 } });
    expect(amounts()).toEqual([150]);
    expect(h.s.said.success).toEqual(["INV-0001 paid in full - £150.00 received, £50.00 kept as customer credit"]);
    expect(box("payment_amount")).toBeNull();
    expect(credit()).toContain("Customer credit £50.00");
  });

  it("Go back sends nothing and leaves the amount to correct; the right amount is then saved as always, unasked", async () => {
    await ask();
    await press("Go back");
    expect(question()).toBeNull();
    expect(box("payment_amount")!.value).toBe("150");
    await type("payment_amount", "100");
    await press("Save payment");
    expect(h.s.calls.map((c) => c.name)).toEqual(["record_invoice_payment"]);
    expect(h.s.said.success).toEqual([expect.stringMatching(/^INV-0001 paid in full/)]);
    expect(credit()).toBe("");
  });

  it("editing the amount or the date takes the question away, so an old yes can't be pressed", async () => {
    await ask();
    await type("payment_amount", "1500");
    expect(question()).toBeNull();
    expect(reachable(/^Yes, record/)).toHaveLength(0);
    await press("Save payment");
    expect(question()).toMatch(/^That is £1,400\.00 more than/);
    await type("payment_date", "2026-12-03");
    expect(question()).toBeNull();
    expect(h.s.calls).toEqual([]);
  });

  it("the second click of a double click on Save payment is not a yes; a double click on Yes is one payment", async () => {
    await ask();
    await press("Yes, record £150.00", 2);
    expect(h.s.calls).toEqual([]);
    expect(question()).toMatch(ASKS);
    const yes = reachable("Yes, record £150.00")[0];
    await act(async () => { for (const detail of [1, 1, 2]) yes.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail })); });
    await settle();
    expect(amounts()).toEqual([150]);
    expect(h.s.calls).toHaveLength(1);
  });

  it("Enter in the amount box while the question shows saves nothing", async () => {
    await ask();
    await act(async () => { document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    await settle();
    expect(h.s.calls).toEqual([]);
    expect(question()).toMatch(ASKS);
  });
});

describe("without p207", () => {
  it("refuses in the words used before, asks nothing, sends nothing", async () => {
    h.s.has207 = false;
    await ask();
    expect(problem()).toBe(OLD_REFUSAL);
    expect(question()).toBeNull();
    expect(h.s.calls).toEqual([]);
  });
  it("a paid invoice offers nothing new", async () => {
    h.s.invoices = [invoice(paid)];
    h.s.has207 = false;
    await visit("/invoices?invoice=i1");
    expect(document.body.textContent).toContain("Payments");
    expect(reachable("Record extra payment")).toHaveLength(0);
  });
  it("taken away after the question: said as not saved, never as may have been saved", async () => {
    await ask();
    h.s.has207 = false;
    await press("Yes, record £150.00");
    expect(problem()).toMatch(/until the database update is applied\. Nothing was saved\.$/);
    expect(amounts()).toEqual([]);
    expect(reachable("Check and save")).toHaveLength(0);
  });
});

describe("two people, and lost answers", () => {
  it("someone else's payment in between: refused with what is owed now, nothing saved", async () => {
    await ask();
    Object.assign(h.s.invoices[0], { amount_paid: 30, status: "partial" });
    await press("Yes, record £150.00");
    expect(problem()).toMatch(/^What INV-0001 owes has changed \(now £70\.00\): nothing was recorded\./);
    expect(question()).toBeNull();
    expect(amounts()).toEqual([]);
  });

  it("saved but the answer lost: Check and save finds it, and does not save it twice", async () => {
    await ask();
    h.s.lose = "answer";
    await press("Yes, record £150.00");
    expect(amounts()).toEqual([150]);
    expect(question()).toBeNull();
    await press("Check and save");
    expect(amounts()).toEqual([150]);
    expect(h.s.calls).toHaveLength(1);
    expect(h.s.said.success).toEqual(["The payment on INV-0001 had been saved. It is paid, with £50.00 of customer credit"]);
  });

  it("never arrived: Check and save finds nothing, asks again, and yes saves it once", async () => {
    await ask();
    h.s.lose = "request";
    await press("Yes, record £150.00");
    expect(amounts()).toEqual([]);
    await press("Check and save");
    expect(amounts()).toEqual([]);
    expect(question()).toMatch(ASKS);
    await press("Yes, record £150.00");
    expect(amounts()).toEqual([150]);
  });
});

describe("a payment on an invoice that is already paid", () => {
  it("Record extra payment: an empty box, no Pay balance in full, asked, then all of it is credit and the paid date stays", async () => {
    h.s.invoices = [invoice(paid)];
    await visit("/invoices?invoice=i1");
    await press("Record extra payment");
    expect(box("payment_amount")!.value).toBe("");
    expect(reachable("Pay balance in full")).toHaveLength(0);
    await type("payment_amount", "20");
    await press("Save payment");
    expect(question()).toMatch(/^INV-0001 is already paid\./);
    await press("Yes, record £20.00");
    expect(h.s.calls[0]).toMatchObject({ name: "record_invoice_overpayment", args: { p_credit: 20, p_seen_paid: 100 } });
    expect(h.s.said.success).toEqual(["£20.00 recorded on INV-0001 and kept as customer credit"]);
    expect(credit()).toContain("Customer credit £20.00");
    expect(h.s.invoices[0].paid_at).toBe(paid.paid_at);
  });
});
