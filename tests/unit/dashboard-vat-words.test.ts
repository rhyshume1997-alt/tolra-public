// @vitest-environment jsdom
/**
 * BOUNDARY (module 7, Dashboard). Inputs: made-up invoices, credit notes and payments, and the real Dashboard page over a stand-in database.
 * Outputs: pass/fail that every invoice amount on the page says whether VAT is in it, and that a company without VAT is never told it is.
 * Must not change: the figures checked here are worked out by hand from the rows, so a wording change can never hide a changed number.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { buildAttention, type AttentionInput } from "@/lib/attention-items";
import { invoiceVatWords, totalVatWords, VAT_IN_TOTAL } from "@/lib/dashboard-vat-words";
import { clearDashboardCache } from "@/lib/dashboard-cache";
import { toDateInput } from "@/lib/dates";
import { leaksFrom } from "@/lib/overview";
import DashboardPage from "@/app/(dashboard)/dashboard/page";

const h = vi.hoisted(() => ({ role: "admin", registered: true as boolean, tables: {} as Record<string, any[]>, rpc: {} as Record<string, unknown> }));

vi.mock("@/lib/supabase", () => {
  // Builder methods return the builder; a paged read gives its rows on the first page, a head count gives how many there are.
  const from = (table: string) => {
    let offset = 0;
    const rows = () => (h.tables[table] ?? []);
    const builder: any = new Proxy({}, {
      get: (_t, prop) => {
        if (prop === "then") return (resolve: (v: unknown) => void) => resolve({ data: offset === 0 ? rows() : [], count: rows().length, error: null });
        if (prop === "range") return (start: number) => { offset = start; return builder; };
        return () => builder;
      },
    });
    return builder;
  };
  const rpc = (fn: string) => Promise.resolve({ data: h.rpc[fn] ?? [], error: null });
  return { supabase: { from, rpc } };
});
vi.mock("@/lib/use-user", () => ({ useUser: () => ({ profile: { organization_id: `org-${h.registered}`, full_name: "Sam Sample" }, activeRole: h.role, user: { id: "user" }, hasAnyRole: (roles: string[]) => roles.includes(h.role) }) }));
vi.mock("@/lib/use-destinations", () => ({ useCanOpen: () => () => false }));
vi.mock("@/lib/org-settings", async (original) => ({ ...(await original<object>()), useColumnVisibility: () => ({ isVisible: () => true }) }));
vi.mock("@/lib/company", async (original) => ({ ...(await original<object>()), useCompanyProfile: () => ({ profile: { vatRegistered: h.registered, defaultVatRate: 20 }, loading: false }) }));
vi.mock("@/lib/db-features", async (original) => ({ ...(await original<object>()), databaseHas068: async () => true }));
vi.mock("@/components/column-toggle", () => ({ ColumnToggle: () => null }));
vi.mock("@/components/team-week", () => ({ TeamWeek: () => null }));
vi.mock("@/components/time/unrecognised-network-banner", () => ({ UnrecognisedNetworkBanner: () => null }));
vi.mock("@/components/ai-helper/dashboard-link", () => ({ AiHelperDashboardLink: () => null }));

const today = toDateInput(new Date());
const daysAgo = (n: number) => toDateInput(new Date(Date.parse(`${today}T12:00:00Z`) - n * 86_400_000));
const base = { customer: "Sample Works", status: "sent", amount_paid: 0, credited_amount: 0, refunded_amount: 0, payment_unverified: false, carriage: 0, created_at: `${today}T09:00:00Z`, invoice_date: today };

describe("the words themselves", () => {
  it("a total says VAT is in it only where it was charged, and nothing for a company that is not VAT registered", () => {
    expect(totalVatWords(true)).toBe("inc VAT where charged");
    expect(totalVatWords(false)).toBe("");
  });
  it("one invoice goes by its own VAT: charged, switched off, or none recorded", () => {
    expect(invoiceVatWords({ vat: 20, vat_enabled: true })).toBe("inc VAT");
    expect(invoiceVatWords({ vat: "0.01", vat_enabled: true })).toBe("inc VAT");
    expect(invoiceVatWords({ vat: 0, vat_enabled: false })).toBe("no VAT");
    // 0% or exempt lines, an import that gave only a total, or an old row with no VAT figure: neither claim is safe.
    expect(invoiceVatWords({ vat: 0, vat_enabled: true })).toBe("no VAT recorded");
    expect(invoiceVatWords({ vat: null })).toBe("no VAT recorded");
  });
});

describe("the overdue list and the Money late figure", () => {
  const empty: AttentionInput = { quotes: [], rfqs: [], quotedRfqIds: [], purchaseOrders: [], lateJobs: [], finishedJobs: [], invoices: [], deliveryNotes: [] };
  const inv = (id: string, over: Record<string, unknown>) => ({ ...base, id, invoice_ref: id, due_date: "2026-10-10", ...over });
  const overdue = (rows: Record<string, unknown>[]) => buildAttention({ ...empty, invoices: rows }, "admin", "2026-10-15").find((s) => s.id === "invoices-overdue")!;
  it("each overdue invoice says it for its own balance, and the balance is unchanged (part paid and part credited too)", () => {
    const details = Object.fromEntries(overdue([
      inv("a", { total: 120, vat: 20, vat_enabled: true }),
      inv("b", { total: 80, vat: 0, vat_enabled: false }),
      inv("c", { total: 50, vat: 0, vat_enabled: true }),
      inv("d", { total: 240, vat: 40, vat_enabled: true, status: "partial", amount_paid: 100, credited_amount: 60 }),
    ]).items.map((i) => [i.key, i.detail]));
    expect(details).toEqual({
      "io-a": "Sample Works £120 inc VAT (5 days overdue)",
      "io-b": "Sample Works £80 no VAT (5 days overdue)",
      "io-c": "Sample Works £50 no VAT recorded (5 days overdue)",
      "io-d": "Sample Works £80 inc VAT (5 days overdue)",
    });
  });
  it("Money late carries the words only beside an amount, and none when there are none to carry", () => {
    const late = (overdueOwed: number, vatWords?: string) => leaksFrom([overdue([inv("a", { total: 120, vat: 20 })])], { rfqsToQuote: 0, overdueOwed, money: (v) => `£${v}`, vatWords }).find((l) => l.id === "invoices-overdue")!;
    expect(late(120, VAT_IN_TOTAL)).toMatchObject({ extra: "£120", extraNote: "inc VAT where charged" });
    expect(late(0, VAT_IN_TOTAL).extraNote).toBeUndefined();
    expect(late(120, "").extraNote).toBeUndefined();
    expect(late(120).extraNote).toBeUndefined();
  });
});

describe("the real Dashboard page", () => {
  let host: HTMLElement; let root: ReturnType<typeof createRoot>;
  beforeAll(() => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    class Observer { observe() {} unobserve() {} disconnect() {} }
    (globalThis as any).ResizeObserver = Observer;
    (globalThis as any).IntersectionObserver = Observer;
  });
  beforeEach(() => {
    clearDashboardCache();
    h.role = "admin"; h.registered = true;
    h.tables = {
      // Two unpaid invoices: 1,200 (200 VAT) nine days late and 300 with VAT off, not due yet: 1,500 owed, 1,300 invoiced ex VAT.
      invoices: [
        { ...base, id: "i1", invoice_ref: "S-1", job_id: "j1", subtotal: 1000, vat: 200, vat_enabled: true, total: 1200, due_date: daysAgo(9) },
        { ...base, id: "i2", invoice_ref: "S-2", job_id: null, subtotal: 300, vat: 0, vat_enabled: false, total: 300, due_date: daysAgo(-20) },
      ],
      invoice_payments: [{ amount: 600, paid_on: today }],
      machines: [{ id: "m1", name: "Mill", hours_per_day: 8, working_days: [1, 2, 3, 4, 5] }],
      machine_runs: [{ id: "r1", job_id: "j1", machine_id: "m1", started_at: new Date(Date.now() - 20 * 3_600_000).toISOString(), ended_at: new Date(Date.now() - 10 * 3_600_000).toISOString() }],
      overview_owed_snapshots: [{ snapshot_date: daysAgo(2), owed_amount: 1400, late_amount: 0 }, { snapshot_date: daysAgo(1), owed_amount: 1500, late_amount: 1200 }],
    };
    h.rpc = {
      dashboard_open_quotes: { open_count: 2, open_pence: 35000, accepted_count: 1 },
      dashboard_quotes_sent: { count: 2 }, dashboard_quotes_won: { count: 0, undated: 0 },
      dashboard_quote_outcomes: { accepted: 1, sent: 2, expired: 0, rejected: 0, expired_sent: 0 }, dashboard_rfqs_to_quote: { outstanding: 0 },
      dashboard_money_owed: { to_confirm: 0, invoices: 2, owed_pence: 150000, not_due: 30000, late_1_30: 120000, late_31_60: 0, late_60_plus: 0 },
    };
  });
  afterEach(() => { act(() => root?.unmount()); host?.remove(); });
  const mount = async () => {
    host = document.createElement("div"); document.body.append(host); root = createRoot(host);
    await act(async () => { root.render(createElement(DashboardPage)); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
  };
  const text = (el: Element | null | undefined) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
  const byId = (id: string) => text(host.querySelector(`[data-testid="${id}"]`));
  const tile = (label: string) => {
    const heading = [...host.querySelectorAll("[data-kpi-label]")].find((el) => text(el) === label);
    return { value: text(heading?.nextElementSibling), sub: text(heading?.nextElementSibling?.nextElementSibling) };
  };
  const panel = (title: string) => text([...host.querySelectorAll("section")].filter((el) => text(el.querySelector(":scope > header h2")) === title).at(-1));
  const received = () => act(async () => { (host.querySelector('[data-testid="revenue-basis-received"]') as HTMLElement).click(); });

  it("a VAT-registered company: owed and received say VAT is in them where charged, invoiced says ex VAT, and no figure moves", async () => {
    await mount();
    expect(tile("Money owed")).toEqual({ value: "£1,500", sub: "Across 2 invoices, £1,200 overdue, inc VAT where charged" });
    expect(panel("Money owed by age")).toContain("£1,500 inc VAT where charged");
    expect(byId("owed-trend")).toContain("Owed each night inc VAT where charged, 2 nights from");
    expect(byId("leak-invoices-overdue")).toContain("£1,200inc VAT where charged");
    expect(byId("attention-invoices-overdue")).toContain("Sample Works £1,200 inc VAT (9 days overdue)");
    expect(tile("This month, invoiced ex VAT").value).toBe("£1,300");
    expect(byId("revenue-total")).toBe("£1,300 invoiced ex VAT");
    expect(panel("Top customers")).toContain("Invoiced ex VAT in the last 6 months, credit notes taken off.");
    expect(tile("£ per machine hour")).toEqual({ value: "£100", sub: "£1,000 invoiced ex VAT over 10h on 1 job, last 90 days" });
    await received();
    expect(tile("This month, received inc VAT where charged").value).toBe("£600");
    expect(byId("revenue-total")).toBe("£600 received inc VAT where charged");
  });
  it("a company that is not VAT registered: the same figures, and no total claims VAT is in it", async () => {
    h.registered = false;
    h.tables.invoices = h.tables.invoices.map((row) => ({ ...row, subtotal: row.total, vat: 0, vat_enabled: false }));
    await mount();
    expect(tile("Money owed")).toEqual({ value: "£1,500", sub: "Across 2 invoices, £1,200 overdue" });
    expect(byId("attention-invoices-overdue")).toContain("Sample Works £1,200 no VAT (9 days overdue)");
    expect(text(host)).not.toContain("inc VAT");
    await received();
    expect(tile("This month, received").value).toBe("£600");
    expect(byId("revenue-total")).toBe("£600 received");
    expect(text(host)).not.toContain("inc VAT");
  });
  it("the quote figure keeps its wording, and nothing owed carries no VAT words", async () => {
    h.tables = { ...h.tables, invoices: [], invoice_payments: [], overview_owed_snapshots: [] };
    h.rpc.dashboard_money_owed = { to_confirm: 0, invoices: 0, owed_pence: 0, not_due: 0, late_1_30: 0, late_31_60: 0, late_60_plus: 0 };
    await mount();
    expect(tile("Open quotes")).toEqual({ value: "2", sub: "£350 awaiting reply" });
    expect(tile("Money owed")).toEqual({ value: "£0", sub: "Across 0 invoices" });
    expect(text(host)).not.toContain("inc VAT");
  });
  it("the office view shows no invoice money, so it says nothing about VAT", async () => {
    h.role = "office";
    await mount();
    expect(tile("Open quotes").value).toBe("2");
    expect(text(host)).not.toMatch(/inc VAT|ex VAT/);
  });
});
