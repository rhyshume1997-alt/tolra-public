/**
 * p181 source pins: the SQL is rehearsed on the scratch database (supabase/proposals/p181_iso_documents_support_read_fix.rehearsal.md).
 * Each pin fails if the support exclusion, the guard, the "nothing else changes" promise or the exact p175 restore is edited away.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "../..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");
const SQL = read("supabase/proposals/p181_iso_documents_support_read_fix.sql");
const ROLLBACK = read("supabase/proposals/p181_iso_documents_support_read_fix.rollback.sql");
const P175 = read("supabase/proposals/p175_iso_editable_documents.sql");
const code = (s: string) => s.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
const policyOf = (s: string) => s.slice(s.indexOf("CREATE POLICY"), s.indexOf(";", s.indexOf("CREATE POLICY")) + 1).replace(/\s+/g, " ");
const SUPPORT = "AND (SELECT CASE WHEN auth.uid() IS NULL THEN FALSE ELSE NOT coalesce((public.my_session() ->> 'support')::BOOLEAN, FALSE) END)";

describe("p181 SQL", () => {
  it("recreates the same-named select policy with p175's text plus exactly the p178 support exclusion", () => {
    const p175 = policyOf(P175);
    expect(policyOf(SQL)).toBe(p175.replace(/\)\);$/, `) ${SUPPORT});`));
    expect(policyOf(SQL)).toContain('"iso_document_versions admin select" ON public.iso_document_versions FOR SELECT TO authenticated');
    expect(code(SQL).match(/CREATE POLICY/g)).toHaveLength(1);
  });
  it("guards the installed policy (cmd, roles, permissive, expression) before dropping it, in one transaction, with a self-check", () => {
    expect(code(SQL).trim().startsWith("BEGIN;")).toBe(true);
    expect(code(SQL).trim().endsWith("COMMIT;")).toBe(true);
    expect(SQL.indexOf("p181_guard")).toBeLessThan(SQL.indexOf("DROP POLICY"));
    for (const needle of ["v_cmd IS DISTINCT FROM 'SELECT'", "ARRAY['authenticated']::NAME[]", "'PERMISSIVE'", "nothing was changed", "p181 self-check failed", "ACCESS EXCLUSIVE"]) expect(SQL).toContain(needle);
  });
  it("changes nothing else: no table, column, grant, trigger or function statement", () => {
    expect(code(SQL)).not.toMatch(/\b(CREATE|ALTER)\s+(TABLE|FUNCTION|TRIGGER)\b|\bDROP\s+(TABLE|FUNCTION|TRIGGER|COLUMN)\b|\bGRANT\b|\bREVOKE\b|\bINSERT\b|\bUPDATE\b|\bDELETE\b/i);
    expect(code(SQL).match(/DROP POLICY/g)).toHaveLength(1);
  });
});

describe("p181 rollback", () => {
  it("restores p175's exact policy and refuses when the installed policy is neither p181's nor p175's", () => {
    expect(policyOf(ROLLBACK)).toBe(policyOf(P175));
    expect(ROLLBACK).toContain("neither p181''s nor p175''s; nothing was changed");
    expect(ROLLBACK.indexOf("RAISE EXCEPTION 'p181 rollback: the installed")).toBeLessThan(ROLLBACK.indexOf("DROP POLICY"));
    expect(ROLLBACK).toContain("to_regclass('public.iso_document_versions') IS NULL");
    expect(code(ROLLBACK)).not.toMatch(/\bGRANT\b|\bREVOKE\b|\bALTER\b|DROP\s+(TABLE|FUNCTION)/i);
  });
});
