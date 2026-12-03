/**
 * p182 source pins: the SQL is rehearsed on the scratch database (supabase/proposals/p182_iso_documents_switch_in_sql.rehearsal.md).
 * Each pin fails if the marker check, the guard, the "function only" promise or the exact p175 restore is edited away.
 * Inputs: the committed SQL files only. Must not change: the marker text (it must equal ISO_TEMPLATES_ON_MARKER).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ISO_TEMPLATES_ON_MARKER } from "@/lib/iso/iso-switch";

const root = path.resolve(__dirname, "../..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");
const SQL = read("supabase/proposals/p182_iso_documents_switch_in_sql.sql");
const ROLLBACK = read("supabase/proposals/p182_iso_documents_switch_in_sql.rollback.sql");
const P175 = read("supabase/proposals/p175_iso_editable_documents.sql");
const code = (s: string) => s.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
const bodyOf = (s: string, fn: string) => {
  const m = new RegExp(`FUNCTION public\\.${fn}\\(\\)\\n[\\s\\S]*?AS \\$\\$\\n([\\s\\S]*?)\\n\\$\\$;`).exec(s);
  if (!m) throw new Error(`no ${fn}`);
  return m[1];
};
const CHECK = `  IF NOT coalesce((SELECT '${ISO_TEMPLATES_ON_MARKER}' = ANY (s.hidden_nav) FROM public.organization_settings s WHERE s.organization_id = v_org), FALSE) THEN
    RAISE EXCEPTION 'ISO documents are switched off for this company' USING ERRCODE = '42501', HINT = 'switch_off';
  END IF;
  RETURN v_org;`;

describe("p182 SQL", () => {
  it("replaces the caller with p175's body plus exactly the marker check, after the permission checks and before RETURN", () => {
    const o = bodyOf(P175, "iso_document_caller");
    const n = bodyOf(SQL, "iso_document_caller");
    expect(n).toBe(o.replace("  RETURN v_org;", CHECK));
    expect(n.indexOf("Not permitted")).toBeLessThan(n.indexOf("switch_off"));
    expect(code(SQL).match(/CREATE OR REPLACE FUNCTION/g)).toHaveLength(1);
  });
  it("keeps SECURITY DEFINER, the search_path and the revoke (no grant to browser roles)", () => {
    expect(code(SQL).match(/SECURITY DEFINER\nSET search_path = pg_catalog, public/g)).toHaveLength(1);
    expect(code(SQL)).toContain("REVOKE ALL ON FUNCTION public.iso_document_caller() FROM PUBLIC, anon, authenticated;");
    expect(code(SQL)).not.toMatch(/\bGRANT\b/);
  });
  it("guards the installed body before replacing, in one transaction, with a self-check", () => {
    expect(code(SQL).trim().startsWith("BEGIN;")).toBe(true);
    expect(code(SQL).trim().endsWith("COMMIT;")).toBe(true);
    expect(SQL.indexOf("p182_guard")).toBeLessThan(SQL.indexOf("CREATE OR REPLACE FUNCTION"));
    for (const needle of ["not exactly p175''s body; nothing was changed", "p182 self-check failed"]) expect(SQL).toContain(needle);
  });
  it("changes nothing else: no table, policy, trigger, data or other function", () => {
    expect(code(SQL)).not.toMatch(/\b(CREATE|ALTER)\s+(TABLE|POLICY|TRIGGER)\b|\bDROP\b|\bINSERT\b|\bUPDATE\b|\bDELETE\b/i);
    expect(code(SQL)).not.toMatch(/save_iso_document|approve_iso_document/);
  });
});

describe("p182 rollback", () => {
  it("restores the exact p175 body and refuses when the body is neither p182's nor p175's", () => {
    expect(bodyOf(ROLLBACK, "iso_document_caller")).toBe(bodyOf(P175, "iso_document_caller"));
    expect(ROLLBACK).toContain("neither p182''s nor p175''s; nothing was changed");
    expect(ROLLBACK.indexOf("p182_rb_guard")).toBeLessThan(ROLLBACK.indexOf("CREATE OR REPLACE FUNCTION"));
    expect(code(ROLLBACK)).not.toMatch(/\bGRANT\b|\bDROP\b|\bALTER\b/);
  });
});
