// Boundary: source pins for proposal p193 (supplier bills): the tables, the forward-only guards, the role and switch checks, that no existing
// table is written, that nothing pays, posts or calls out, the match rules' tolerances, the rollback refusals and the release registration.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { GOODS_IN_HINTS } from "@/lib/goods-in/receipts";
import { BILL_HINTS } from "@/lib/supplier-bills/bills";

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
    // the Graph id goes with its email: a table rule, and the guard empties it when ON DELETE SET NULL empties the email
    expect(body).toContain("CONSTRAINT supplier_bills_attachment_with_email CHECK (graph_attachment_id IS NULL OR inbound_email_id IS NOT NULL)");
    expect(body).toContain("IF NEW.inbound_email_id IS NULL THEN\n    NEW.graph_attachment_id := NULL;");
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
    expect(body.match(/GRANT EXECUTE ON FUNCTION/g)?.length).toBe(5); // enter, approve, reject, void, and void_supplier_bill_with_credits
    for (const f of ["enter_supplier_bill", "approve_supplier_bill", "reject_supplier_bill", "void_supplier_bill", "void_supplier_bill_with_credits"]) {
      expect(body).toMatch(new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${f}\\(`));
      const s = body.indexOf(`CREATE OR REPLACE FUNCTION public.${f}(`);
      expect(body.slice(s, body.indexOf("BEGIN", s))).toContain("public.supplier_bills_caller()");
    }
    expect(body).toContain("REVOKE ALL ON FUNCTION public.supplier_bill_flags(UUID, TEXT, UUID, UUID, NUMERIC, NUMERIC, JSONB, UUID) FROM PUBLIC, anon, authenticated;");
    expect(body.match(/SECURITY DEFINER\s+SET search_path = pg_catalog, public/g)?.length).toBe(10);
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
  it("the match: tolerances, the fixed order, and approval needs a reason for every flag, no_po included", () => {
    const flags = fn("supplier_bill_flags");
    // a credit note naming neither a PO nor a bill is flagged no_po (approve only with a reason)
    expect(flags).toContain("IF p_kind = 'credit' AND p_po IS NULL AND p_credits IS NULL THEN");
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
    expect(approve).toContain("ARRAY['no_po', 'no_line_match', 'not_on_po', 'no_receipt', 'qty_over_received', 'price_differs', 'over_po_total', 'total_differs',");
    expect(approve).toContain("HINT = 'needs_reason'");
    expect(approve).toContain("HINT = 'needs_line_match_confirm'");
    expect(approve).toContain("FOR UPDATE");
    expect(read("lib/supplier-bills/match.ts")).toContain("export const BLOCKING_FLAGS: readonly MatchFlag[] = MATCH_FLAGS;");
  });
  it("Neon's round: lump-sum POs, unlinked lines' VAT, credit room on net, VAT and total, a credit on its bill's PO", () => {
    const flags = fn("supplier_bill_flags");
    expect(flags).toContain("v_po_net := coalesce(round(v_po.total_value, 2), 0);");
    expect(flags).toContain("v_other := CASE WHEN NOT coalesce(v_po.vat_enabled, FALSE) THEN 0 WHEN v_po_lines = 0 THEN 20 WHEN v_po_rates = 1 THEN v_po_rate END;");
    expect(flags).toContain("IF v_linked = 0 THEN");
    expect(flags).toContain("IF jsonb_typeof(v_line -> 'po_line') IS DISTINCT FROM 'number' THEN");
    expect(flags).not.toContain("jsonb_typeof(v_line -> 'po_line') <> 'number'");
    expect(flags).toContain("IF p_net > coalesce(v_room_net, 0) OR p_vat > coalesce(v_room_vat, 0) OR p_net + p_vat > coalesce(v_room_net, 0) + coalesce(v_room_vat, 0) THEN");
    const enter = fn("enter_supplier_bill");
    expect(enter).toContain("OR (p_po IS NOT NULL AND p_po IS DISTINCT FROM v_credit.purchase_order_id) THEN");
    expect(enter).toContain("b.id = p_credits_bill AND b.organization_id = v_org FOR SHARE;");
    // a retry with changed figures is refused, never handed the first bill
    expect(enter).toContain("OR v_row.net IS DISTINCT FROM p_net OR v_row.vat IS DISTINCT FROM p_vat OR v_row.total IS DISTINCT FROM p_total");
    // ChatGPT M1: a credit note's qty on a PO line is checked against what is billed on it (this credit left out)
    expect(flags).toContain("IF p_kind = 'credit' AND p_po IS NOT NULL THEN");
    expect(flags).toContain("IF p_net > v_value AND NOT 'over_credited' = ANY (v_flags) THEN");
    expect(flags).toContain("ELSIF v_qty > v_received - greatest(v_billed, 0) THEN");
    expect(flags).toContain("IF (v_line ->> 'qty')::NUMERIC > v_billed AND NOT 'over_credited' = ANY (v_flags) THEN");
  });
  it("admin and office approve (Rhys: \"Office too\"): the same caller guard as the other writers, no extra role check", () => {
    expect(body).not.toContain("admin_only");
    expect(fn("approve_supplier_bill")).not.toContain("has_org_role(ARRAY['admin'])");
  });
  it("a bill and its credit notes can be voided together (no permanent deadlock), and a negative billed value never widens the PO's value", () => {
    const v = fn("void_supplier_bill_with_credits");
    expect(v).toContain("public.supplier_bills_caller()");
    expect(v).toContain("c.credits_bill_id = p_bill");
    // Canonical lock order: purchase_orders locked BEFORE supplier_bills FOR UPDATE (prevents AB-BA deadlocks with approve/void/goods_receipt).
    expect(v.indexOf("FROM public.purchase_orders p WHERE p.id = v_po_id FOR UPDATE")).toBeLessThan(v.indexOf("b.id = p_bill AND b.organization_id = v_org AND b.kind = 'bill' FOR UPDATE"));
    // Over-credited/cross-line guard: if voided credits exceed the bill's own qty on any PO line, verify remaining billed <= received.
    expect(v).toContain("IF v_credit_qty > v_bill_qty THEN");
    expect(v).toContain("HINT = 'credit_needed'");
    expect(v.indexOf("v_c.id")).toBeLessThan(v.indexOf("WHERE id = p_bill RETURNING"));
    expect(body).toContain("v_value := greatest(v_value, 0);");
    expect(back).toContain("DROP FUNCTION IF EXISTS public.void_supplier_bill_with_credits(UUID, TEXT);");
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
    expect(audits.length).toBe(6); // void_supplier_bill_with_credits writes two (each credit note, then the bill)
    for (const a of audits) expect(a).not.toMatch(/'(net|vat|total|supplier_ref|supplier_name|approve_reason|reject_reason|void_reason)'/);
  });
  it("rollback refuses while records exist and never deletes records", () => {
    expect(back.indexOf("LOCK TABLE public.supplier_bills IN ACCESS EXCLUSIVE MODE")).toBeGreaterThan(-1);
    expect(back.indexOf("LOCK TABLE public.supplier_bills IN ACCESS EXCLUSIVE MODE")).toBeLessThan(back.indexOf("SELECT count(*) FROM public.supplier_bills'"));
    expect(back.indexOf("LOCK TABLE public.supplier_bill_lines IN ACCESS EXCLUSIVE MODE")).toBeLessThan(back.indexOf("SELECT count(*) FROM public.supplier_bill_lines'"));
    expect(back).toContain("RAISE EXCEPTION 'p193 rollback: % supplier bill(s) or credit note(s) exist");
    expect(back).not.toMatch(/DELETE FROM|TRUNCATE/);
    expect(back.match(/DROP (TABLE|FUNCTION) IF EXISTS/g)?.length).toBe(12);
  });
  it("a goods receipt can't be voided while approved bills rely on its goods (trigger on goods_receipts, refused bills_matched)", () => {
    const g = fn("goods_receipts_bills_guard");
    expect(body).toContain("CREATE TRIGGER zz_goods_receipts_bills_guard BEFORE UPDATE ON public.goods_receipts");
    // only a void going in (voided_at empty to set) is looked at
    expect(g).toContain("IF NOT (OLD.voided_at IS NULL AND NEW.voided_at IS NOT NULL) THEN");
    // what the other, live receipts hold, against what approved bills less approved credit notes have billed, per PO line on the receipt
    expect(g).toContain("g.voided_at IS NULL AND g.id <> OLD.id AND l.po_line_index = v_line.po_line_index");
    expect(g).toContain("b.status = 'approved' AND bl.po_line_index = v_line.po_line_index");
    expect(g).toContain("IF v_billed > v_received THEN");
    expect(g).toContain("HINT = 'bills_matched'");
    // voiding an approved credit note raises what is billed again: the same per-line check, with PO locked first (canonical lock order)
    const v = fn("void_supplier_bill");
    expect(v).toContain("IF v_row.kind = 'credit' AND v_row.status = 'approved' AND v_row.purchase_order_id IS NOT NULL THEN");
    expect(v).toContain("FROM public.purchase_orders p WHERE p.id = v_po_id FOR UPDATE");
    expect(v.indexOf("FROM public.purchase_orders p WHERE p.id = v_po_id FOR UPDATE")).toBeLessThan(v.indexOf("b.id = p_bill AND b.organization_id = v_org FOR UPDATE"));
    expect(v).toContain("g.voided_at IS NULL AND l.po_line_index = v_line.po_line_index");
    expect(v).toContain("AND b.id <> v_row.id");
    expect(v).toContain("IF v_billed > v_received THEN");
    expect(v).toContain("HINT = 'credit_needed'");
    expect(v).toContain("than was received. Book the goods in first.'");
    expect(BILL_HINTS.credit_needed).toBe("Voiding this credit note would put more billed than was received. Book the goods in first.");
    // it only reads: no write, no call out
    expect(g).not.toMatch(/INSERT INTO|UPDATE public|DELETE FROM/);
    expect(back).toContain("DROP TRIGGER IF EXISTS zz_goods_receipts_bills_guard ON public.goods_receipts");
    expect(back).toContain("IF to_regclass('public.goods_receipts') IS NOT NULL THEN"); // p191 absent: no table, no error
    expect(back).toContain("DROP FUNCTION IF EXISTS public.goods_receipts_bills_guard();");
    expect(GOODS_IN_HINTS.bills_matched).toMatch(/void or credit those bills first/i);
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
