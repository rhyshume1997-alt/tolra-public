// Boundary: source pins for proposal p192 (material certs): the table, the forward-only guard, the role and switch checks, that no existing
// table is written (jobs' worksheet heat/cast field included), the rollback refusals and the release registration. Must not be loosened.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "../..");
const read = (f: string) => readFileSync(path.join(root, f), "utf8");
const sql = read("supabase/proposals/p192_material_certs.sql");
const back = read("supabase/proposals/p192_material_certs.rollback.sql");
const code = (text: string) => text.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
const body = code(sql);

describe("p192 material certs", () => {
  it("one new table; links to the PO line, job and files; plain-uuid actors and Track C attachment", () => {
    expect(body).toContain("CREATE TABLE IF NOT EXISTS public.material_certs (");
    expect(body).toMatch(/purchase_order_id\s+UUID NOT NULL REFERENCES public\.purchase_orders\(id\) ON DELETE RESTRICT/);
    expect(body).toMatch(/po_attachment_id\s+UUID REFERENCES public\.document_attachments\(id\) ON DELETE SET NULL/);
    expect(body).toMatch(/job_file_id\s+UUID REFERENCES public\.job_files\(id\) ON DELETE SET NULL/);
    // Track C's Microsoft Graph attachment id: text up to 1,024, kept only with an email, no key yet (a later composite key).
    expect(body).toMatch(/graph_attachment_id\s+TEXT CONSTRAINT material_certs_graph_attachment CHECK \(graph_attachment_id IS NULL OR char_length\(graph_attachment_id\) BETWEEN 1 AND 1024\),/);
    expect(body).not.toMatch(/graph_attachment_id[^,]*REFERENCES/);
    expect(body).not.toContain("inbound_email_attachment_id");
    expect(body).toContain("OR v_row.po_attachment_id IS DISTINCT FROM p_po_attachment OR v_row.job_file_id IS DISTINCT FROM p_job_file THEN");
    // the Graph id goes with its email: a table rule, and the guard empties it when ON DELETE SET NULL empties the email
    expect(body).toContain("CONSTRAINT material_certs_attachment_with_email CHECK (graph_attachment_id IS NULL OR inbound_email_id IS NOT NULL)");
    expect(body).toContain("IF NEW.inbound_email_id IS NULL THEN\n    NEW.graph_attachment_id := NULL;");
    expect(body).toContain("p_graph_attachment IS NOT NULL AND (p_inbound_email IS NULL OR btrim(p_graph_attachment) = '' OR char_length(p_graph_attachment) > 1024)");
    expect(body).toContain("GRANT EXECUTE ON FUNCTION public.record_material_cert(UUID, INTEGER, UUID, UUID, UUID, TEXT, TEXT, TEXT, UUID, TEXT, UUID) TO authenticated");
    expect(body).not.toMatch(/(recorded_by|confirmed_by|removed_by)\s+UUID[^,\n]*REFERENCES/);
    expect(body).toContain("CHECK (state IN ('suggested', 'confirmed', 'removed'))");
    expect(body).toContain("CHECK (suggestion_source IN ('file_name', 'email_subject', 'none'))");
    expect(body).toContain("CONSTRAINT material_certs_request_unique UNIQUE (organization_id, request_id)");
  });
  it("no existing table is altered or written; the worksheet heat/cast and cert fields are never set", () => {
    expect(body.match(/ALTER TABLE/g)?.length).toBe(1);
    expect(body).not.toMatch(/(INSERT INTO|UPDATE|DELETE FROM)\s+public\.(purchase_orders|jobs|document_attachments|job_files|inbound_emails)\b/);
    expect(body).not.toMatch(/heat_cast_no|material_cert_no/);
    const writes = body.match(/(INSERT INTO|UPDATE|DELETE FROM)\s+(public|security_audit)\.\w+/g) ?? [];
    expect(new Set(writes.map((w) => w.split(/\s+/).pop()))).toEqual(new Set(["public.material_certs", "security_audit.audit_log"]));
  });
  it("read by admin and office with the purchase-orders section; browser writes only through three functions", () => {
    expect(body).toContain("GRANT SELECT ON public.material_certs TO authenticated;");
    expect(body).not.toMatch(/GRANT (INSERT|UPDATE|DELETE|ALL)[^;]*material_certs/);
    expect(body).toContain("(SELECT public.has_org_role(ARRAY['admin', 'office'])) AND (SELECT public.section_allowed('purchase-orders'))");
    expect(body.match(/GRANT EXECUTE ON FUNCTION/g)?.length).toBe(3);
    for (const f of ["record_material_cert", "confirm_material_cert", "remove_material_cert"]) expect(body).toMatch(new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${f}\\(`));
    expect(body.match(/SECURITY DEFINER\s+SET search_path = pg_catalog, public/g)?.length).toBe(6);
  });
  it("the caller guard: aal first, support and read-only refused, company switch enforced", () => {
    const start = body.indexOf("CREATE OR REPLACE FUNCTION public.material_certs_caller()");
    const guard = body.slice(start, body.indexOf("$$;", start));
    expect(guard.indexOf("assert_privileged_aal")).toBeLessThan(guard.indexOf("has_org_role"));
    expect(guard).toContain("'support'");
    expect(guard).toContain("'read_only'");
    expect(guard).toContain("'material-certs:on' = ANY (s.hidden_nav)");
    expect(guard).toContain("HINT = 'switch_off'");
    for (const f of ["record_material_cert", "confirm_material_cert", "remove_material_cert"]) {
      const s = body.indexOf(`CREATE OR REPLACE FUNCTION public.${f}(`);
      expect(body.slice(s, body.indexOf("BEGIN", s))).toContain("public.material_certs_caller()");
    }
  });
  it("only confirm stores the confirmed numbers; record stores suggestions; the guard is forward-only for every role", () => {
    const record = body.slice(body.indexOf("FUNCTION public.record_material_cert("), body.indexOf("FUNCTION public.confirm_material_cert("));
    expect(record).toContain("'suggested'");
    expect(record).not.toMatch(/\bcert_no\b(?!\s*\))|heat_no,\s*state/);
    expect(body.match(/state = 'confirmed', cert_no = v_cert, heat_no = v_heat/g)?.length).toBe(1);
    expect(body).toContain("CREATE TRIGGER material_certs_guard BEFORE UPDATE OR DELETE ON public.material_certs");
    expect(body).toContain("HINT = 'append_only'");
  });
  it("the number rule matches lib/material-certs/suggest.ts cleanNumber", () => {
    expect(body).toContain("'^[A-Za-z0-9][A-Za-z0-9 /._-]{0,59}$'");
    expect(read("lib/material-certs/suggest.ts")).toContain("/^[A-Za-z0-9][A-Za-z0-9 /._-]{0,59}$/");
  });
  it("the audit rows carry ids and states only, never the numbers or file names", () => {
    const audits = body.match(/INSERT INTO security_audit\.audit_log[^;]*;/g) ?? [];
    expect(audits.length).toBe(3);
    for (const a of audits) expect(a).not.toMatch(/'(cert_no|heat_no|suggested_cert_no|suggested_heat_no|remove_reason)'/);
  });
  it("rollback refuses while records exist, never deletes records, drops only p192's objects", () => {
    const backCode = code(back);
    expect(backCode).toContain("RAISE EXCEPTION 'p192 rollback: % material cert record(s) exist");
    expect(backCode).not.toMatch(/DELETE FROM|TRUNCATE/);
    expect(backCode.match(/DROP (TABLE|FUNCTION) IF EXISTS/g)?.length).toBe(7);
    expect(backCode).toContain("EXECUTE 'SELECT count(*) FROM public.material_certs'");
  });
  it("is registered in the release plan and the preflight", () => {
    for (const f of ["supabase/release-plan.json", "supabase/verify/release_preflight.sql"]) {
      expect(read(f)).toContain("supabase/proposals/p192_material_certs.sql");
      expect(read(f)).toContain("supabase/proposals/p192_material_certs.rollback.sql");
    }
  });
});
