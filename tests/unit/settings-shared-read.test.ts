// @vitest-environment jsdom
/**
 * BOUNDARY (Settings): the cards that share one read of the company's settings row (lib/settings/record-rules), and the clock-in lock card's reads.
 * Proves: three cards make one read; a value that could not be read can't be changed or saved, and Retry reads it again; a database without one of
 * the columns still answers for the others; nobody joins another company's read, and another company's row
 * is never used; the lock card asks for everything at once, one failure leaves
 * out only its own line, and an answer from before a change never replaces the newer one.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;
const h = vi.hoisted(() => ({
  row: null as Record<string, unknown> | null,
  fails: false,
  missingColumn: null as string | null,
  reads: [] as string[],
  saves: [] as Array<Record<string, unknown>>,
  gate: null as Promise<void> | null,
  /** The lock card's reads, by name, each answered by the test. */
  asked: {} as Record<string, Array<{ ok: (value: unknown) => void; no: () => void }>>,
}));
vi.mock("@/lib/supabase", () => ({
  supabase: {
    from: () => ({
      select: (columns: string) => ({
        maybeSingle: async () => {
          if (columns === "*" || columns.includes("archive_after_months")) h.reads.push(columns);
          const row = h.row;
          if (h.gate) await h.gate;
          if (h.fails) return { data: null, error: { code: "57014", message: "timeout" } };
          if (h.missingColumn && columns.includes(h.missingColumn)) return { data: null, error: { code: "42703", message: `column organization_settings.${h.missingColumn} does not exist` } };
          return { data: row, error: null };
        },
      }),
      upsert: async (values: Record<string, unknown>) => { h.saves.push(values); return { error: null }; },
    }),
  },
}));
vi.mock("sonner", () => ({ toast: Object.assign(() => undefined, { success() {}, error() {}, message() {} }) }));
vi.mock("@/lib/audit", () => ({ auditEvent: async () => undefined }));
vi.mock("@/lib/supabase-business", () => ({ getCurrentOrganizationId: async () => "org-a" }));
vi.mock("@/lib/use-user", () => ({ useUser: () => ({ profile: { id: "u1", organization_id: "org-a", role: "admin" }, organizations: [], activeRole: "admin", hasAnyRole: () => true, hasRole: () => true, loading: false }) }));
vi.mock("@/components/role-gate", () => ({ RoleGate: ({ children }: { children: unknown }) => children }));
vi.mock("@/components/settings/settings-redesign", () => ({ SettingsRedesign: ({ panels }: { panels: unknown }) => panels }));
const none = vi.hoisted(() => () => null);
vi.mock("@/components/document-templates/document-designs-section", () => ({ DocumentDesignsSection: none }));
vi.mock("@/components/jobs/jobs-reports-settings-card", () => ({ JobsReportsSettingsCard: none }));
vi.mock("@/components/integrations/inbox-flow-card", () => ({ InboxFlowCard: none }));
vi.mock("@/components/supplier-side/supplier-side-settings-card", () => ({ SupplierSideSettingsCard: none }));
vi.mock("@/components/iso/iso-switch-card", () => ({ IsoSwitchCard: none }));
vi.mock("@/components/complaints/complaints-card", () => ({ ComplaintsCard: none }));
vi.mock("@/components/costing/costing-rates-card", () => ({ CostingRatesCard: none }));
vi.mock("@/components/costing/book-from-costing-card", () => ({ BookFromCostingCard: none }));
vi.mock("@/components/costing/pricing-costs-card", () => ({ PricingCostsCard: none }));
vi.mock("@/components/ai-helper/settings-card", () => ({ AiHelperSettingsCard: none }));
vi.mock("@/components/print-layout-settings-card", () => ({ PrintLayoutCard: none }));
vi.mock("@/components/settings/lower-cards", () => ({ WorksheetBuilderCard: none, EmailSchedulesCard: none, EmailTemplatesCard: none }));
vi.mock("@/components/time/time-settings-card", () => ({ TimeSettingsCard: none }));
vi.mock("@/lib/use-database-has-075", () => ({ useDatabaseHas075: () => true }));
const ask = vi.hoisted(() => (name: string) => () => new Promise((ok, no) => { (h.asked[name] ??= []).push({ ok, no: () => no(new Error("timeout")) }); }));
vi.mock("@/lib/clock-in-lock", async (original) => ({ ...(await original<object>()), databaseHas114: async () => true, loadClockInLock: ask("lock"), loadOffSiteAllowed: ask("offSite"), lockClockIn: async () => undefined, unlockClockIn: async () => undefined }));
vi.mock("@/lib/site-network", async (original) => ({ ...(await original<object>()), loadSiteNetworks: ask("networks"), myRequestNetwork: ask("here") }));
vi.mock("@/lib/company-people", async (original) => ({ ...(await original<object>()), loadCompanyPeople: ask("people") }));

