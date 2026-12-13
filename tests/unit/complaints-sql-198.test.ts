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
    expect(sql).toContain("p198 needs 031, 034, 067, 117 and the 033/035/036 helpers applied first; nothing was changed");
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

  it("the switch is complaints:on, read for the caller's own company, and every write checks it through one caller check", () => {
    const on = fn("complaints_on");
    expect(on).toContain("'complaints:on' = ANY (s.hidden_nav)");
    expect(on).toContain("s.organization_id = public.current_user_organization_id()");
    expect(on).toContain("coalesce(");
    const caller = fn("complaints_caller");
    expect(caller).toContain("SECURITY DEFINER");
    expect(caller).toContain("NOT public.has_org_role(ARRAY['admin', 'office'])");
    expect(caller).toContain("IF public.session_read_only() THEN");
    expect(caller).toContain("PERFORM public.assert_privileged_aal();");
    expect(caller).toContain("HINT = 'switch_off'");
    for (const name of ["create_complaint", "update_complaint", "set_complaint_status", "close_complaint", "reopen_complaint", "raise_complaint_ncr"]) {
      const body = fn(name);
      expect(body, name).toContain("SECURITY DEFINER");
      expect(body, name).toContain("SET search_path = pg_catalog, public");
      expect(body, name).toMatch(/v_org +UUID := public\.complaints_caller\(\);/);
    }
    expect(sql).toMatch(/"document_attachments complaint insert"[\s\S]*?\(SELECT public\.complaints_on\(\)\)\s+AND \(CASE WHEN auth\.uid\(\) IS NULL THEN FALSE ELSE NOT coalesce\(\(public\.my_session\(\) ->> 'support'\)::BOOLEAN, FALSE\) END\)\);/);
    expect(sql).toMatch(/"document-attachments complaints insert"[\s\S]*?public\.complaints_on\(\)/);
  });

  it("the browser only reads: one select policy for admin and office of the company, every write through the functions; the grants are narrow", () => {
    expect(sql.match(/CREATE POLICY "complaints[^"]*" ON public\.complaints/g)).toEqual(['CREATE POLICY "complaints rbac select" ON public.complaints']);
    const at = sql.indexOf('CREATE POLICY "complaints rbac select"');
    const text = sql.slice(at, sql.indexOf(";", at));
    expect(text).toContain("FOR SELECT TO authenticated");
    expect(text).toContain("organization_id = (SELECT public.current_user_organization_id())");
    expect(text).toContain("has_org_role(ARRAY['admin', 'office'])");
    expect(sql).toContain("REVOKE ALL ON public.complaints FROM PUBLIC, anon, authenticated;\nGRANT SELECT ON public.complaints TO authenticated;");
    expect(code(sql)).not.toMatch(/GRANT [^;]*(INSERT|UPDATE|DELETE)[^;]* ON public\.complaints /);
    for (const sig of ["create_complaint(TEXT, TEXT, TEXT, UUID, UUID, UUID, UUID, NUMERIC, BOOLEAN, UUID, UUID)", "update_complaint(UUID, UUID, UUID, UUID, UUID, NUMERIC, BOOLEAN)",
      "set_complaint_status(UUID, TEXT)", "close_complaint(UUID, TEXT)", "reopen_complaint(UUID)", "raise_complaint_ncr(UUID, UUID)"]) {
      expect(sql, sig).toContain(`REVOKE ALL ON FUNCTION public.${sig} FROM PUBLIC, anon;\nGRANT EXECUTE ON FUNCTION public.${sig} TO authenticated;`);
    }
    for (const sig of ["complaints_guard()", "complaints_caller()", "complaints_check_links(UUID, UUID, UUID, UUID, UUID, NUMERIC)"]) {
      expect(sql, sig).toContain(`REVOKE ALL ON FUNCTION public.${sig} FROM PUBLIC, anon, authenticated;`);
      expect(code(sql), sig).not.toContain(`GRANT EXECUTE ON FUNCTION public.${sig}`);
    }
  });

  it("Track F's fields: delivery note, quantity affected, return wanted, closing with a note, the inbox e-mail and the request id", () => {
    expect(sql).toContain("delivery_note_id UUID REFERENCES public.delivery_notes(id) ON DELETE SET NULL,");
    expect(sql).toContain("qty_affected     NUMERIC(14,3) CHECK (qty_affected IS NULL OR (qty_affected >= 0 AND qty_affected <= 1000000)),");
    expect(sql).toContain("return_wanted    BOOLEAN NOT NULL DEFAULT FALSE,");
    expect(sql).toContain("inbound_email_id UUID REFERENCES public.inbound_emails(id) ON DELETE SET NULL,");
    expect(sql).toContain("request_id       UUID NOT NULL,");
    expect(sql).toContain("close_note       TEXT CHECK (close_note IS NULL OR length(btrim(close_note)) BETWEEN 3 AND 1000),");
    expect(sql).toContain("CONSTRAINT complaints_request_unique UNIQUE (organization_id, request_id),");
    expect(sql).toContain("CONSTRAINT complaints_closed_fits CHECK ((status = 'closed') = (closed_at IS NOT NULL) AND (closed_at IS NULL) = (close_note IS NULL)),");
    expect(sql).not.toContain("source_email_id");
    // An e-mail attachment is never a uuid here (Graph's ids are text).
    expect(code(sql)).not.toMatch(/attachment_id\s+UUID/i);
    const checks = fn("complaints_check_links");
    for (const hint of ["bad_customer", "bad_job", "bad_invoice", "bad_delivery_note", "bad_qty"]) expect(checks, hint).toContain(`HINT = '${hint}'`);
    expect(checks).toContain("d.organization_id = p_org");
  });

  it("create is idempotent per request id and per inbox e-mail, and checks the e-mail is the company's", () => {
    const create = fn("create_complaint");
    expect(create).toContain("c.organization_id = v_org AND c.request_id = p_request_id");
    expect(create).toContain("HINT = 'request_reused'");
    expect(create).toContain("e.id = p_inbound_email AND e.organization_id = v_org");
    expect(create).toContain("HINT = 'bad_email'");
    expect(create).toContain("EXCEPTION WHEN unique_violation THEN");
    expect(create.indexOf("PERFORM public.complaints_check_links(")).toBeLessThan(create.indexOf("INSERT INTO public.complaints"));
    expect(create).toContain("'repeat', TRUE");
  });

  it("a race on the request id re-checks the description, as the first look does: another complaint's request id is refused, not returned", () => {
    const create = fn("create_complaint");
    const race = create.slice(create.indexOf("EXCEPTION WHEN unique_violation THEN"));
    expect(race).toContain("c.organization_id = v_org AND c.request_id = p_request_id;");
    expect(race).toContain("IF v_row.description IS DISTINCT FROM v_desc THEN");
    expect(race).toContain("HINT = 'request_reused'");
    // The request id is looked at first (and compared); only then the inbox e-mail's complaint, which is returned as it is.
    expect(race.indexOf("c.request_id = p_request_id")).toBeLessThan(race.indexOf("IS DISTINCT FROM v_desc"));
    expect(race.indexOf("IS DISTINCT FROM v_desc")).toBeLessThan(race.indexOf("c.inbound_email_id = p_inbound_email"));
    expect(race).not.toMatch(/c\.request_id = p_request_id OR/);
    expect(race.match(/RAISE;/g)).toHaveLength(1);
  });

  it("closing needs a note; a closed complaint is frozen; only an admin reopens", () => {
    const close = fn("close_complaint");
    expect(close).toContain("HINT = 'bad_note'");
    expect(close).toContain("SET status = 'closed', closed_at = now(), closed_by = auth.uid(), close_note = v_note");
    expect(fn("set_complaint_status")).toContain("p_status NOT IN ('open', 'investigating', 'resolved')");
    for (const name of ["update_complaint", "set_complaint_status"]) expect(fn(name), name).toContain("HINT = 'wrong_state'");
    const reopen = fn("reopen_complaint");
    expect(reopen).toContain("IF NOT public.has_org_role(ARRAY['admin']) THEN");
    expect(reopen).toContain("HINT = 'admin_only'");
    expect(reopen).toContain("closed_at = NULL, closed_by = NULL, close_note = NULL");
  });

  it("every link is same-company, and the row is audited, read-only for support and second-step for admins", () => {
    for (const [table, column] of [["customers", "customer_id"], ["jobs", "job_id"], ["invoices", "invoice_id"], ["delivery_notes", "delivery_note_id"],
      ["job_problems", "ncr_problem_id"], ["inbound_emails", "inbound_email_id"]]) {
      expect(sql).toContain(`CREATE TRIGGER zz_same_org_${column} BEFORE INSERT OR UPDATE ON public.complaints\n  FOR EACH ROW EXECUTE FUNCTION public.enforce_same_org_parent('${table}', '${column}');`);
    }
    expect(sql).toContain("FOR EACH ROW EXECUTE FUNCTION public.enforce_same_org_parent('complaints', 'complaint_id');");
    expect(sql).toContain("CREATE TRIGGER audit_complaints_changes AFTER INSERT OR UPDATE OR DELETE ON public.complaints");
    expect(sql).toContain("CREATE TRIGGER support_read_only BEFORE INSERT OR UPDATE OR DELETE ON public.complaints");
    expect(sql).toContain("CREATE TRIGGER admin_mfa BEFORE INSERT OR UPDATE OR DELETE ON public.complaints");
    expect(sql).toContain("CREATE UNIQUE INDEX IF NOT EXISTS uq_complaints_inbound_email ON public.complaints (inbound_email_id) WHERE inbound_email_id IS NOT NULL;");
    expect(sql).toContain("IF v_n <> 10 THEN");
  });

  it("Raise NCR goes through 117's report_job_problem as a quality Problem on the complaint's job and links it back, once", () => {
    const raise = fn("raise_complaint_ncr");
    expect(raise).toContain("SECURITY DEFINER");
    expect(raise).toContain("v_org     UUID := public.complaints_caller();");
    expect(raise).toContain("c.organization_id = v_org FOR UPDATE");
    expect(raise.indexOf("IF v_c.ncr_problem_id IS NOT NULL THEN")).toBeLessThan(raise.indexOf("public.report_job_problem("));
    expect(raise).toContain("public.report_job_problem(v_c.job_id, 'quality',");
    expect(raise).toContain(", 500), p_request_id)");
    expect(raise).toContain("SET ncr_problem_id = v_problem, ncr_raised_by = auth.uid(), ncr_raised_at = now(),");
    expect(raise).toContain("HINT = 'needs_job'");
    // An AI or the browser never sets the NCR's reason or job: both come from the stored complaint.
    expect(raise.match(/report_job_problem\(/g)).toHaveLength(1);
  });

  it("complaint files: a third parent with its own folder; exactly one parent; kept once the complaint is closed", () => {
    expect(sql).toMatch(/CREATE POLICY "document_attachments complaint delete"[^;]*AND NOT EXISTS \(SELECT 1 FROM public\.complaints c WHERE c\.id = document_attachments\.complaint_id AND c\.status = 'closed'\)\);/);
    expect(sql).toContain("CHECK (num_nonnulls(delivery_note_id, purchase_order_id, complaint_id) = 1)");
    expect(sql).toContain("starts_with(storage_path, organization_id::TEXT || '/complaints/' || complaint_id::TEXT || '/')");
    expect(sql).toContain("(storage.foldername(name))[2] = 'complaints'");
  });

  it("a file delete racing a close: a before-delete trigger takes a share lock on the complaint row and refuses once it is closed", () => {
    const trigger = fn("complaint_files_kept_when_closed");
    expect(trigger).toContain("RETURNS TRIGGER");
    expect(trigger).toContain("SECURITY DEFINER");
    expect(trigger).toContain("SET search_path = pg_catalog, public");
    expect(trigger).toContain("SELECT c.status INTO v_status FROM public.complaints c WHERE c.id = OLD.complaint_id FOR SHARE;");
    expect(trigger).toContain("IF v_status = 'closed' THEN");
    expect(trigger).toContain("HINT = 'complaint_closed'");
    expect(trigger.indexOf("FOR SHARE")).toBeLessThan(trigger.indexOf("IF v_status = 'closed'"));
    expect(trigger).toContain("RETURN OLD;");
    expect(sql).toContain("REVOKE ALL ON FUNCTION public.complaint_files_kept_when_closed() FROM PUBLIC, anon, authenticated;");
    expect(code(sql)).not.toContain("GRANT EXECUTE ON FUNCTION public.complaint_files_kept_when_closed()");
    expect(sql).toContain("CREATE TRIGGER zz_complaint_files_kept_when_closed BEFORE DELETE ON public.document_attachments\n  FOR EACH ROW WHEN (OLD.complaint_id IS NOT NULL) EXECUTE FUNCTION public.complaint_files_kept_when_closed();");
    // Close takes the row's update lock, which waits for that share lock: the two can't both pass.
    expect(fn("close_complaint")).toContain("c.id = p_complaint AND c.organization_id = v_org FOR UPDATE;");
    // The self-check knows about it.
    expect(sql).toContain("tgname = 'zz_complaint_files_kept_when_closed'");
    expect(sql).toContain("'public.complaint_files_kept_when_closed()'");
  });

  it("the rollback removes exactly what p198 adds and restores 067's constraints", () => {
    expect(back.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(back.match(/^COMMIT;$/gm)).toHaveLength(1);
    for (const name of ["document-attachments complaints select", "document-attachments complaints insert", "document-attachments complaints delete",
      "document_attachments complaint select", "document_attachments complaint insert", "document_attachments complaint delete"]) {
      expect(back).toContain(`DROP POLICY IF EXISTS "${name}"`);
    }
    for (const sig of ["raise_complaint_ncr(UUID, UUID)", "reopen_complaint(UUID)", "close_complaint(UUID, TEXT)", "set_complaint_status(UUID, TEXT)",
      "update_complaint(UUID, UUID, UUID, UUID, UUID, NUMERIC, BOOLEAN)", "create_complaint(TEXT, TEXT, TEXT, UUID, UUID, UUID, UUID, NUMERIC, BOOLEAN, UUID, UUID)",
      "complaints_check_links(UUID, UUID, UUID, UUID, UUID, NUMERIC)", "complaints_caller()"]) {
      expect(back, sig).toContain(`DROP FUNCTION IF EXISTS public.${sig};`);
    }
    expect(back).toContain("DROP FUNCTION IF EXISTS public.complaint_files_kept_when_closed();");
    // The trigger goes before the rollback removes every complaint file row, or it would refuse the closed ones.
    expect(back.indexOf("DROP TRIGGER IF EXISTS zz_complaint_files_kept_when_closed ON public.document_attachments;"))
      .toBeLessThan(back.indexOf("DELETE FROM public.document_attachments WHERE complaint_id IS NOT NULL;"));
    expect(back).toContain("to_regprocedure('public.complaint_files_kept_when_closed()') IS NOT NULL");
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
