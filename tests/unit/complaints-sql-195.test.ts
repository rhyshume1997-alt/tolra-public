// Boundary: source pins for proposal p195 (customer complaints): the table, the forward-only guard, the role and switch checks, that no existing
// table is written (the NCR goes through the existing report_job_problem), that nothing is sent or credited, the rollback and the registration.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "../..");
const read = (f: string) => readFileSync(path.join(root, f), "utf8");
const code = (text: string) => text.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
const body = code(read("supabase/proposals/p195_complaints.sql"));
const back = code(read("supabase/proposals/p195_complaints.rollback.sql"));
const fn = (name: string) => {
  const start = body.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
  expect(start, name).toBeGreaterThan(-1);
  return body.slice(start, body.indexOf("$$;", body.indexOf("AS $$", start)) + 3);
};

describe("p195 customer complaints", () => {
  it("one new table; links empty themselves when the record goes; the NCR link is a job_problems id", () => {
    expect(body).toContain("CREATE TABLE IF NOT EXISTS public.customer_complaints (");
    expect(body).toMatch(/ncr_problem_id\s+UUID REFERENCES public\.job_problems\(id\) ON DELETE SET NULL/);
    for (const col of ["customer_id", "job_id", "invoice_id", "delivery_note_id", "filed_document_id", "inbound_email_id"]) {
      expect(body).toMatch(new RegExp(`${col}\\s+UUID REFERENCES public\\.\\w+\\(id\\) ON DELETE SET NULL`));
    }
    expect(body).toMatch(/inbound_email_attachment_id\s+UUID,/);
    expect(body).toContain("CHECK (status IN ('open', 'closed'))");
  });
  it("no existing table is altered or written; the NCR goes through report_job_problem with reason quality; nothing is sent or credited", () => {
    expect(body.match(/ALTER TABLE/g)?.length).toBe(1);
    const writes = body.match(/(INSERT INTO|UPDATE|DELETE FROM)\s+(public|security_audit)\.\w+/g) ?? [];
    expect(new Set(writes.map((w) => w.split(/\s+/).pop()))).toEqual(new Set(["public.customer_complaints", "security_audit.audit_log"]));
    expect(fn("raise_complaint_ncr")).toContain("public.report_job_problem(v_job, 'quality', v_note, p_request_id)");
    expect(body).not.toMatch(/net\.http|http_post|pg_net|send_email|credit_note|refund/i);
  });
  it("read by admin and office with the jobs section; browser writes only through three functions", () => {
    expect(body).not.toMatch(/GRANT (INSERT|UPDATE|DELETE|ALL)[^;]*customer_complaints/);
    expect(body.match(/GRANT EXECUTE ON FUNCTION/g)?.length).toBe(3);
    for (const f of ["record_complaint", "raise_complaint_ncr", "close_complaint"]) {
      expect(body).toMatch(new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${f}\\(`));
      const s = body.indexOf(`CREATE OR REPLACE FUNCTION public.${f}(`);
      expect(body.slice(s, body.indexOf("BEGIN", s))).toContain("public.complaints_caller()");
    }
    expect(body.match(/SECURITY DEFINER\s+SET search_path = pg_catalog, public/g)?.length).toBe(5);
    expect(body.match(/rbac select/g)?.length).toBe(2);
    expect(body).toContain("(SELECT public.section_allowed('jobs'))");
  });
  it("the caller guard: aal first, support and read-only refused, company switch enforced", () => {
    const guard = fn("complaints_caller");
    expect(guard.indexOf("assert_privileged_aal")).toBeLessThan(guard.indexOf("has_org_role"));
    expect(guard).toContain("'support'");
    expect(guard).toContain("'read_only'");
    expect(guard).toContain("'complaints:on' = ANY (s.hidden_nav)");
    expect(guard).toContain("HINT = 'switch_off'");
  });
  it("documents must not name a different customer; the NCR is raised once, on an open complaint, with a job", () => {
    const record = fn("record_complaint");
    for (const hint of ["bad_job", "bad_invoice", "bad_delivery_note"]) expect(record).toContain(`HINT = '${hint}'`);
    expect(record).toContain("lower(btrim(j.customer)) = lower(v_name)");
    const raise = fn("raise_complaint_ncr");
    expect(raise).toContain("FOR UPDATE");
    expect(raise).toContain("IF v_row.ncr_raised_at IS NOT NULL THEN");
    expect(raise).toContain("HINT = 'needs_job'");
    expect(raise).toContain("HINT = 'wrong_state'");
    expect(body).toContain("CREATE TRIGGER customer_complaints_guard BEFORE UPDATE OR DELETE ON public.customer_complaints");
  });
  it("the audit rows carry ids, states and flags, never what is wrong, names or notes", () => {
    const audits = body.match(/INSERT INTO security_audit\.audit_log[^;]*;/g) ?? [];
    expect(audits.length).toBe(3);
    for (const a of audits) expect(a).not.toMatch(/'(what_wrong|customer_name|close_note|qty_affected)'/);
  });
  it("rollback refuses while records exist, never deletes records and never touches job_problems", () => {
    expect(back).toContain("RAISE EXCEPTION 'p195 rollback: % complaint(s) exist");
    expect(back).not.toMatch(/DELETE FROM|TRUNCATE|job_problems/);
    expect(back.match(/DROP (TABLE|FUNCTION) IF EXISTS/g)?.length).toBe(6);
  });
  it("is registered in the release plan and the preflight; the screen never sends anything", () => {
    for (const f of ["supabase/release-plan.json", "supabase/verify/release_preflight.sql"]) {
      expect(read(f)).toContain("supabase/proposals/p195_complaints.sql");
      expect(read(f)).toContain("supabase/proposals/p195_complaints.rollback.sql");
    }
    for (const f of ["lib/complaints/store.ts", "lib/complaints/complaints.ts", "components/complaints/complaints-screen.tsx"]) {
      expect(read(f)).not.toMatch(/send-email|sendEmail|fetch\(/);
    }
  });
});
