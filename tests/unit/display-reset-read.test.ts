// @vitest-environment jsdom
/**
 * BOUNDARY (Settings): the Reset buttons on Settings > Display, with the real page and the real settings store (lib/org-settings); only the database,
 * the person and the other cards are stand-ins.
 * Proves: until the company's settings are read the buttons do nothing, because what shows may be the list kept on this device; a reset clears
 * whatever the saved row holds, in one save, and the audit entry records what that was; the menu and other entries stay as they are.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Columns = Record<string, string[]>;
const h = vi.hoisted(() => ({
  row: { hidden_nav: [] as string[], hidden_columns: {} as Record<string, string[]> },
  /** The page's own read of the settings waits for this; a save reads the row again and does not. */
  gate: null as Promise<void> | null,
  saves: [] as Array<Record<string, unknown>>,
  saveError: null as { code: string; message: string } | null,
  saveStatus: 403,
  audits: [] as Array<{ oldData: unknown; newData: unknown; metadata: unknown }>,
  said: [] as string[],
}));
vi.mock("@/lib/supabase", () => ({
  supabase: {
    auth: { getUser: async () => ({ data: { user: { id: "u1" } } }), getSession: async () => ({ data: { session: { user: { id: "u1" } } } }) },
    from: () => ({
      select: () => {
        const maybeSingle = async () => ({ data: structuredClone({ organization_id: "org-a", ...h.row }), error: null, status: 200 });
        return { maybeSingle, eq: () => ({ maybeSingle }) };
      },
      upsert: async (values: Record<string, unknown>) => {
        h.saves.push(structuredClone(values));
        if (h.saveError) return { error: h.saveError, status: h.saveStatus };
        if (values.hidden_columns) h.row.hidden_columns = structuredClone(values.hidden_columns) as Columns;
        return { error: null, status: 201 };
      },
    }),
  },
}));
vi.mock("@/lib/supabase-business", () => ({
  getCurrentOrganizationId: async () => "org-a",
  getCurrentUserAndOrganization: async () => { if (h.gate) await h.gate; return { userId: "u1", organizationId: "org-a" }; },
}));
vi.mock("sonner", () => ({ toast: { success: (text: string) => h.said.push(text), error: (text: string) => h.said.push(text), message: (text: string) => h.said.push(text) } }));
vi.mock("@/lib/audit", () => ({ auditEvent: async (entry: (typeof h.audits)[number]) => { h.audits.push(entry); return true; } }));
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
vi.mock("@/components/time/clock-in-lock-card", () => ({ ClockInLockCard: none }));
vi.mock("@/lib/use-database-has-075", () => ({ useDatabaseHas075: () => true }));

import SettingsPage from "@/app/(dashboard)/settings/page";
import { orgSettingsStorageKey, resetOrgSettings, resetScreens, showKeptColumns } from "@/lib/org-settings";

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | null = null;
const settle = () => act(async () => { for (let i = 0; i < 30; i += 1) await Promise.resolve(); });
async function draw() {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(createElement(SettingsPage)));
  await settle();
}
const resetAll = () => [...document.querySelectorAll<HTMLButtonElement>("button")].find((el) => el.textContent === "Reset all to default")!;
const resetOf = (label: string) => document.querySelector<HTMLButtonElement>(`[aria-label='Reset ${label} to default']`)!;
const tick = (screen: string, label: string) => [...document.querySelectorAll<HTMLLabelElement>(`[data-testid='display-screen-${screen}'] label`)].find((el) => el.textContent === label)!.querySelector("input")!;
const press = async (el: HTMLElement) => { await act(async () => el.click()); await settle(); };
const keep = (hiddenColumns: Columns) => {
  window.localStorage.setItem(orgSettingsStorageKey("u1", "org-a")!, JSON.stringify({ hiddenNav: [], hiddenColumns }));
  showKeptColumns("u1", "org-a");
};
function slowRead() {
  let open!: () => void;
  h.gate = new Promise((done) => { open = done; });
  return async () => { await act(async () => open()); await settle(); };
}

beforeEach(() => {
  resetOrgSettings();
  window.localStorage.clear();
  Object.assign(h, { row: { hidden_nav: ["rfq"], hidden_columns: {} }, gate: null, saves: [], saveError: null, saveStatus: 403, audits: [], said: [] });
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  document.body.innerHTML = "";
  resetOrgSettings();
  vi.restoreAllMocks();
});

