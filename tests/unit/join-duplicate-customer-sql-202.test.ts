// Boundary: source pins for proposal p202 (join two customer records of one name). Reads the proposal, its rollback and the release registration
// only; it runs no SQL (tests/db/join-duplicate-customer-202.test.ts proves the behaviour). Must not be loosened to get a change through.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "../..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");
const code = (text: string) => text.split("\n").filter((line) => !line.trim().startsWith("--")).join("\n");
const FILE = "supabase/proposals/p202_join_duplicate_customer";
const sql = read(`${FILE}.sql`);
const back = read(`${FILE}.rollback.sql`);
const guard = (text: string) => text.match(/FUNCTION public\.customers_in_use_guard\(\)[\s\S]*?AS \$function\$([\s\S]*?)\$function\$/)![1];
const hash = (text: string) => createHash("md5").update(text.replace(/\s/g, "")).digest("hex");
const LINE = "OR (TG_OP = 'UPDATE' AND current_setting('quoteflow.customer_join', TRUE) = OLD.id::TEXT)";
const join = sql.slice(sql.indexOf("CREATE OR REPLACE FUNCTION public.join_duplicate_customer("), sql.indexOf("\n$$;"));

describe("p202: join two customer records (proposal only)", () => {
  it("is one transaction with a guard and a self-check, and changes no table, policy or document", () => {
    for (const text of [sql, back]) expect([text.match(/^BEGIN;$/gm)?.length, text.match(/^COMMIT;$/gm)?.length]).toEqual([1, 1]);
    expect(sql).toContain("applied first; nothing was changed");
    expect(sql).toContain("p202 self-check");
    expect(code(sql)).not.toMatch(/\b(ALTER|CREATE|DROP) (TABLE|POLICY|TRIGGER)\b/);
    expect(code(sql)).not.toMatch(/(UPDATE|DELETE FROM|INSERT INTO) public\.(quotes|jobs|invoices|credit_notes|rfqs|import_source_rows)\b/);
  });
  it("adds one line to the in-use guard and nothing else; the rollback puts the old one back; both know both bodies", () => {
    expect(guard(sql).split(LINE)).toHaveLength(2);
    expect(guard(sql).replace(LINE, "").replace(/\s/g, "")).toBe(guard(back).replace(/\s/g, ""));
    expect(hash(guard(back))).toBe("f0eacba59c9e666f82083ff030cc966c");
    for (const text of [sql, back]) for (const body of [guard(sql), guard(back)]) expect(text).toContain(`'${hash(body)}'`);
  });
  it("opens the guard for the one rename only", () => {
    const rename = join.indexOf("SET name = v_name");
    const open = join.indexOf("set_config('quoteflow.customer_join', p_duplicate::TEXT, TRUE)");
    const close = join.indexOf("set_config('quoteflow.customer_join', '', TRUE)");
    expect(open).toBeGreaterThan(-1);
    expect(open).toBeLessThan(rename);
    expect(rename).toBeLessThan(close);
    expect(join.slice(open, close).match(/\b(UPDATE|DELETE|INSERT)\b/g)).toEqual(["UPDATE"]);
  });
  it("is the admin's alone, with the second step and a reason, never support, and is audited; the app's empty question is refused before any read", () => {
    for (const text of ["SECURITY DEFINER", "PERFORM public.assert_privileged_aal();", "public.has_org_role(ARRAY['admin'])", "public.section_allowed('customers')", "HINT = 'support_refused'", "'JOIN_CUSTOMERS'", "NOT BETWEEN 3 AND 300"]) expect(join).toContain(text);
    expect(join.indexOf("p_keep IS NULL")).toBeLessThan(join.indexOf("FROM public.customers"));
    expect(sql).toContain("REVOKE ALL ON FUNCTION public.join_duplicate_customer(UUID, UUID, TEXT) FROM PUBLIC, anon;");
    expect(back).toContain("DROP FUNCTION IF EXISTS public.join_duplicate_customer(UUID, UUID, TEXT);");
  });
  it("always takes the e-mail address off the retired record, and keeps it in the audit entry", () => {
    expect(join).toContain("SET name = v_name, email = NULL WHERE id = p_duplicate");
    expect(join).toMatch(/IF btrim\(v_dup\.email\) <> '' THEN\s+v_cleared := v_dup\.email;/);
    expect(join).toContain("'email_cleared', v_cleared");
    expect(back).toContain("email_cleared; this file puts none back");
  });
  it("is registered as a proposal that is not applied, with its rehearsal record", () => {
    const plan = JSON.parse(read("supabase/release-plan.json")) as { other_proposals: Array<{ source: string; disposition: string }> };
    expect(plan.other_proposals.find((p) => p.source === `${FILE}.sql`)?.disposition).toContain("not applied anywhere hosted");
    expect(plan.other_proposals.find((p) => p.source === `${FILE}.rollback.sql`)?.disposition).toContain("rollback only for p202");
    for (const file of [`${FILE}.sql`, `${FILE}.rollback.sql`]) expect(read("supabase/verify/release_preflight.sql")).toContain(`'${file}'`);
    expect(read(`${FILE}.rehearsal.md`)).toContain("NOT YET REHEARSED");
  });
});
