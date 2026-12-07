// Boundary: source pins for proposal p186 (an inbound e-mail linked to any record). Reads the proposal, its rollback and the release
// registration only; it runs no SQL (tests/db/inbound-email-record-links-186.test.ts proves the behaviour on the disposable stack).
// Must not be loosened to get a change through.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "../..");
const read = (f: string) => readFileSync(path.join(root, f), "utf8");
const sql = read("supabase/proposals/p186_inbound_email_record_links.sql");
const back = read("supabase/proposals/p186_inbound_email_record_links.rollback.sql");
const code = (text: string) => text.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
const fn = (name: string) => {
  const start = sql.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
  expect(start, name).toBeGreaterThan(-1);
  return sql.slice(start, sql.indexOf("\n$$;", start));
};
const RECORD_TYPES = ["rfq", "quote", "invoice", "purchase_order", "job", "sales_order", "delivery_note", "credit_note", "ncr", "customer", "supplier"];

describe("p186: inbound e-mail links to any record (proposal only)", () => {
  it("is one transaction with a guard and a self-check, needs p184, and changes nothing of 031, 125 or p184", () => {
    expect(sql.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(sql.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(sql).toContain("p186 needs 031, 125 and p184 applied first; nothing was changed");
    expect(sql).toContain("p186 self-check");
    expect(code(sql)).not.toMatch(/\bDROP (TABLE|COLUMN|FUNCTION)\b/);
    expect(code(sql)).not.toMatch(/ALTER TABLE public\.(inbound_emails|email_history|jobs|job_rework|quotes|invoices)\b/);
    for (const name of ["mailbox_record_inbound_v2(", "sort_inbound_email(", "link_inbound_email(", "inbox_flow_on("]) expect(code(sql)).not.toContain(`FUNCTION public.${name}`);
  });

  it("allows exactly the eleven record types, each mapped to its own table; the table name never comes from the caller", () => {
    const check = sql.match(/record_type IN \(([^)]*)\)/)?.[1] ?? "";
    expect(check.split(",").map((s) => s.trim().replace(/'/g, ""))).toEqual(RECORD_TYPES);
    const target = fn("inbound_email_record_target");
    for (const t of RECORD_TYPES) expect(target).toContain(`('${t}', '`);
    expect(target).toContain("('ncr', 'job_rework', 'jobs')");
    expect(fn("inbound_email_record_exists")).toContain("FROM public.inbound_email_record_target(p_record_type)");
    expect(fn("inbound_email_record_exists")).toContain("format('SELECT EXISTS (SELECT 1 FROM public.%I r WHERE r.id = $1 AND r.organization_id = $2)', v_tbl)");
  });

  it("a person's link and unlink: second step, admin or office, support refused, the switch, the record's section, audited", () => {
    for (const name of ["link_inbound_email_record", "unlink_inbound_email_record"]) {
      const body = fn(name);
      expect(body).toContain("PERFORM public.assert_privileged_aal();");
      expect(body).toContain("public.has_org_role(ARRAY['admin', 'office'])");
      expect(body).toContain("HINT = 'support_refused'");
      expect(body).toContain("public.inbox_flow_on(v_org)");
      expect(body).toContain("public.section_allowed(");
      expect(body).toContain("security_audit.log_named_event(");
      expect(body).toContain("SECURITY DEFINER");
      expect(body).toContain("SET search_path = pg_catalog, public");
    }
    expect(fn("link_inbound_email_record")).toContain("public.inbound_email_record_exists(v_org, p_record_type, p_record_id)");
    expect(fn("link_inbound_email_record")).toContain("e.organization_id = v_org");
  });

  it("the server only suggests, never overwrites a person's link, and only behind the switch", () => {
    const body = fn("suggest_inbound_email_record");
    expect(body).toContain("public.inbox_flow_on(p_org)");
    expect(body).toContain("'suggested'");
    expect(body).toContain("ON CONFLICT (inbound_email_id, record_type, record_id) DO NOTHING");
    expect(body).not.toMatch(/\bUPDATE\b/);
  });

  it("grants: the browser reads only; writes go through the functions; server-only functions are service role only", () => {
    expect(sql).toContain("REVOKE ALL ON public.inbound_email_record_links FROM PUBLIC, anon, authenticated;");
    expect(sql).toContain("GRANT SELECT ON public.inbound_email_record_links TO authenticated;");
    expect(sql).toContain("USING (organization_id = public.current_user_organization_id() AND public.has_org_role(ARRAY['admin', 'office']))");
    expect(sql).toContain("REVOKE ALL ON FUNCTION public.suggest_inbound_email_record(UUID, UUID, TEXT, UUID) FROM PUBLIC, anon, authenticated;");
    expect(sql).toContain("GRANT EXECUTE ON FUNCTION public.suggest_inbound_email_record(UUID, UUID, TEXT, UUID) TO service_role;");
    expect(sql).toContain("REVOKE ALL ON FUNCTION public.inbound_email_record_exists(UUID, TEXT, UUID) FROM PUBLIC, anon, authenticated;");
    expect(sql).toContain("REVOKE ALL ON FUNCTION public.link_inbound_email_record(UUID, TEXT, UUID) FROM PUBLIC, anon;");
    expect(sql).toContain("FOR EACH ROW EXECUTE FUNCTION public.enforce_same_org_parent('inbound_emails', 'inbound_email_id');");
  });

  it("review #774 M1: the database itself refuses a link to another company's record, on insert and on update", () => {
    const start = sql.indexOf("CREATE OR REPLACE FUNCTION public.inbound_email_record_same_org()");
    expect(start).toBeGreaterThan(-1);
    const fn = sql.slice(start, sql.indexOf("\n$$;", start));
    expect(fn).toContain("IF NOT public.inbound_email_record_exists(NEW.organization_id, NEW.record_type, NEW.record_id) THEN");
    expect(fn).toContain("HINT = 'cross_org_record'");
    expect(sql).toContain("CREATE TRIGGER inbound_email_record_links_same_org_record BEFORE INSERT OR UPDATE OF record_type, record_id, organization_id ON public.inbound_email_record_links");
    expect(sql).toContain("REVOKE ALL ON FUNCTION public.inbound_email_record_same_org() FROM PUBLIC, anon, authenticated;");
    // the self-check fails the apply if the trigger is missing
    expect(sql).toContain("tgname = 'inbound_email_record_links_same_org_record'");
  });

  it("the rollback drops only what p186 added and is safe to run twice", () => {
    expect(back.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(code(back)).toContain("DROP TABLE IF EXISTS public.inbound_email_record_links;");
    for (const f of ["suggest_inbound_email_record", "unlink_inbound_email_record", "link_inbound_email_record", "inbound_email_record_exists", "inbound_email_record_target", "inbound_email_record_same_org"]) {
      expect(code(back)).toContain(`DROP FUNCTION IF EXISTS public.${f}(`);
    }
    expect(code(back)).not.toMatch(/inbound_emails\b(?!_)|sort_inbound_email|mailbox_record_inbound|email_history/);
    expect(code(back).match(/\bDROP\b/g)).toHaveLength(7);
  });

  it("review #774 nits: lock_timeout on apply and rollback; the rollback says to go before p184's", () => {
    for (const text of [sql, back]) expect(text).toMatch(/^BEGIN;\r?\nSET LOCAL lock_timeout = '5s';/m);
    expect(back).toContain("roll back p186 BEFORE p184");
  });

  it("is registered in the release plan and preflight as a proposal not applied anywhere", () => {
    const plan = JSON.parse(read("supabase/release-plan.json")) as { other_proposals: Array<{ source: string; disposition: string }> };
    const entry = plan.other_proposals.find((p) => p.source === "supabase/proposals/p186_inbound_email_record_links.sql");
    expect(entry?.disposition).toContain("not applied anywhere hosted");
    expect(entry?.disposition).toContain("requires 031, 125 and p184");
    expect(plan.other_proposals.some((p) => p.source === "supabase/proposals/p186_inbound_email_record_links.rollback.sql")).toBe(true);
    const preflight = read("supabase/verify/release_preflight.sql");
    expect(preflight).toContain("'supabase/proposals/p186_inbound_email_record_links.sql'");
    expect(preflight).toContain("'supabase/proposals/p186_inbound_email_record_links.rollback.sql'");
  });
});
