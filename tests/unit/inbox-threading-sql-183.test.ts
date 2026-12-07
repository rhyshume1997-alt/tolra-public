// Boundary: source pins for proposal p183 (inbox threading and triage). Reads the proposal, its rollback and the release registration only; it
// runs no SQL (tests/db/inbox-threading-183.test.ts proves the behaviour on the disposable stack). Must not be loosened to get a change through.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "../..");
const read = (f: string) => readFileSync(path.join(root, f), "utf8");
const sql = read("supabase/proposals/p183_inbox_threading.sql");
const back = read("supabase/proposals/p183_inbox_threading.rollback.sql");
const code = (text: string) => text.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
const fn = (name: string) => {
  const start = sql.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
  expect(start, name).toBeGreaterThan(-1);
  return sql.slice(start, sql.indexOf("\n$$;", start));
};
const KINDS = ["rfq", "reply", "customer_po", "supplier", "remittance", "bounce", "auto_reply", "system", "unsure"];

describe("p183: inbox threading and triage (proposal only)", () => {
  it("is one transaction with a guard and a self-check, and never redefines 127's, 125's or 031's functions", () => {
    expect(sql.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(sql.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(sql).toContain("p183 needs 031, 106, 125 and 127 applied first; nothing was changed");
    expect(sql).toContain("p183 self-check");
    for (const name of ["mailbox_record_inbound(", "record_inbound_email(", "link_inbound_email(", "mailbox_sync_due(", "reserve_company_email(", "complete_company_email("]) {
      expect(code(sql)).not.toContain(`FUNCTION public.${name}`);
    }
    expect(code(sql)).not.toMatch(/\bDROP (TABLE|COLUMN|FUNCTION|POLICY)\b/);
    expect(code(sql)).not.toMatch(/\b(ALTER|CREATE|DROP) POLICY\b/);
    expect(code(sql)).not.toMatch(/\bGRANT (INSERT|UPDATE|DELETE|ALL)\b/);
  });

  it("the kinds are the fixed list, and only a new customer request makes an RFQ", () => {
    expect(sql).toContain(`CHECK (kind IS NULL OR kind IN (${KINDS.map((k) => `'${k}'`).join(", ")}))`);
    const v2 = fn("mailbox_record_inbound_v2");
    expect(v2.match(/INSERT INTO public\.rfqs/g)).toHaveLength(1);
    // the one INSERT sits in the branch for an rfq with no known thread, after the thread and bounce branches
    const insert = v2.indexOf("INSERT INTO public.rfqs");
    const branch = v2.lastIndexOf("ELSIF v_kind = 'rfq' THEN", insert);
    expect(branch).toBeGreaterThan(-1);
    expect(v2.indexOf("ELSIF v_hist.id IS NOT NULL OR v_prev.id IS NOT NULL THEN")).toBeLessThan(branch);
    expect(v2.indexOf("IF v_kind IN ('auto_reply', 'system') THEN")).toBeLessThan(branch);
    expect(v2).toContain("v_sort := 'to_sort';");
  });

  it("v2 is the server's only, checks the mailbox and the company switch first, and every lookup is that company's", () => {
    const v2 = fn("mailbox_record_inbound_v2");
    expect(v2).toContain("SECURITY DEFINER");
    expect(v2).toContain("SET search_path = pg_catalog, public");
    expect(v2.indexOf("mailbox_sync_due(p_org)")).toBeLessThan(v2.indexOf("INSERT INTO public.inbound_emails"));
    expect(v2.indexOf("public.inbox_flow_on(p_org)")).toBeLessThan(v2.indexOf("INSERT INTO public.inbound_emails"));
    expect(v2).toContain("HINT = 'switch_off'");
    for (const table of ["email_history h", "inbound_emails e", "quotes q", "invoices i", "purchase_orders o", "rfqs r", "customers c"]) {
      const at = v2.indexOf(`FROM public.${table}`);
      expect(at, table).toBeGreaterThan(-1);
      expect(v2.slice(at, at + 200), table).toMatch(/organization_id = p_org/);
    }
    expect(fn("inbox_flow_on")).toContain("'inbox-flow:on' = ANY (s.hidden_nav)");
    for (const name of ["mailbox_record_inbound_v2", "record_sent_ids", "inbox_flow_on"]) {
      expect(sql).toMatch(new RegExp(`REVOKE ALL ON FUNCTION public\\.${name}\\([^)]*\\)\\s+FROM PUBLIC, anon, authenticated;`));
      expect(sql).toMatch(new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${name}\\([^)]*\\)\\s+TO service_role;`));
    }
  });

  it("a person's sorting is admin or office of the company, second step first, never support, behind the switch, audited", () => {
    const sort = fn("sort_inbound_email");
    expect(sort.indexOf("assert_privileged_aal()")).toBeLessThan(sort.indexOf("has_org_role"));
    expect(sort).toContain("has_org_role(ARRAY['admin', 'office'])");
    expect(sort).toContain("section_allowed('rfq')");
    expect(sort).toContain("support_refused");
    expect(sort).toContain("public.inbox_flow_on(v_org)");
    expect(sort).toContain("e.organization_id = v_org");
    expect(sort).toContain("'SORT_INBOUND_EMAIL'");
    expect(sql).toContain("GRANT EXECUTE ON FUNCTION public.sort_inbound_email(UUID, TEXT) TO authenticated;");
  });

  it("the sent-mail ids and the not-delivered mark can't be written by the browser roles, and record_sent_ids never overwrites", () => {
    const guard = fn("email_history_thread_guard");
    expect(guard).toContain("current_user IN ('anon', 'authenticated')");
    for (const col of ["internet_message_id", "conversation_id", "sent_message_id", "delivery_status", "delivery_reason", "bounce_email_id"]) {
      expect(guard.match(new RegExp(`NEW\\.${col}`, "g"))?.length, col).toBe(2);
    }
    expect(sql).toContain("CREATE TRIGGER zz_email_history_thread_guard BEFORE INSERT OR UPDATE ON public.email_history");
    const ids = fn("record_sent_ids");
    expect(ids).toContain("coalesce(h.internet_message_id,");
    expect(ids).toContain("coalesce(h.conversation_id,");
    expect(ids).toContain("coalesce(h.sent_message_id,");
    expect(ids).toContain("h.organization_id = p_org");
  });

  it("an auto-reply or system message is never linked; a bounce marks the sent e-mail only when it found it", () => {
    const v2 = fn("mailbox_record_inbound_v2");
    expect(v2).toContain("answers_history_id = CASE WHEN v_kind IN ('auto_reply', 'system') THEN NULL ELSE v_hist.id END");
    expect(v2).toContain("rfq_id = CASE WHEN v_kind IN ('auto_reply', 'system', 'bounce') THEN NULL ELSE v_rfq END");
    const bounce = v2.slice(v2.indexOf("ELSIF v_kind = 'bounce' THEN"), v2.indexOf("ELSIF v_hist.id IS NOT NULL OR v_prev.id IS NOT NULL THEN"));
    expect(bounce).toContain("IF v_hist.id IS NOT NULL THEN");
    expect(bounce).toContain("delivery_status = 'not_delivered'");
    expect(bounce).toContain("v_sort := 'ignored';");
    // a person's link is never overwritten: the link status only moves to 'auto' when there is a document, otherwise it is kept
    expect(v2).toContain("THEN 'auto' ELSE e.link_status END");
  });

  it("the rollback removes every function, trigger and column p183 adds, and only those", () => {
    for (const name of ["sort_inbound_email", "record_sent_ids", "mailbox_record_inbound_v2", "inbox_flow_on", "email_history_thread_guard"]) {
      expect(back).toContain(`DROP FUNCTION IF EXISTS public.${name}(`);
    }
    for (const col of ["kind", "sort_status", "conversation_id", "in_reply_to", "reference_ids", "has_attachments", "matched_customer_id", "answers_history_id", "linked_invoice_id"]) {
      expect(back).toContain(`ALTER TABLE public.inbound_emails DROP COLUMN IF EXISTS ${col};`);
    }
    for (const col of ["internet_message_id", "conversation_id", "sent_message_id", "delivery_status", "delivery_reason", "bounce_email_id"]) {
      expect(back).toContain(`ALTER TABLE public.email_history DROP COLUMN IF EXISTS ${col};`);
    }
    expect(code(back)).not.toMatch(/mailbox_record_inbound\(|link_inbound_email|linked_quote_id;|link_suggestions;/);
  });

  it("is registered in the release plan and preflight as a proposal not applied anywhere", () => {
    const plan = JSON.parse(read("supabase/release-plan.json")) as { other_proposals: Array<{ source: string; disposition: string }> };
    const entry = plan.other_proposals.find((p) => p.source === "supabase/proposals/p183_inbox_threading.sql");
    expect(entry?.disposition).toContain("not applied anywhere hosted");
    expect(plan.other_proposals.some((p) => p.source === "supabase/proposals/p183_inbox_threading.rollback.sql")).toBe(true);
    const preflight = read("supabase/verify/release_preflight.sql");
    expect(preflight).toContain("'supabase/proposals/p183_inbox_threading.sql'");
    expect(preflight).toContain("'supabase/proposals/p183_inbox_threading.rollback.sql'");
  });
});
