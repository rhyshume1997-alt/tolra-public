/**
 * p178 source pins: the SQL is proven locally and rehearsed on the scratch database (supabase/proposals/p178_pricing_costs_support_read_fix.rehearsal.md).
 * Each pin fails if the support exclusion, the guard, the "nothing else changes" promise or the exact p172 restore is edited away.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "../..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");
const SQL = read("supabase/proposals/p178_pricing_costs_support_read_fix.sql");
const ROLLBACK = read("supabase/proposals/p178_pricing_costs_support_read_fix.rollback.sql");
const P172 = read("supabase/proposals/p172_pricing_costing_settings.sql");
const code = (s: string) => s.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
const policyOf = (s: string) => s.slice(s.indexOf("CREATE POLICY"), s.indexOf(";", s.indexOf("CREATE POLICY")) + 1).replace(/\s+/g, " ");
const SUPPORT = "AND (SELECT CASE WHEN auth.uid() IS NULL THEN FALSE ELSE NOT coalesce((public.my_session() ->> 'support')::BOOLEAN, FALSE) END)";

describe("p178 SQL", () => {
  it("recreates the same-named select policy with p172's text plus exactly the p176 support exclusion", () => {
    const p172 = policyOf(P172);
    expect(policyOf(SQL)).toBe(p172.replace(/\)\);$/, `) ${SUPPORT});`));
    expect(policyOf(SQL)).toContain('"company_pricing_costs viewer select" ON public.company_pricing_costs FOR SELECT TO authenticated');
    expect(code(SQL).match(/CREATE POLICY/g)).toHaveLength(1);
  });
  it("guards the installed policy (cmd, roles, permissive, expression) before dropping it, in one transaction, with a self-check", () => {
    expect(code(SQL).trim().startsWith("BEGIN;")).toBe(true);
    expect(code(SQL).trim().endsWith("COMMIT;")).toBe(true);
    expect(SQL.indexOf("p178_guard")).toBeLessThan(SQL.indexOf("DROP POLICY"));
    for (const needle of ["v_cmd IS DISTINCT FROM 'SELECT'", "ARRAY['authenticated']::NAME[]", "'PERMISSIVE'", "nothing was changed", "p178 self-check failed"]) expect(SQL).toContain(needle);
  });
  it("changes nothing else: no table, column, grant, trigger or function statement", () => {
    expect(code(SQL)).not.toMatch(/\b(CREATE|ALTER)\s+(TABLE|FUNCTION|TRIGGER)\b|\bDROP\s+(TABLE|FUNCTION|TRIGGER|COLUMN)\b|\bGRANT\b|\bREVOKE\b|\bINSERT\b|\bUPDATE\b|\bDELETE\b/i);
    expect(code(SQL).match(/DROP POLICY/g)).toHaveLength(1);
    expect(code(SQL)).not.toMatch(/company_pricing_rate_settings|supplier_bought_in_rates|customer_markup_rates/);
  });
});

describe("p178 rollback", () => {
  it("restores p172's exact policy and refuses when the installed policy is neither p178's nor p172's", () => {
    expect(policyOf(ROLLBACK)).toBe(policyOf(P172));
    expect(ROLLBACK).toContain("neither p178''s nor p172''s; nothing was changed");
    expect(ROLLBACK.indexOf("RAISE EXCEPTION 'p178 rollback: the installed")).toBeLessThan(ROLLBACK.indexOf("DROP POLICY"));
    expect(ROLLBACK).toContain("to_regclass('public.company_pricing_costs') IS NULL");
    expect(code(ROLLBACK)).not.toMatch(/\bGRANT\b|\bREVOKE\b|\bALTER\b|DROP\s+(TABLE|FUNCTION)/i);
  });
});
