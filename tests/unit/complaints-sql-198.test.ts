// Boundary: source pins for proposal p198 (customer complaints and returns). Reads the proposal, its rollback, the rehearsal note and the
// release registration only; it runs no SQL (tests/db/complaints-198.test.ts proves the behaviour on the disposable stack). Must not be loosened
// to get a change through.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "../..");
const read = (f: string) => readFileSync(path.join(root, f), "utf8").replace(/\r\n/g, "\n");
const sql = read("supabase/proposals/p198_complaints.sql");
const back = read("supabase/proposals/p198_complaints.rollback.sql");
const code = (text: string) => text.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
const fn = (name: string) => {
  const start = sql.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
  expect(start, name).toBeGreaterThan(-1);
  return sql.slice(start, sql.indexOf("\n$$;", start));
};

describe("p198: complaints and returns (proposal only)", () => {
  it("is one transaction with a guard and a self-check, and never touches 067's or 117's own objects", () => {
    expect(sql.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(sql.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(sql).toContain("p198 needs 031, 067, 117 and the 033/035/036 helpers applied first; nothing was changed");
    expect(sql).toContain("p198 self-check");
    const body = code(sql);
    for (const name of ["document_attachments rbac select", "document_attachments rbac insert", "document_attachments rbac delete",
      "document-attachments org select", "document-attachments org insert", "document-attachments org delete",
      "document attachments are not deleted while listed"]) {
      expect(body, name).not.toContain(`"${name}"`);
    }
    expect(body).not.toMatch(/CREATE OR REPLACE FUNCTION public\.(report_job_problem|resolve_job_problem|document_attachments_guard|enforce_same_org_parent)\(/);
    expect(body).not.toMatch(/\bDROP (TABLE|COLUMN|FUNCTION)\b/);
    expect(body).not.toMatch(/\b(UPDATE|DELETE FROM|INSERT INTO) public\.(?!complaints\b)/);
  });

  it("the switch is complaints:on, read for the caller's own company, and every browser write checks it", () => {
    const on = fn("complaints_on");
    expect(on).toContain("'complaints:on' = ANY (s.hidden_nav)");
    expect(on).toContain("s.organization_id = public.current_user_organization_id()");
    expect(on).toContain("coalesce(");
    const guard = fn("complaints_guard");
    expect(guard).toContain("IF current_user IN ('anon', 'authenticated') AND NOT public.complaints_on() THEN");
    expect(guard).toContain("HINT = 'switch_off'");
    expect(fn("raise_complaint_ncr")).toContain("IF NOT public.complaints_on() THEN");
    expect(sql).toMatch(/"document_attachments complaint insert"[\s\S]*?\(SELECT public\.complaints_on\(\)\)\);/);
    expect(sql).toMatch(/"document-attachments complaints insert"[\s\S]*?public\.complaints_on\(\)/);
  });

  it("admin and office of the company only; nobody deletes a complaint; the grants are narrow", () => {
    for (const policy of ["complaints rbac select", "complaints rbac insert", "complaints rbac update"]) {
      const at = sql.indexOf(`CREATE POLICY "${policy}"`);
      expect(at, policy).toBeGreaterThan(-1);
      const text = sql.slice(at, sql.indexOf(";", at));
      expect(text, policy).toContain("organization_id = (SELECT public.current_user_organization_id())");
      expect(text, policy).toContain("has_org_role(ARRAY['admin', 'office'])");
    }
    expect(code(sql)).not.toMatch(/CREATE POLICY "complaints[^"]*" ON public\.complaints FOR (DELETE|ALL)/);
    expect(sql).toContain("REVOKE ALL ON public.complaints FROM PUBLIC, anon, authenticated;");
    expect(sql).toContain("GRANT SELECT, INSERT, UPDATE ON public.complaints TO authenticated;");
    expect(sql).toContain("REVOKE ALL ON FUNCTION public.raise_complaint_ncr(UUID, UUID) FROM PUBLIC, anon;");
    expect(sql).toContain("GRANT EXECUTE ON FUNCTION public.raise_complaint_ncr(UUID, UUID) TO authenticated;");
    expect(sql).toContain("REVOKE ALL ON FUNCTION public.complaints_guard() FROM PUBLIC, anon, authenticated;");
  });

  it("every link is same-company, and the row is audited, read-only for support and second-step for admins", () => {
    for (const [table, column] of [["customers", "customer_id"], ["jobs", "job_id"], ["invoices", "invoice_id"], ["job_problems", "ncr_problem_id"], ["inbound_emails", "source_email_id"]]) {
      expect(sql).toContain(`CREATE TRIGGER zz_same_org_${column} BEFORE INSERT OR UPDATE ON public.complaints\n  FOR EACH ROW EXECUTE FUNCTION public.enforce_same_org_parent('${table}', '${column}');`);
    }
    expect(sql).toContain("FOR EACH ROW EXECUTE FUNCTION public.enforce_same_org_parent('complaints', 'complaint_id');");
    expect(sql).toContain("CREATE TRIGGER audit_complaints_changes AFTER INSERT OR UPDATE OR DELETE ON public.complaints");
    expect(sql).toContain("CREATE TRIGGER support_read_only BEFORE INSERT OR UPDATE OR DELETE ON public.complaints");
    expect(sql).toContain("CREATE TRIGGER admin_mfa BEFORE INSERT OR UPDATE OR DELETE ON public.complaints");
    expect(sql).toContain("CREATE UNIQUE INDEX IF NOT EXISTS uq_complaints_source_email ON public.complaints (source_email_id) WHERE source_email_id IS NOT NULL;");
  });

  it("Raise NCR goes through 117's report_job_problem as a quality Problem on the complaint's job and links it back", () => {
    const raise = fn("raise_complaint_ncr");
    expect(raise).toContain("SECURITY INVOKER");
    expect(raise).toContain("SET search_path = pg_catalog, public");
    expect(raise).toContain("c.organization_id = v_org FOR UPDATE");
    expect(raise.indexOf("IF v_c.ncr_problem_id IS NOT NULL THEN")).toBeLessThan(raise.indexOf("public.report_job_problem("));
    expect(raise).toContain("public.report_job_problem(v_c.job_id, 'quality', left(");
    expect(raise).toContain(", 500), p_request_id)");
    expect(raise).toContain("SET ncr_problem_id = v_problem");
    // An AI or the browser never sets the NCR's reason or job: both come from the stored complaint.
    expect(raise.match(/report_job_problem\(/g)).toHaveLength(1);
  });

  it("complaint files: a third parent with its own folder; exactly one parent", () => {
    expect(sql).toContain("CHECK (num_nonnulls(delivery_note_id, purchase_order_id, complaint_id) = 1)");
    expect(sql).toContain("starts_with(storage_path, organization_id::TEXT || '/complaints/' || complaint_id::TEXT || '/')");
    expect(sql).toContain("(storage.foldername(name))[2] = 'complaints'");
  });

  it("the rollback removes exactly what p198 adds and restores 067's constraints", () => {
    expect(back.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(back.match(/^COMMIT;$/gm)).toHaveLength(1);
    for (const name of ["document-attachments complaints select", "document-attachments complaints insert", "document-attachments complaints delete",
      "document_attachments complaint select", "document_attachments complaint insert", "document_attachments complaint delete"]) {
      expect(back).toContain(`DROP POLICY IF EXISTS "${name}"`);
    }
    expect(back).toContain("DROP FUNCTION IF EXISTS public.raise_complaint_ncr(UUID, UUID);");
    expect(back).toContain("DROP TABLE IF EXISTS public.complaints;");
    expect(back).toContain("DROP FUNCTION IF EXISTS public.complaints_on();");
    expect(back).toContain("CHECK ((delivery_note_id IS NULL) <> (purchase_order_id IS NULL))");
    expect(code(back)).not.toMatch(/job_problems|inbound_emails|"document_attachments rbac|"document-attachments org/);
    expect(back).toContain("p198 rollback self-check");
  });

  it("is registered in the release plan and preflight as a proposal not applied anywhere, with a rehearsal note", () => {
    const plan = JSON.parse(read("supabase/release-plan.json")) as { other_proposals: Array<{ source: string; disposition: string }> };
    const forward = plan.other_proposals.find((p) => p.source === "supabase/proposals/p198_complaints.sql");
    expect(forward?.disposition).toMatch(/not applied anywhere hosted/);
    expect(plan.other_proposals.some((p) => p.source === "supabase/proposals/p198_complaints.rollback.sql")).toBe(true);
    const preflight = read("supabase/verify/release_preflight.sql");
    expect(preflight).toContain("'supabase/proposals/p198_complaints.sql'");
    expect(preflight).toContain("'supabase/proposals/p198_complaints.rollback.sql'");
    expect(read("supabase/proposals/p198_complaints.rehearsal.md")).toContain("NOT YET REHEARSED");
  });
});
