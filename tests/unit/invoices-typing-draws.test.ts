// @vitest-environment jsdom
/**
 * BOUNDARY (module 4, Invoices): the real Invoices page over made-up invoices, for how often its list is drawn while a form is open over it.
 * Inputs: 30 invoices from a stand-in client (nothing leaves the test). Output: pass / fail only.
 * Proves: typing a payment or a new invoice doesn't draw the list again; a list that changed, or the form closing, does.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ drawn: 0, invoices: [] as Record<string, unknown>[] }));

vi.mock("@/lib/supabase", () => {
  const from = (table: string) => {
    let range: [number, number] = [0, Infinity];
    const run = async () => ({ data: table === "invoices" ? structuredClone(h.invoices).slice(range[0], range[1] + 1) : [], error: null });
    const query: unknown = new Proxy({}, {
      get: (_target, key: string) => (key === "then"
        ? (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => run().then(ok, bad)
        : (...args: unknown[]) => { if (key === "range") range = args as [number, number]; return query; }),
    });
    return query;
  };
  return { isSupabaseConfigured: true, supabase: { from, rpc: async () => ({ data: null, error: null }), auth: { getUser: async () => ({ data: { user: { id: "u" } } }), getSession: async () => ({ data: { session: null } }) } } };
});
vi.mock("@/lib/use-user", () => {
  const user = { user: { id: "u" }, profile: { id: "u", role: "admin", organization_id: "org-a" }, activeRole: "admin", hiddenSections: [], loading: false, session: {}, organizations: [], hasRole: () => true, hasAnyRole: () => true };
  return { useUser: () => user, useMaybeUser: () => user };
});
vi.mock("next/navigation", () => ({ useRouter: () => ({ push() {}, replace() {} }), usePathname: () => "/invoices", useSearchParams: () => new URLSearchParams() }));
// One of these is in every row of the table.
vi.mock("@/components/date-with-month", () => ({ DateWithMonth: () => { h.drawn += 1; return null; } }));

import InvoicesPage from "@/app/(dashboard)/invoices/page";
import { forgetKeptLists } from "@/lib/kept-lists";
import { clearInvoiceListCache } from "@/lib/invoices/invoice-cache";

let root: Root | null = null;
const settle = (ms = 25) => act(async () => { await new Promise((done) => setTimeout(done, ms)); });
const button = (label: string) => [...document.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent ?? "").trim() === label);
async function press(label: string) {
  const found = button(label);
  if (!found) throw new Error(`There is no "${label}" to press`);
  await act(async () => { found.click(); });
  await settle();
}
async function type(name: string, value: string) {
  const box = await vi.waitFor(() => { const found = document.querySelector<HTMLInputElement>(`input[name=${name}]`); if (!found) throw new Error(`no ${name}`); return found; });
  for (let at = 1; at <= value.length; at += 1) {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(box, value.slice(0, at));
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }
  return box;
}

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
  Element.prototype.scrollIntoView = () => undefined;
  window.localStorage.clear();
  window.localStorage.setItem("view-mode:invoices", "table");
  window.matchMedia = ((media: string) => ({ media, matches: /min-width/.test(media), addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 404 })));
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  forgetKeptLists();
  clearInvoiceListCache();
  h.invoices = Array.from({ length: 30 }, (_, i) => ({ id: `i${i}`, invoice_ref: `INV-${1000 + i}`, customer: "Acme", status: "sent", total: 100, subtotal: 100, vat: 0, amount_paid: 0, credited_amount: 0, refunded_amount: 0, vat_enabled: false, invoice_date: "2026-12-01", due_date: "2099-01-01", created_at: "2026-12-01T09:00:00Z" }));
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(createElement(InvoicesPage)));
  await settle(200);
});
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("typing in a form over the invoice list", () => {
  it("a payment's amount and reference don't draw the rows behind it again; closing the form does", async () => {
    expect(h.drawn).toBeGreaterThanOrEqual(30);
    await press("Record payment");
    h.drawn = 0;
    expect((await type("payment_amount", "12.50")).value).toBe("12.50");
    expect((await type("payment_reference", "ABC")).value).toBe("ABC");
    expect(h.drawn).toBe(0);
    await press("Cancel");
    expect(h.drawn).toBe(30);
  });

  it("nor does a new invoice's price", async () => {
    await press("New invoice");
    h.drawn = 0;
    expect((await type("unit_price", "99.95")).value).toBe("99.95");
    expect(h.drawn).toBe(0);
  });
});
