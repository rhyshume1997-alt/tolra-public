// Boundary: source pins for proposal p194 (supplier quotes): the tables, the forward-only guards, the role and switch checks, that no existing
// table is written (no purchase order is made in SQL), that nothing sends or sets a price, the rollback refusals and the release registration.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "../..");
const read = (f: string) => readFileSync(path.join(root, f), "utf8");
const code = (text: string) => text.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
const body = code(read("supabase/proposals/p194_supplier_quotes.sql"));
const back = code(read("supabase/proposals/p194_supplier_quotes.rollback.sql"));
const fn = (name: string) => {
  const start = body.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
  expect(start, name).toBeGreaterThan(-1);
  return body.slice(start, body.indexOf("$$;", body.indexOf("AS $$", start)) + 3);
};

describe("p194 supplier quotes", () => {
  it("two new tables; line net is qty x price to the penny; links empty themselves when the record goes", () => {
    expect(body).toContain("CREATE TABLE IF NOT EXISTS public.supplier_quotes (");
    expect(body).toContain("CREATE TABLE IF NOT EXISTS public.supplier_quote_lines (");
    expect(body).toContain("CONSTRAINT supplier_quote_lines_net CHECK (net = round(qty * unit_price, 2))");
    expect(body).toMatch(/chosen_po_id\s+UUID REFERENCES public\.purchase_orders\(id\) ON DELETE SET NULL/);
    expect(body).toMatch(/filed_document_id\s+UUID REFERENCES public\.filed_documents\(id\) ON DELETE SET NULL/);
    // Track C's Microsoft Graph attachment id: text up to 1,024, kept only with an email, no key yet (a later composite key).
    expect(body).toMatch(/graph_attachment_id\s+TEXT CONSTRAINT supplier_quotes_graph_attachment CHECK \(graph_attachment_id IS NULL OR char_length\(graph_attachment_id\) BETWEEN 1 AND 1024\),/);
    expect(body).not.toMatch(/graph_attachment_id[^,]*REFERENCES/);
    expect(body).not.toContain("inbound_email_attachment_id");
    // the Graph id goes with its email: a table rule, and the guard empties it when ON DELETE SET NULL empties the email
    expect(body).toContain("CONSTRAINT supplier_quotes_attachment_with_email CHECK (graph_attachment_id IS NULL OR inbound_email_id IS NOT NULL)");
    expect(body).toContain("IF NEW.inbound_email_id IS NULL THEN\n    NEW.graph_attachment_id := NULL;");
    expect(body).toContain("p_graph_attachment IS NOT NULL AND (p_inbound_email IS NULL OR btrim(p_graph_attachment) = '' OR char_length(p_graph_attachment) > 1024)");
    expect(body).toContain("GRANT EXECUTE ON FUNCTION public.record_supplier_quote(UUID, TEXT, TEXT, DATE, DATE, INTEGER, TEXT, UUID, UUID, JSONB, UUID, UUID, TEXT, UUID) TO authenticated");
    expect(body).toContain("CHECK (status IN ('open', 'chosen', 'withdrawn'))");
  });
  it("no existing table is altered or written (the PO is made by today's path, not here); nothing sends or calls out", () => {
    expect(body.match(/ALTER TABLE/g)?.length).toBe(2);
    const writes = body.match(/(INSERT INTO|UPDATE|DELETE FROM)\s+(public|security_audit)\.\w+/g) ?? [];
    expect(new Set(writes.map((w) => w.split(/\s+/).pop()))).toEqual(new Set(["public.supplier_quotes", "public.supplier_quote_lines", "security_audit.audit_log"]));
    expect(body).not.toMatch(/net\.http|http_post|pg_net|xero|send_email/i);
  });
  it("read by admin and office with the purchase-orders section; browser writes only through four functions", () => {
    expect(body).not.toMatch(/GRANT (INSERT|UPDATE|DELETE|ALL)[^;]*supplier_quote/);
    expect(body.match(/GRANT EXECUTE ON FUNCTION/g)?.length).toBe(4);
    for (const f of ["record_supplier_quote", "choose_supplier_quote", "link_supplier_quote_po", "withdraw_supplier_quote"]) {
      expect(body).toMatch(new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${f}\\(`));
      const s = body.indexOf(`CREATE OR REPLACE FUNCTION public.${f}(`);
      expect(body.slice(s, body.indexOf("BEGIN", s))).toContain("public.supplier_quotes_caller()");
    }
    expect(body.match(/SECURITY DEFINER\s+SET search_path = pg_catalog, public/g)?.length).toBe(7);
    expect(body.match(/rbac select/g)?.length).toBe(4);
  });
  it("the caller guard: aal first, support and read-only refused, company switch enforced", () => {
    const guard = fn("supplier_quotes_caller");
    expect(guard.indexOf("assert_privileged_aal")).toBeLessThan(guard.indexOf("has_org_role"));
    expect(guard).toContain("'support'");
    expect(guard).toContain("'read_only'");
    expect(guard).toContain("'supplier-quotes:on' = ANY (s.hidden_nav)");
    expect(guard).toContain("HINT = 'switch_off'");
  });
  it("prices are stored as typed: no price is worked out or suggested, only each line's net", () => {
    const record = fn("record_supplier_quote");
    expect(record).toContain("(v_el ->> 'unit_price')::NUMERIC");
    expect(record).toContain("round((v_el ->> 'qty')::NUMERIC * (v_el ->> 'unit_price')::NUMERIC, 2)");
    expect(body).not.toMatch(/\b(min|avg|max)\s*\(\s*\w*\.?unit_price/i);
  });
  it("forward-only guards for every role; a linked PO is set once; a cancelled PO is refused", () => {
    expect(body).toContain("CREATE TRIGGER supplier_quotes_guard BEFORE UPDATE OR DELETE ON public.supplier_quotes");
    expect(body).toContain("CREATE TRIGGER supplier_quote_lines_guard BEFORE UPDATE OR DELETE ON public.supplier_quote_lines");
    const link = fn("link_supplier_quote_po");
    expect(link).toContain("coalesce(p.status, '') <> 'cancelled'");
    expect(link).toContain("v_row.chosen_po_id IS NOT NULL");
    expect(link).toContain("FOR UPDATE");
  });
  it("the audit rows carry ids and states, never prices, refs or names", () => {
    const audits = body.match(/INSERT INTO security_audit\.audit_log[^;]*;/g) ?? [];
    expect(audits.length).toBe(4);
    for (const a of audits) expect(a).not.toMatch(/'(unit_price|net|supplier_ref|supplier_name|need|withdraw_reason)'/);
  });
  it("rollback refuses while records exist and never deletes records", () => {
    expect(back).toContain("RAISE EXCEPTION 'p194 rollback: % supplier quote(s) exist");
    expect(back).not.toMatch(/DELETE FROM|TRUNCATE/);
    expect(back.match(/DROP (TABLE|FUNCTION) IF EXISTS/g)?.length).toBe(9);
  });
  it("is registered in the release plan and the preflight; the screen never sends anything", () => {
    for (const f of ["supabase/release-plan.json", "supabase/verify/release_preflight.sql"]) {
      expect(read(f)).toContain("supabase/proposals/p194_supplier_quotes.sql");
      expect(read(f)).toContain("supabase/proposals/p194_supplier_quotes.rollback.sql");
    }
    for (const f of ["lib/supplier-quotes/store.ts", "lib/supplier-quotes/quotes.ts", "lib/supplier-quotes/make-po.ts", "components/supplier-quotes/supplier-quotes-screen.tsx"]) {
      expect(read(f)).not.toMatch(/emailPurchaseOrder|send-email|fetch\(/);
    }
    expect(read("lib/supplier-quotes/make-po.ts")).toContain('status: "draft"');
  });
});
