/**
 * Pricing and profit, stage A2: source pins for the guards that no runtime test here can reach (p176 is rehearsed on the scratch database only, see
 * supabase/proposals/p176_pricing_supplier_customer_rates.rehearsal.md; the screens are proven in a browser by tests/e2e/settings-pricing-rates.spec.ts).
 * Each pin fails if the guard is edited away.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "../..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");
const SQL = read("supabase/proposals/p176_pricing_supplier_customer_rates.sql");
const ROLLBACK = read("supabase/proposals/p176_pricing_supplier_customer_rates.rollback.sql");
const TABLES = ["company_pricing_rate_settings", "supplier_bought_in_rates", "customer_markup_rates"];

describe("p176 SQL guards", () => {
  it("three new tables, row security on, no write grant, one select policy each for the designated person only", () => {
    for (const t of TABLES) {
      expect(SQL).toMatch(new RegExp(`CREATE TABLE public\\.${t}\\b`));
      expect(SQL).toContain(`ALTER TABLE public.${t} ENABLE ROW LEVEL SECURITY;`);
      expect(SQL).toContain(`REVOKE ALL ON public.${t} FROM PUBLIC, anon, authenticated;`);
      expect(SQL).toContain(`GRANT SELECT ON public.${t} TO authenticated;`);
    }
    expect(SQL).not.toMatch(/GRANT (INSERT|UPDATE|DELETE|ALL|TRUNCATE)[^;]*(company_pricing_rate_settings|supplier_bought_in_rates|customer_markup_rates)/i);
    expect(SQL.match(/CREATE POLICY/g)).toHaveLength(3);
    const policies = SQL.slice(SQL.indexOf("CREATE POLICY"), SQL.indexOf("-- ---- 3."));
    expect((policies.match(/organization_id = \(SELECT public\.current_user_organization_id\(\)\)/g) ?? []).length).toBe(3);
    expect((policies.match(/c\.profit_viewer_id = \(SELECT auth\.uid\(\)\)/g) ?? []).length).toBe(3);
    expect((policies.match(/\(SELECT public\.has_org_role\(ARRAY\['admin'\]\)\)/g) ?? []).length).toBe(3);
    expect((policies.match(/my_session\(\) ->> 'support'/g) ?? []).length).toBe(3);
  });
  it("rates live in new tables: no column is added to suppliers or customers", () => {
    expect(SQL).not.toMatch(/ALTER TABLE public\.(suppliers|customers)/i);
    expect(SQL).toMatch(/supplier_id\s+UUID PRIMARY KEY REFERENCES public\.suppliers\(id\) ON DELETE CASCADE/);
    expect(SQL).toMatch(/customer_id\s+UUID PRIMARY KEY REFERENCES public\.customers\(id\) ON DELETE CASCADE/);
  });
  it("ranges: bought-in 0..200, markup 15..200, no numeric default", () => {
    expect(SQL).toContain("bought_in_pct BETWEEN 0 AND 200");
    expect(SQL).toContain("markup_pct      NUMERIC(5,2) NOT NULL CONSTRAINT customer_markup_rates_pct CHECK (markup_pct BETWEEN 15 AND 200)");
    expect(SQL).toContain("The markup must be from 15 to 200 percent");
    const tables = SQL.slice(SQL.indexOf("-- ---- 1."), SQL.indexOf("-- ---- 2."));
    expect(tables.match(/DEFAULT/g)).toHaveLength(4); // the version counter and three updated_at: nothing numeric a person enters
    expect(tables).not.toMatch(/(pct|NUMERIC\(5,2\))[^,\n]*DEFAULT/);
  });
  it("the caller guard: second step, session, admin, not support, not read-only, AND must be the designated viewer", () => {
    const guard = SQL.slice(SQL.indexOf("CREATE FUNCTION public.pricing_rates_caller"), SQL.indexOf("-- ---- 4."));
    for (const needle of ["assert_privileged_aal()", "auth.uid() IS NULL", "has_org_role(ARRAY['admin'])", "'support'", "'read_only'", "c.profit_viewer_id = auth.uid()", "ERRCODE = '42501'"]) expect(guard).toContain(needle);
    expect(SQL).toContain("REVOKE ALL ON FUNCTION public.pricing_rates_caller() FROM PUBLIC, anon, authenticated;");
  });
  it("definer functions with a fixed search_path; save is for authenticated only, the trigger function for nobody", () => {
    expect((SQL.match(/^SECURITY DEFINER$/gm) ?? []).length).toBe(3);
    expect((SQL.match(/^SET search_path = pg_catalog, public$/gm) ?? []).length).toBe(3);
    expect(SQL).toContain("REVOKE ALL ON FUNCTION public.save_pricing_rates(JSONB, INTEGER) FROM PUBLIC, anon;");
    expect(SQL).toContain("GRANT EXECUTE ON FUNCTION public.save_pricing_rates(JSONB, INTEGER) TO authenticated;");
    expect(SQL).toContain("REVOKE ALL ON FUNCTION public.pricing_rates_clear_on_redesignation() FROM PUBLIC, anon, authenticated;");
  });
  it("save checks the version, the company of each supplier and customer, duplicates and unknown keys", () => {
    const save = SQL.slice(SQL.indexOf("CREATE FUNCTION public.save_pricing_rates"), SQL.indexOf("-- ---- 5."));
    for (const needle of ["stale_version", "s.organization_id = v_org", "c.organization_id = v_org", "v_id = ANY (v_seen)", "NOT IN ('fallbackBoughtInPct', 'suppliers', 'customers')", "NOT (v_e ? 'pct')", "pg_advisory_xact_lock", "> 500"]) expect(save).toContain(needle);
  });
  it("audit rows hold the action, counts and version only: no percent, id or name", () => {
    const audits = SQL.match(/INSERT INTO security_audit\.audit_log[\s\S]*?\);/g) ?? [];
    expect(audits).toHaveLength(2);
    for (const a of audits) {
      expect(a).not.toMatch(/v_pct|v_fb\b|v_id|bought_in_pct|markup_pct|fallback_bought_in_pct|\bname\b|p_values/);
      expect(a).toMatch(/jsonb_build_object\('(version|suppliers_cleared)'/);
    }
    expect(audits[0]).toContain("'suppliers_touched', v_n_sup");
    expect(audits[1]).toContain("'suppliers_cleared', v_sup");
  });
  it("re-designation clears the rates in the same transaction, on update of the designee and on a new designation row, and changes nothing else of p172", () => {
    expect(SQL).toMatch(/CREATE TRIGGER pricing_rates_clear_on_redesignation\s+AFTER UPDATE OF profit_viewer_id ON public\.company_pricing_costs\s+FOR EACH ROW WHEN \(OLD\.profit_viewer_id IS DISTINCT FROM NEW\.profit_viewer_id\)/);
    expect(SQL).toMatch(/CREATE TRIGGER pricing_rates_clear_on_designation_insert\s+AFTER INSERT ON public\.company_pricing_costs/);
    for (const t of TABLES) expect(SQL).toMatch(new RegExp(`DELETE FROM public\\.${t} WHERE organization_id = v_org`));
    expect(SQL).not.toMatch(/ALTER TABLE public\.company_pricing_costs|DROP (FUNCTION|POLICY|TABLE)|CREATE OR REPLACE FUNCTION public\.(save_pricing_costs|set_pricing_profit_viewer|pricing_costs_)/);
  });
  it("applies only after p172", () => {
    expect(SQL).toContain("p176 needs p172");
  });
  it("rollback refuses while a rate exists (checked table by table, safe to run twice) and drops only its own objects", () => {
    expect(ROLLBACK).toContain("supplier bought-in rates exist");
    expect(ROLLBACK).toContain("customer markups exist");
    expect(ROLLBACK).toContain("a company-wide bought-in percent exists");
    expect(ROLLBACK).not.toMatch(/IS NOT NULL AND EXISTS/);
    expect(ROLLBACK).toContain("DROP TRIGGER IF EXISTS pricing_rates_clear_on_redesignation ON public.company_pricing_costs");
    expect(ROLLBACK).toContain("DROP TRIGGER IF EXISTS pricing_rates_clear_on_designation_insert ON public.company_pricing_costs");
    expect((ROLLBACK.match(/^DROP (FUNCTION|TABLE)/gm) ?? []).length).toBe(6);
    expect(ROLLBACK).not.toMatch(/DELETE FROM|TRUNCATE|DROP TABLE IF EXISTS public\.company_pricing_costs/);
  });
  it("is registered in the release plan and the preflight, both as proposals (not release input)", () => {
    const plan = read("supabase/release-plan.json");
    const pre = read("supabase/verify/release_preflight.sql");
    for (const f of ["p176_pricing_supplier_customer_rates.sql", "p176_pricing_supplier_customer_rates.rollback.sql"]) {
      expect(plan).toContain(`supabase/proposals/${f}`);
      expect(pre).toContain(`supabase/proposals/${f}`);
    }
    expect(plan).toMatch(/p176_pricing_supplier_customer_rates\.rollback\.sql",\s*"disposition": "rollback only for p176; never forward release input/);
  });
});

describe("the app guards", () => {
  const CARD = read("components/costing/pricing-costs-card.tsx");
  const PANEL = read("components/costing/pricing-costs-panel.tsx");
  const RATES = read("components/costing/pricing-rates-panel.tsx");
  const STORE = read("lib/costing/pricing-rates-store.ts");
  it("the editors are mounted only inside the Costing panel for the confirmed designated person, and only when the switch is on", () => {
    expect(CARD).toContain("{on && confirmedOn ? <PricingCostsPanel");
    expect(PANEL).toContain("{showFigures && state.stored ? ratesSlot : null}");
  });
  it("the Settings page is untouched by this stage", () => {
    const page = read("app/(dashboard)/settings/page.tsx");
    expect(page).toContain('const PricingCostsCard = dynamic(() => import("@/components/costing/pricing-costs-card").then(module => module.PricingCostsCard), { ssr: false });');
    expect(page.match(/<PricingCostsCard/g)).toHaveLength(1);
    expect(page.match(/PricingCostsCard/g)).toHaveLength(3);
    expect(page).not.toMatch(/PricingRates/);
  });
  it("only the store talks to the database: the p176 tables, the existing lists read-only, and the one function", () => {
    expect(RATES).not.toMatch(/supabase|fetch\(|\.rpc\(|\.from\(/);
    expect(STORE).not.toMatch(/service_role|fetch\(|\/api\/|\.(insert|update|upsert|delete)\(/);
    expect(STORE.match(/\.rpc\("([a-z_]+)"/g)).toEqual(['.rpc("save_pricing_rates"']);
    expect(STORE).toMatch(/\.from\("company_pricing_rate_settings"\)\.select/);
    expect(STORE).toContain("client.from(kind).select(\"id, name\")");
  });
  it("no figure leaves the screen, and a typo never reads as 'not available'", () => {
    for (const src of [RATES, STORE, read("lib/costing/pricing-rates.ts")]) expect(src).not.toMatch(/console\.|localStorage|sessionStorage|toast\(|toast\./);
    expect(STORE).not.toMatch(/42703|PGRST204/);
  });
  it("every box starts from the saved value and carries an Enter hint; markup range is shown", () => {
    expect(RATES).toContain('placeholder="Enter percent"');
    expect(RATES).toContain('placeholder="Enter bought-in %"');
    expect(RATES).toContain('placeholder="Enter markup %"');
    expect(RATES).toContain("Showing the first");
  });
});
