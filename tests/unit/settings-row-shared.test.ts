// @vitest-environment jsdom
/**
 * BOUNDARY (module 7, Shell): the company's details and its menu and column settings share one read of their row when a page starts (lib/company/settings-row).
 * Proves: one read serves both; the row is used for the settings only when it is the company the server confirms, and for the
 * details only when it is the page's company; a read that failed is made again
 * by each on its own; a forced reload and a read after a reset never join an earlier one; with no page company known both read as before.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  org: "company-a",
  rowOrg: "company-a",
  fail: 0,
  reads: [] as string[],
  gate: null as Promise<void> | null,
}));
vi.mock("@/lib/supabase", () => {
  const read = async (columns: string, named: boolean) => {
    h.reads.push(`${named ? "named:" : ""}${columns}`);
    const org = named ? h.org : h.rowOrg;
    if (h.gate) await h.gate;
    if (h.fail > 0) { h.fail -= 1; return { data: null, error: { message: "timeout" }, status: 0 }; }
    return { data: { organization_id: org, company_profile: { name: org, documentName: org, addressLines: ["1 Street"], vatRegistered: false }, hidden_nav: [org === "company-a" ? "rfq" : "email"], hidden_columns: {} }, error: null, status: 200 };
  };
  return { supabase: { auth: { getUser: async () => ({ data: { user: { id: "person-a" } }, error: null }) }, from: () => ({ select: (columns: string) => ({ maybeSingle: () => read(columns, false), eq: () => ({ maybeSingle: () => read(columns, true) }) }) }) } };
});
vi.mock("@/lib/supabase-business", () => ({ getCurrentOrganizationId: async () => h.org, getCurrentUserAndOrganization: async () => ({ userId: "person-a", organizationId: h.org }) }));

import { CompanyProfileLoadError, getCompanyProfile, loadCompanyProfile, requireCompanyProfile, resetCompanyProfile } from "@/lib/company";
import { getOrgSettingsSnapshot, loadOrgSettings, resetOrgSettings } from "@/lib/org-settings";
import { setPageCompany } from "@/lib/page-company";

const SHARED = "organization_id, company_profile, hidden_nav, hidden_columns";
beforeEach(() => {
  resetCompanyProfile();
  resetOrgSettings();
  window.localStorage.clear();
  setPageCompany("company-a");
  Object.assign(h, { org: "company-a", rowOrg: "company-a", fail: 0, reads: [], gate: null });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("one read of the settings row for a page start", () => {
  it("serves the details and the menu settings together", async () => {
    await Promise.all([loadCompanyProfile(), loadOrgSettings()]);
    expect(h.reads).toEqual([SHARED]);
    expect(getOrgSettingsSnapshot()).toMatchObject({ loaded: true, localOnly: false, hiddenNav: ["rfq"] });
  });

  it("a row of another company than the server confirms is never used for the menu: it is read again by name", async () => {
    h.rowOrg = "company-b";
    await loadOrgSettings();
    expect(h.reads).toEqual([SHARED, "named:hidden_nav, hidden_columns"]);
    expect(getOrgSettingsSnapshot().hiddenNav).toEqual(["rfq"]);
  });

  it.each([["the shared read", 0, false], ["its own read", 1, false], ["a forced reload", 0, true]])("a row of another company than this page's never becomes the company's details (%s), and is not kept as an answer", async (_, fail, force) => {
    Object.assign(h, { rowOrg: "company-b", fail });
    expect(await loadCompanyProfile(force)).toBeNull();
    expect(() => getCompanyProfile()).toThrow();
    await expect(requireCompanyProfile()).rejects.toThrow(CompanyProfileLoadError);
    h.rowOrg = "company-a";
    expect((await requireCompanyProfile()).name).toBe("company-a");
  });

  it("a failed shared read is not an empty answer: each reads for itself", async () => {
    h.fail = 1;
    await Promise.all([loadCompanyProfile(), loadOrgSettings()]);
    expect(h.reads.slice().sort()).toEqual([SHARED, "named:hidden_nav, hidden_columns", "organization_id, company_profile"].sort());
    expect(getOrgSettingsSnapshot()).toMatchObject({ localOnly: false, hiddenNav: ["rfq"] });
  });

  it("only a read still on its way is shared: forced reloads read again, each its own columns", async () => {
    await Promise.all([loadCompanyProfile(), loadOrgSettings()]);
    h.reads = [];
    await Promise.all([loadCompanyProfile(true), loadOrgSettings(true)]);
    expect(h.reads.slice().sort()).toEqual(["named:hidden_nav, hidden_columns", "organization_id, company_profile"]);
  });

  it("after a reset nothing joins a read that began before it", async () => {
    let open!: () => void;
    h.gate = new Promise((resolve) => { open = resolve; });
    const early = loadOrgSettings();
    resetOrgSettings();
    h.gate = null;
    await loadCompanyProfile();
    expect(h.reads).toEqual([SHARED, SHARED]);
    open();
    await early;
    expect(getOrgSettingsSnapshot().loaded).toBe(false);
  });

  it("a full page load, where the company becomes known only while the person is confirmed, still reads the row once", async () => {
    setPageCompany(null);
    const settings = loadOrgSettings();
    setPageCompany("company-a");
    await Promise.all([settings, loadCompanyProfile()]);
    expect(h.reads).toEqual([SHARED]);
    expect(getOrgSettingsSnapshot()).toMatchObject({ loaded: true, localOnly: false, hiddenNav: ["rfq"] });
  });

  it("with no page company known (a page outside the frame) both read as before", async () => {
    setPageCompany(null);
    await Promise.all([loadCompanyProfile(), loadOrgSettings()]);
    expect(h.reads.slice().sort()).toEqual(["named:hidden_nav, hidden_columns", "organization_id, company_profile"]);
  });
});
