// Boundary: source pins for proposal p203 (unlink an inbox e-mail). Reads the proposal, its rollback and the release registration only; it runs
// no SQL (tests/db/unlink-inbound-email-203.test.ts proves the behaviour). Must not be loosened to get a change through.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "../..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");
const code = (text: string) => text.split("\n").filter((line) => !line.trim().startsWith("--")).join("\n");
const FILE = "supabase/proposals/p203_unlink_inbound_email";
const sql = read(`${FILE}.sql`);
const back = read(`${FILE}.rollback.sql`);
const fn = sql.slice(sql.indexOf("CREATE OR REPLACE FUNCTION public.unlink_inbound_email("), sql.indexOf("\n$$;"));

describe("p203: unlink an inbox e-mail (proposal only)", () => {
  it("is one transaction with a guard and a self-check, adds one function and writes only the e-mail's link", () => {
    for (const text of [sql, back]) expect([text.match(/^BEGIN;$/gm)?.length, text.match(/^COMMIT;$/gm)?.length]).toEqual([1, 1]);
    expect(sql).toContain("p203 needs 125 applied first; nothing was changed");
    expect(sql).toContain("p203 self-check");
    expect(code(sql).match(/CREATE OR REPLACE FUNCTION/g)).toHaveLength(1);
    expect(code(sql)).not.toMatch(/\b(ALTER|CREATE|DROP) (TABLE|POLICY|TRIGGER)\b/);
    expect(code(sql).match(/\b(UPDATE public|DELETE FROM|INSERT INTO)\b.*$/gm)).toEqual([
      "UPDATE public.inbound_emails SET linked_quote_id = NULL, linked_purchase_order_id = NULL, linked_po_number = NULL, link_status = v_status WHERE id = p_email;",
    ]);
  });
  it("admin or office with the second step, never support; the app's empty question is refused before any read; audited", () => {
    for (const text of ["SECURITY DEFINER", "PERFORM public.assert_privileged_aal();", "public.has_org_role(ARRAY['admin', 'office'])", "HINT = 'support_refused'", "public.section_allowed(", "'UNLINK_INBOUND_EMAIL'", "FOR UPDATE"]) expect(fn).toContain(text);
    expect(fn.indexOf("p_email IS NULL")).toBeLessThan(fn.indexOf("FROM public.inbound_emails"));
    expect(sql).toContain("REVOKE ALL ON FUNCTION public.unlink_inbound_email(UUID, TEXT, UUID) FROM PUBLIC, anon;");
    expect(code(back)).toContain("DROP FUNCTION IF EXISTS public.unlink_inbound_email(UUID, TEXT, UUID);");
  });
  it("is registered as a proposal that is not applied, with its rehearsal record", () => {
    const plan = JSON.parse(read("supabase/release-plan.json")) as { other_proposals: Array<{ source: string; disposition: string }> };
    expect(plan.other_proposals.find((p) => p.source === `${FILE}.sql`)?.disposition).toContain("not applied anywhere hosted");
    expect(plan.other_proposals.find((p) => p.source === `${FILE}.rollback.sql`)?.disposition).toContain("rollback only for p203");
    for (const file of [`${FILE}.sql`, `${FILE}.rollback.sql`]) expect(read("supabase/verify/release_preflight.sql")).toContain(`'${file}'`);
    expect(read(`${FILE}.rehearsal.md`)).toContain("NOT YET REHEARSED");
  });
});