import SettingsPage from "@/app/(dashboard)/settings/page";
import { ClockInLockCard } from "@/components/time/clock-in-lock-card";
import { forgetKeptLists } from "@/lib/kept-lists";
import { setPageCompany } from "@/lib/page-company";
import { readRecordRules } from "@/lib/settings/record-rules";

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | null = null;
const settle = () => act(async () => { for (let i = 0; i < 12; i += 1) await Promise.resolve(); });
async function draw(part: Parameters<typeof createElement>[0]) {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(createElement(part)));
  await settle();
}
const button = (name: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find((el) => el.textContent === name)!;
const months = () => document.querySelector<HTMLInputElement>("[aria-label='Archive after months']")!;
const press = async (name: string) => { await act(async () => button(name).click()); await settle(); };

beforeEach(() => {
  Object.assign(h, { row: { organization_id: "org-a", archive_after_months: 6, auto_convert_sales_orders: false, customer_signoff_enabled: true }, fails: false, missingColumn: null, reads: [], saves: [], gate: null, asked: {} });
  setPageCompany("org-a");
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

const switchState = (label: string) => document.querySelector(`[aria-label='${label}']`)?.getAttribute("aria-checked") ?? null;

describe("Archive, Quote to job and Customer sign-off", () => {
  it("make one read between them and show what is stored", async () => {
    await draw(SettingsPage);
    expect(h.reads).toHaveLength(1);
    expect(months().value).toBe("6");
    expect(switchState("Make the job automatically")).toBe("false");
    expect(switchState("Customer sign-off on jobs")).toBe("true");
  });

  it("a company with nothing saved yet has the usual values", async () => {
    h.row = null;
    await draw(SettingsPage);
    expect(months().value).toBe("12");
    expect(switchState("Make the job automatically")).toBe("true");
    expect(switchState("Customer sign-off on jobs")).toBe("false");
  });

  it("a read that failed offers nothing to save; Retry reads again, and then it saves what was read", async () => {
    h.fails = true;
    await draw(SettingsPage);
    expect(months()).toMatchObject({ value: "", disabled: true });
    expect(button("Save archive setting").disabled).toBe(true);
    await press("Save archive setting");
    expect(h.saves).toEqual([]);
    expect(document.querySelectorAll("[role=switch][aria-label='Make the job automatically'], [role=switch][aria-label='Customer sign-off on jobs']")).toHaveLength(0);
    h.fails = false;
    await press("Retry");
    expect(months()).toMatchObject({ value: "6", disabled: false });
    await press("Save archive setting");
    expect(h.saves).toMatchObject([{ organization_id: "org-a", archive_after_months: 6 }]);
  });

  it("while it is being read nothing can be saved either", async () => {
    let open!: () => void;
    h.gate = new Promise((done) => { open = done; });
    await draw(SettingsPage);
    expect(button("Save archive setting").disabled).toBe(true);
    await act(async () => open());
    await settle();
    expect(button("Save archive setting").disabled).toBe(false);
  });

  it("on a database without one of the columns the others still show, and that card is unavailable", async () => {
    h.missingColumn = "customer_signoff_enabled";
    h.row = { organization_id: "org-a", archive_after_months: 6, auto_convert_sales_orders: false };
    await draw(SettingsPage);
    expect(months().value).toBe("6");
    expect(switchState("Make the job automatically")).toBe("false");
    expect(switchState("Customer sign-off on jobs")).toBeNull();
  });
});

describe("the shared read", () => {
  it("is shared only while it is on its way, and never with another company", async () => {
    let open!: () => void;
    h.gate = new Promise((done) => { open = done; });
    const first = readRecordRules();
    expect(readRecordRules()).toBe(first);
    setPageCompany("org-b");
    h.row = { organization_id: "org-b", archive_after_months: 24 };
    const theirs = readRecordRules();
    open();
    expect((await first)!.row!.archive_after_months).toBe(6);
    expect((await theirs)!.row!.archive_after_months).toBe(24);
    h.gate = null;
    await readRecordRules();
    expect(h.reads).toHaveLength(3);
  });

  it("a row of the company another tab has switched to is not this page's: no card shows it or offers to save it", async () => {
    h.row = { organization_id: "org-b", archive_after_months: 24, auto_convert_sales_orders: false, customer_signoff_enabled: true };
    expect(await readRecordRules()).toBeNull();
    await draw(SettingsPage);
    expect(months()).toMatchObject({ value: "", disabled: true });
    expect(button("Save archive setting").disabled).toBe(true);
    expect([switchState("Make the job automatically"), switchState("Customer sign-off on jobs")]).toEqual([null, null]);
  });

  it("after the kept lists are forgotten nobody joins a read that began before", async () => {
    h.gate = new Promise(() => undefined);
    void readRecordRules();
    forgetKeptLists();
    h.gate = null;
    expect((await readRecordRules())!.row!.archive_after_months).toBe(6);
    expect(h.reads).toHaveLength(2);
  });
});

describe("the clock-in network lock card", () => {
  const LOCK = { network: "203.0.113.0/24", locked_at: "2026-12-01T09:00:00Z", locked_by: "u1" };
  const answer = async (name: string, value: unknown, at = 0) => { await act(async () => h.asked[name][at].ok(value)); await settle(); };
  const text = () => document.body.textContent!;

  it("asks for everything at once, and a lookup that fails leaves out only its own line", async () => {
    await draw(ClockInLockCard);
    expect(Object.fromEntries(Object.entries(h.asked).map(([name, asked]) => [name, asked.length]))).toEqual({ lock: 1, here: 1, networks: 1, offSite: 1, people: 1 });
    await act(async () => h.asked.offSite[0].no());
    await answer("lock", LOCK);
    await answer("people", { u1: "Sam Example" });
    expect(text()).toContain("by Sam Example");
    expect(text()).not.toContain("can clock in off site.");
    expect(document.querySelector("[data-testid=clock-in-lock-here]")).toBeNull();
    await answer("here", { ip: "198.51.100.7", network: "198.51.100.7/32", private: false } satisfies Row);
    expect(document.querySelector("[data-testid=clock-in-lock-here]")).toBeNull(); // not until the saved networks are known too
    await answer("networks", { networks: [{ network: "198.51.100.0/24" }] });
    expect(text()).toContain("clock-ins from here go in.");
  });

  it("a lock that couldn't be read says so and offers neither Lock nor Unlock", async () => {
    await draw(ClockInLockCard);
    await act(async () => h.asked.lock[0].no());
    await settle();
    expect(text()).toContain("Couldn't load the clock-in lock.");
    expect(document.querySelector("[data-testid=clock-in-lock-button], [data-testid=clock-in-lock-unlock]")).toBeNull();
  });

  it("an answer asked for before a change never replaces the newer one", async () => {
    await draw(ClockInLockCard);
    await answer("lock", LOCK);
    await press("Unlock");
    await act(async () => [...document.querySelectorAll<HTMLButtonElement>("[role=dialog] button, [role=alertdialog] button")].find((el) => el.textContent === "Unlock")!.click());
    await settle();
    expect(h.asked.lock).toHaveLength(2);
    await answer("offSite", new Set(["a"]), 1);
    await answer("offSite", new Set(["a", "b", "c"]), 0);
    await answer("lock", null, 1);
    expect(text()).toContain("Unlocked: clock-in works from any network.");
    expect(text()).toContain("1 person can clock in off site.");
  });
});
