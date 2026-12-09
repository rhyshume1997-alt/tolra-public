// Settings wiring audit (agent A): company-level money / document settings that had no direct save -> reload -> behaviour test.
// Round-trip of the stored company_profile (VAT registered / default rate / terms / login style / working hours) through
// storedProfile -> parseCompanyProfile (what Settings saves and what every screen reads), the VAT behaviour it controls, the
// admin-only database guards for the company settings row, and source pins for the archive, auto-convert and sign-off settings.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { JNR_PROFILE, parseCompanyProfile, storedProfile, type CompanyProfile } from "@/lib/company";
import { companyVat, toVatChoice } from "@/lib/vat";

const read = (file: string) => readFileSync(path.resolve(__dirname, "../..", file), "utf8");
const base: CompanyProfile = { ...JNR_PROFILE, vatRegistered: true, vatNumber: "GB123456789", defaultVatRate: 20 };

function roundTrip(change: Partial<CompanyProfile>): CompanyProfile {
  const saved = JSON.parse(JSON.stringify(storedProfile({ ...base, ...change })));
  const loaded = parseCompanyProfile(saved);
  if (!loaded) throw new Error("profile did not reload as complete");
  return loaded;
}

describe("company profile: save -> reload keeps each money and document setting", () => {
  it("default VAT rate 20 / 5 / 0 and the VAT-registered switch", () => {
    expect(roundTrip({ defaultVatRate: 5 }).defaultVatRate).toBe(5);
    expect(roundTrip({ defaultVatRate: 0 }).defaultVatRate).toBe(0);
    expect(roundTrip({ vatRegistered: false, vatNumber: "" }).vatRegistered).toBe(false);
    expect(roundTrip({ vatRegistered: true }).vatRegistered).toBe(true);
  });
  it("invoice and quote terms, messages, login style, credits-in-balance", () => {
    const loaded = roundTrip({ defaultInvoiceTerms: "14 days", defaultQuoteTerms: "Valid for 7 days", defaultCustomerMessage: ["Thanks"], defaultInvoiceMessage: ["Pay in 14 days"], loginStyle: "dark", showCreditsInBalance: true });
    expect(loaded).toMatchObject({ defaultInvoiceTerms: "14 days", defaultQuoteTerms: "Valid for 7 days", defaultCustomerMessage: ["Thanks"], defaultInvoiceMessage: ["Pay in 14 days"], loginStyle: "dark", showCreditsInBalance: true });
  });
  it("garbage in the stored row falls back to safe defaults (never NaN VAT, never an unknown login style)", () => {
    const stored = { ...JSON.parse(JSON.stringify(storedProfile(base))), defaultVatRate: "twenty", loginStyle: "neon" };
    expect(parseCompanyProfile(stored)).toMatchObject({ defaultVatRate: 20, loginStyle: "light" });
    expect(parseCompanyProfile({ ...stored, defaultVatRate: 101 })?.defaultVatRate).toBe(20);
    expect(parseCompanyProfile({ ...stored, defaultVatRate: -1 })?.defaultVatRate).toBe(20);
  });
  it("a VAT-registered company without a VAT number does not reload as complete (so it can't be saved half-done)", () => {
    expect(parseCompanyProfile(JSON.parse(JSON.stringify(storedProfile({ ...base, vatNumber: "" }))))).toBeNull();
    expect(parseCompanyProfile(JSON.parse(JSON.stringify(storedProfile({ ...base, vatNumber: "", vatRegistered: false }))))).not.toBeNull();
  });
  it("the resolved logo image is never stored", () => {
    const saved = storedProfile({ ...base, logoSrc: "data:image/png;base64,AAAA", logoUrl: "https://x/y.png" } as CompanyProfile) as Record<string, unknown>;
    expect(saved).not.toHaveProperty("logoSrc");
    expect(saved).not.toHaveProperty("logoUrl");
  });
});

describe("VAT behaviour controlled by the setting (enabled vs disabled)", () => {
  it("registered: documents start at the saved rate; not registered: no document gets VAT", () => {
    expect(companyVat({ vatRegistered: true, defaultVatRate: 5 })).toMatchObject({ registered: true, standardRate: 5, defaultChoice: "5" });
    expect(companyVat({ vatRegistered: true, defaultVatRate: 0 })).toMatchObject({ registered: true, defaultChoice: "0" });
    expect(companyVat({ vatRegistered: false, defaultVatRate: 20 }).registered).toBe(false);
  });
  it("no profile yet: registered at 20 (the loading default), a stored rate outside 20/5/0 starts lines at 20", () => {
    expect(companyVat(null)).toMatchObject({ registered: true, standardRate: 20, defaultChoice: "20" });
    expect(toVatChoice(12.5, false, "20")).toBe("20");
  });
});

describe("the company settings row is admin-only in the database (migration 004/006/058/102 guard), per company", () => {
  const guard = read("supabase/migrations/102_security_guards.sql");
  it("hidden_nav (all markers), company_profile, auto-convert and archive months refuse anyone but an admin", () => {
    expect(guard).toContain("Only admins can change hidden menu items");
    expect(guard).toContain("Only admins can change the company profile");
    expect(guard).toContain("Only admins can change whether sales orders become jobs automatically");
    expect(guard).toContain("Only admins can change when finished records move to Archived");
    expect(guard).toMatch(/NOT public\.has_org_role\(ARRAY\['admin'\]\)/);
  });
  it("one row per company: organization_id is the key every save upserts on", () => {
    for (const file of ["lib/company.ts", "lib/org-settings.ts", "lib/document-templates/document-template-store.ts", "lib/worksheet-builder/store.ts", "app/(dashboard)/settings/page.tsx"]) {
      expect(read(file)).toMatch(/organization_settings/);
    }
    expect(read("lib/company.ts")).toContain('{ onConflict: "organization_id" }');
    expect(read("app/(dashboard)/settings/page.tsx")).toContain('{ onConflict: "organization_id" }');
  });
});

describe("archive / auto-convert / customer sign-off settings (source pins)", () => {
  const page = read("app/(dashboard)/settings/page.tsx");
  it("archive months: saved with the company's id, read back by the screens that apply the rule", () => {
    expect(page).toContain("archive_after_months: value, updated_at");
    expect(read("lib/archive.ts")).toContain('.select("archive_after_months")');
    expect(read("lib/quote-list-load.ts")).toContain('.select("archive_after_months")');
    expect(read("supabase/migrations/028_record_archive.sql")).toContain("archive_after_months INTEGER NOT NULL DEFAULT 12");
  });
  it("auto-convert is on unless the stored value is exactly false, and saves only through the admin RPC", () => {
    expect(page).toContain("auto_convert_sales_orders?: boolean } | null)?.auto_convert_sales_orders !== false");
    expect(page).toContain('supabase.rpc("set_auto_convert_sales_orders", { p_on: next })');
    expect(read("supabase/migrations/068_quote_versions.sql")).toContain("coalesce((SELECT s.auto_convert_sales_orders FROM public.organization_settings s WHERE s.organization_id = v_org), TRUE)");
  });
  it("customer sign-off is off unless the stored value is exactly true, and saves only through the admin RPC", () => {
    expect(page).toContain("customer_signoff_enabled?: boolean } | null)?.customer_signoff_enabled === true");
    expect(page).toContain('supabase.rpc("set_customer_signoff_enabled", { p_on: next })');
    expect(read("lib/job-signoff.ts")).toContain("customer_signoff_enabled === true");
  });
});
