// Boundary: source pins for proposal p193 (supplier bills): the tables, the forward-only guards, the role and switch checks, that no existing
// table is written, that nothing pays, posts or calls out, the match rules' tolerances, the rollback refusals and the release registration.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "../..");
const read = (f: string) => readFileSync(path.join(root, f), "utf8");
const code = (text: string) => text.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
const body = code(read("supabase/proposals/p193_supplier_bills.sql"));
const back = code(read("supabase/proposals/p193_supplier_bills.rollback.sql"));
const fn = (name: string) => {
  const start = body.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
  expect(start, name).toBeGreaterThan(-1);
  return body.slice(start, body.indexOf("$$;", body.indexOf("AS $$", start)) + 3);
};

describe("p193 supplier bills", () => {
  it("two new tables; money columns checked; total is net plus VAT; line net is qty x price to the penny", () => {
    expect(body).toContain("CREATE TABLE IF NOT EXISTS public.supplier_bills (");
    expect(body).toContain("CREATE TABLE IF NOT EXISTS public.supplier_bill_lines (");
    expect(body).toContain("CONSTRAINT supplier_bills_total CHECK (total = net + vat)");
    expect(body).toContain("CONSTRAINT supplier_bill_lines_net CHECK (net = round(qty * unit_price, 2))");
    expect(body).toMatch(/purchase_order_id\s+UUID REFERENCES public\.purchase_orders\(id\) ON DELETE RESTRICT/);
    expect(body).toMatch(/filed_document_id\s+UUID REFERENCES public\.filed_documents\(id\) ON DELETE SET NULL/);
    // Track C's Microsoft Graph attachment id: text up to 1,024, kept only with an email, no key yet (a later composite key).
    expect(body).toMatch(/graph_attachment_id\s+TEXT CONSTRAINT supplier_bills_graph_attachment CHECK \(graph_attachment_id IS NULL OR char_length\(graph_attachment_id\) BETWEEN 1 AND 1024\),/);
    expect(body).not.toMatch(/graph_attachment_id[^,]*REFERENCES/);
    expect(body).not.toContain("inbound_email_attachment_id");
    expect(body).toContain("p_graph_attachment IS NOT NULL AND (p_inbound_email IS NULL OR btrim(p_graph_attachment) = '' OR char_length(p_graph_attachment) > 1024)");
    expect(body).toContain("GRANT EXECUTE ON FUNCTION public.enter_supplier_bill(TEXT, UUID, TEXT, TEXT, DATE, DATE, UUID, UUID, NUMERIC, NUMERIC, NUMERIC, JSONB, UUID, UUID, UUID, TEXT, UUID) TO authenticated");
    expect(body).not.toMatch(/(entered_by|approved_by|rejected_by|voided_by)\s+UUID[^,\n]*REFERENCES/);
    expect(body).toContain("WHERE status IN ('entered', 'approved');");
  });
  it("no existing table is altered or written; nothing pays, posts or calls out", () => {
    expect(body.match(/ALTER TABLE/g)?.length).toBe(2);
    const writes = body.match(/(INSERT INTO|UPDATE|DELETE FROM)\s+(public|security_audit)\.\w+/g) ?? [];
    expect(new Set(writes.map((w) => w.split(/\s+/).pop()))).toEqual(new Set(["public.supplier_bills", "public.supplier_bill_lines", "security_audit.audit_log"]));
    expect(body).not.toMatch(/net\.http|http_post|pg_net|xero|payment/i);
  });
  it("read by admin and office with the purchase-orders section; browser writes only through four functions", () => {
    expect(body).not.toMatch(/GRANT (INSERT|UPDATE|DELETE|ALL)[^;]*supplier_bill/);
    expect(body.match(/GRANT EXECUTE ON FUNCTION/g)?.length).toBe(4);
    for (const f of ["enter_supplier_bill", "approve_supplier_bill", "reject_supplier_bill", "void_supplier_bill"]) {
      expect(body).toMatch(new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${f}\\(`));
      const s = body.indexOf(`CREATE OR REPLACE FUNCTION public.${f}(`);
      expect(body.slice(s, body.indexOf("BEGIN", s))).toContain("public.supplier_bills_caller()");
    }
    expect(body).toContain("REVOKE ALL ON FUNCTION public.supplier_bill_flags(UUID, TEXT, UUID, UUID, NUMERIC, NUMERIC, JSONB, UUID) FROM PUBLIC, anon, authenticated;");
    expect(body.match(/SECURITY DEFINER\s+SET search_path = pg_catalog, public/g)?.length).toBe(8);
    expect(body.match(/rbac select/g)?.length).toBe(4);
  });
  it("the caller guard: aal first, support and read-only refused, company switch enforced", () => {
    const guard = fn("supplier_bills_caller");
    expect(guard.indexOf("assert_privileged_aal")).toBeLessThan(guard.indexOf("has_org_role"));
    expect(guard).toContain("'support'");
    expect(guard).toContain("'read_only'");
    expect(guard).toContain("'supplier-bills:on' = ANY (s.hidden_nav)");
    expect(guard).toContain("HINT = 'switch_off'");
  });
  it("the match: tolerances, the fixed order, and approval needs a reason for every flag but no_po", () => {
    const flags = fn("supplier_bill_flags");
    // 1% on a unit price and 1 pound on a line (not half a penny a unit, which grew with the quantity)
    expect(flags).toContain("abs((v_line ->> 'unit_price')::NUMERIC - v_po_price) * 100 > abs(v_po_price) * 1");
    expect(flags).toContain("abs((v_line ->> 'net')::NUMERIC - round(v_qty * v_po_price, 2)) > 1");
    expect(flags).not.toContain("> 0.005");
    // the PO's value, counting approved bills less approved credit notes, plus 1%
    expect(flags).toContain("(p_net + v_value) * 100 > v_po_net * 101");
    expect(flags).toContain("CASE WHEN b.kind = 'bill' THEN b.net ELSE -b.net END");
    expect(flags).toContain("public.goods_in_line_qty(e.item)");
    expect(flags).toContain("v_flags := v_flags || 'no_line_match'::TEXT;");
    expect(flags).toContain("v_flags := v_flags || 'not_on_po'::TEXT;");
    expect(flags).toContain("v_flags := v_flags || 'over_credited'::TEXT;");
    expect(flags).toContain("abs(p_net - v_sum) > 0.01");
    expect(flags).toContain("abs(p_vat - round(v_vat, 2)) > 0.01 * v_count");
    expect(flags).toContain("round(p_net * v_po_vat / v_po_net, 2)");
    expect(flags).toContain("g.voided_at IS NULL");
    expect(flags).toContain("sum(CASE WHEN b.kind = 'bill' THEN bl.qty ELSE -bl.qty END)");
    expect(flags).toContain("b.status = 'approved'");
    expect(flags).toContain("ARRAY['no_po', 'no_line_match', 'not_on_po', 'no_receipt', 'qty_over_received', 'price_differs',");
    expect(body).toContain("'over_po_total', 'total_differs', 'vat_differs', 'over_credited']::TEXT[]");
    const approve = fn("approve_supplier_bill");
    expect(approve).toContain("ARRAY['no_line_match', 'not_on_po', 'no_receipt', 'qty_over_received', 'price_differs', 'over_po_total', 'total_differs',");
    expect(approve).toContain("HINT = 'needs_reason'");
    expect(approve).toContain("HINT = 'needs_line_match_confirm'");
    expect(approve).toContain("FOR UPDATE");
    expect(read("lib/supplier-bills/match.ts")).toContain('export const BLOCKING_FLAGS: readonly MatchFlag[] = MATCH_FLAGS.filter((f) => f !== "no_po");');
  });
  it("admin and office approve (Rhys: \"Office too\"): the same caller guard as the other writers, no extra role check", () => {
    expect(body).not.toContain("admin_only");
    expect(fn("approve_supplier_bill")).not.toContain("has_org_role(ARRAY['admin'])");
  });
  it("forward-only guards for every role; a duplicate ref is refused", () => {
    expect(body).toContain("CREATE TRIGGER supplier_bills_guard BEFORE UPDATE OR DELETE ON public.supplier_bills");
    expect(body).toContain("CREATE TRIGGER supplier_bill_lines_guard BEFORE UPDATE OR DELETE ON public.supplier_bill_lines");
    expect(fn("enter_supplier_bill")).toContain("HINT = 'duplicate_ref'");
    expect(fn("void_supplier_bill")).toContain("HINT = 'has_credits'");
    expect(fn("reject_supplier_bill")).toContain("c.credits_bill_id = v_row.id AND c.status = 'approved'");
    expect(fn("reject_supplier_bill")).toContain("HINT = 'has_credits'");
  });
  it("the audit rows carry ids, states and flags, never amounts, refs or names", () => {
    const audits = body.match(/INSERT INTO security_audit\.audit_log[^;]*;/g) ?? [];
    expect(audits.length).toBe(4);
    for (const a of audits) expect(a).not.toMatch(/'(net|vat|total|supplier_ref|supplier_name|approve_reason|reject_reason|void_reason)'/);
  });
  it("rollback refuses while records exist and never deletes records", () => {
    expect(back).toContain("RAISE EXCEPTION 'p193 rollback: % supplier bill(s) or credit note(s) exist");
    expect(back).not.toMatch(/DELETE FROM|TRUNCATE/);
    expect(back.match(/DROP (TABLE|FUNCTION) IF EXISTS/g)?.length).toBe(10);
  });
  it("is registered in the release plan and the preflight; the Xero write-up exists and nothing calls Xero", () => {
    for (const f of ["supabase/release-plan.json", "supabase/verify/release_preflight.sql"]) {
      expect(read(f)).toContain("supabase/proposals/p193_supplier_bills.sql");
      expect(read(f)).toContain("supabase/proposals/p193_supplier_bills.rollback.sql");
    }
    expect(read("docs/plans/XERO_ACCPAY.md")).toContain("Type: ACCPAY");
    for (const f of ["lib/supplier-bills/store.ts", "lib/supplier-bills/match.ts", "lib/supplier-bills/bills.ts", "components/supplier-bills/bill-form.tsx", "components/supplier-bills/supplier-bills-screen.tsx"]) {
      expect(read(f)).not.toMatch(/integrations\/xero|fetch\(/);
    }
  });
});