describe("Reset on Settings > Display before the company's settings are read", () => {
  it("does nothing while only the list kept on this device shows, then clears what the row really holds", async () => {
    h.row.hidden_columns = { quotes: ["date", "valid"], customers: ["phone"] };
    keep({ quotes: ["date"] });
    const arrive = slowRead();
    await draw();
    expect(tick("quotes", "Date").checked).toBe(false);
    expect([resetAll().disabled, resetOf("Quotes").disabled]).toEqual([true, true]);
    await press(resetAll());
    await press(resetOf("Quotes"));
    expect([h.saves, h.said, h.audits]).toEqual([[], [], []]);

    await arrive();
    expect([resetAll().disabled, resetOf("Quotes").disabled]).toEqual([false, false]);
    await press(resetOf("Quotes"));
    expect(h.row.hidden_columns).toEqual({ customers: ["phone"] });
    expect(h.audits).toMatchObject([{ oldData: { hiddenColumns: { quotes: ["date", "valid"] } }, newData: { hiddenColumns: { quotes: [] } }, metadata: { reset: "Quotes" } }]);
  });

  it("the store refuses it too, whoever asks", async () => {
    keep({ quotes: ["date"] });
    expect(await resetScreens(["quotes"])).toMatchObject({ dropped: true });
    expect(await resetScreens()).toMatchObject({ dropped: true });
    expect(h.saves).toEqual([]);
  });

  it("after a tick made before the read, a reset still clears everything the row holds and records it", async () => {
    h.row.hidden_columns = { quotes: ["date", "valid"], customers: ["phone"] };
    keep({ quotes: ["date"] });
    slowRead();
    await draw();
    await act(async () => { tick("suppliers", "Notes").click(); });
    // The tick and the reset are both pressed before either is saved.
    await act(async () => { resetAll().click(); });
    await settle();
    expect(h.row.hidden_columns).toEqual({});
    expect(h.audits.at(-1)).toMatchObject({
      oldData: { hiddenColumns: { quotes: ["date", "valid"], customers: ["phone"], suppliers: ["notes"] } },
      newData: { hiddenColumns: { quotes: [], customers: [], suppliers: [] } },
      metadata: { reset: "all" },
    });
  });
});

describe("Reset on Settings > Display once they are read", () => {
  it("all: one save, every screen shown again, the menu and entries of no known screen untouched", async () => {
    h.row.hidden_columns = { quotes: ["date"], customers: ["phone"], other: ["z"] };
    await draw();
    await press(resetAll());
    expect(h.saves).toHaveLength(1);
    expect(h.saves[0]).not.toHaveProperty("hidden_nav");
    expect(h.row).toEqual({ hidden_nav: ["rfq"], hidden_columns: { other: ["z"] } });
    expect(h.said).toEqual(["Display settings saved"]);
    expect([tick("quotes", "Date").checked, tick("customers", "Phone").checked]).toEqual([true, true]);
  });

  it("nothing hidden: nothing is saved, said or recorded", async () => {
    await draw();
    expect(resetOf("Quotes").disabled).toBe(true);
    await press(resetAll());
    expect([h.saves, h.said, h.audits]).toEqual([[], [], []]);
  });

  it("when the save can't reach the server, the reset is kept on this device and recorded with what was cleared here", async () => {
    h.row.hidden_columns = { quotes: ["date"] };
    h.saveError = { code: "", message: "TypeError: Failed to fetch" };
    h.saveStatus = 0;
    await draw();
    await press(resetOf("Quotes"));
    expect(tick("quotes", "Date").checked).toBe(true);
    expect(h.said).toEqual(["Display settings saved in this browser only (Supabase unavailable)."]);
    expect(h.audits).toMatchObject([{ oldData: { hiddenColumns: { quotes: ["date"] } }, newData: { hiddenColumns: { quotes: [] } } }]);
  });

  it("a refused reset is put back and never recorded", async () => {
    h.row.hidden_columns = { quotes: ["date"] };
    h.saveError = { code: "42501", message: "permission denied" };
    await draw();
    await press(resetOf("Quotes"));
    expect(tick("quotes", "Date").checked).toBe(false);
    expect(h.said).toEqual(["You can't change this setting. Nothing was saved."]);
    expect(h.audits).toEqual([]);
  });
});
