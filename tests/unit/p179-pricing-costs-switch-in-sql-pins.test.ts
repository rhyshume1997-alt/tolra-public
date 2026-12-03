/**
 * p179 source pins: the SQL is rehearsed on the scratch database (supabase/proposals/p179_pricing_costs_switch_in_sql.rehearsal.md).
 * Each pin fails if the marker check, the guard, the "functions only" promise or the exact p172/p176 restore is edited away.
 * Inputs: the committed SQL files only. Must not change: the marker text (it must equal PRICING_COSTS_ON_MARKER).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PRICING_COSTS_ON_MARKER } from "@/lib/costing/costing-switch";

const root = path.resolve(__dirname, "../..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");
const SQL = read("supabase/proposals/p179_pricing_costs_switch_in_sql.sql");
const ROLLBACK = read("supabase/proposals/p179_pricing_costs_switch_in_sql.rollback.sql");
const P172 = read("supabase/proposals/p172_pricing_costing_settings.sql");
const P176 = read("supabase/proposals/p176_pricing_supplier_customer_rates.sql");
const code = (s: string) => s.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
const bodyOf = (s: string, fn: string) => {
  const m = new RegExp(`FUNCTION public\\.${fn}\\(\\)\\n[\\s\\S]*?AS \\$\\$\\n([\\s\\S]*?)\\n\\$\\$;`).exec(s);
  if (!m) throw new Error(`no ${fn}`);
  return m[1];
};
const CHECK = `  IF NOT coalesce((SELECT '${PRICING_COSTS_ON_MARKER}' = ANY (s.hidden_nav) FROM public.organization_settings s WHERE s.organization_id = v_org), FALSE) THEN
    RAISE EXCEPTION 'Costing is switched off for this company' USING ERRCODE = '42501', HINT = 'switch_off';
  END IF;
  RETURN v_org;`;

describe("p179 SQL", () => {
  it("replaces the two caller functions with the existing body plus exactly the marker check, before RETURN", () => {
    for (const [fn, original] of [["pricing_costs_admin_caller", P172], ["pricing_rates_caller", P176]] as const) {
      const o = bodyOf(original, fn);
      const n = bodyOf(SQL, fn);
      expect(n).toBe(o.replace("  RETURN v_org;", CHECK));
      expect(n.indexOf("Not permitted")).toBeLessThan(n.indexOf("switch_off"));
    }
    expect(code(SQL).match(/CREATE OR REPLACE FUNCTION/g)).toHaveLength(2);
  });
  it("keeps SECURITY DEFINER, the search_path and the revokes (no grant to browser roles)", () => {
    expect(code(SQL).match(/SECURITY DEFINER\nSET search_path = pg_catalog, public/g)).toHaveLength(2);
    expect(code(SQL)).toContain("REVOKE ALL ON FUNCTION public.pricing_costs_admin_caller() FROM PUBLIC, anon, authenticated;");
    expect(code(SQL)).toContain("REVOKE ALL ON FUNCTION public.pricing_rates_caller() FROM PUBLIC, anon, authenticated;");
    expect(code(SQL)).not.toMatch(/\bGRANT\b/);
  });
  it("guards the installed bodies before replacing, in one transaction, with a self-check", () => {
    expect(code(SQL).trim().startsWith("BEGIN;")).toBe(true);
    expect(code(SQL).trim().endsWith("COMMIT;")).toBe(true);
    expect(SQL.indexOf("p179_guard")).toBeLessThan(SQL.indexOf("CREATE OR REPLACE FUNCTION"));
    for (const needle of ["not exactly p172''s body; nothing was changed", "not exactly p176''s body; nothing was changed", "p179 self-check failed"]) expect(SQL).toContain(needle);
  });
  it("changes nothing else: no table, policy, trigger, data or other function", () => {
    expect(code(SQL)).not.toMatch(/\b(CREATE|ALTER)\s+(TABLE|POLICY|TRIGGER)\b|\bDROP\b|\bINSERT\b|\bUPDATE\b|\bDELETE\b|create_/i);
    expect(code(SQL)).not.toMatch(/save_pricing|pricing_costs_overview|set_pricing_profit_viewer/);
  });
});

describe("p179 rollback", () => {
  it("restores the exact p172 and p176 bodies and refuses when a body is neither p179's nor the original", () => {
    expect(bodyOf(ROLLBACK, "pricing_costs_admin_caller")).toBe(bodyOf(P172, "pricing_costs_admin_caller"));
    expect(bodyOf(ROLLBACK, "pricing_rates_caller")).toBe(bodyOf(P176, "pricing_rates_caller"));
    expect(ROLLBACK).toContain("neither p179''s nor p172''s; nothing was changed");
    expect(ROLLBACK).toContain("neither p179''s nor p176''s; nothing was changed");
    expect(ROLLBACK.indexOf("p179_rb_guard")).toBeLessThan(ROLLBACK.indexOf("CREATE OR REPLACE FUNCTION"));
    expect(code(ROLLBACK)).not.toMatch(/\bGRANT\b|\bDROP\b|\bALTER\b/);
  });
});
