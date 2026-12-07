// Boundary: source pins for proposal p191 (goods in): the tables, append-only guards, the role and switch checks, the one existing table whose rows
// are written (purchase_orders' progress columns only), the rollback refusals and the release registration. Must not be loosened.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "../..");
const read = (f: string) => readFileSync(path.join(root, f), "utf8");
const sql = read("supabase/proposals/p191_goods_in.sql");
const back = read("supabase/proposals/p191_goods_in.rollback.sql");
/** The statements without comment lines (so a pin cannot be satisfied by a comment). */
const code = (text: string) => text.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
const body = code(sql);
const fn = (name: string) => {
  const start = body.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
  expect(start, name).toBeGreaterThan(-1);
  return body.slice(start, body.indexOf("$$;", body.indexOf("AS $$", start)) + 3);
};

describe("p191 tables", () => {
  it("two new tables, append-only shape, plain-uuid actors, restrict on the PO", () => {
    expect(body).toContain("CREATE TABLE IF NOT EXISTS public.goods_receipts (");
    expect(body).toContain("CREATE TABLE IF NOT EXISTS public.goods_receipt_lines (");
    expect(body).toMatch(/purchase_order_id\s+UUID NOT NULL REFERENCES public\.purchase_orders\(id\) ON DELETE RESTRICT/);
    expect(body).toMatch(/supplier_dn_attachment_id\s+UUID REFERENCES public\.document_attachments\(id\) ON DELETE SET NULL/);
    expect(body).toMatch(/inbound_email_id\s+UUID REFERENCES public\.inbound_emails\(id\) ON DELETE SET NULL/);
    // Track C's Microsoft Graph attachment id: text up to 1,024, no key yet (a later composite key on inbound_email_id, graph_attachment_id).
    expect(body).toMatch(/graph_attachment_id\s+TEXT CONSTRAINT goods_receipts_graph_attachment CHECK \(graph_attachment_id IS NULL OR char_length\(graph_attachment_id\) BETWEEN 1 AND 1024\),/);
    expect(body).not.toMatch(/graph_attachment_id[^,]*REFERENCES/);
    expect(body).not.toContain("inbound_email_attachment_id");
    // the Graph id goes with its email: a table rule, and the guard empties it when ON DELETE SET NULL empties the email
    expect(body).toContain("CONSTRAINT goods_receipts_attachment_with_email CHECK (graph_attachment_id IS NULL OR inbound_email_id IS NOT NULL)");
    expect(body).toContain("IF NEW.inbound_email_id IS NULL THEN\n    NEW.graph_attachment_id := NULL;");
    expect(body).not.toMatch(/(received_by|voided_by)\s+UUID[^,\n]*REFERENCES/);
    expect(body).toContain("CONSTRAINT goods_receipts_grn_unique UNIQUE (organization_id, grn_no)");
    expect(body).toContain("CONSTRAINT goods_receipts_request_unique UNIQUE (organization_id, request_id)");
    expect(body).toContain("CONSTRAINT goods_receipt_lines_one_per_line UNIQUE (goods_receipt_id, po_line_index)");
    expect(body).toContain("CHECK (qty_received > 0 AND qty_received <= 1000000)");
  });
  it("no existing table is altered; the only existing rows written are one purchase order's status, received_at, updated_at, updated_by", () => {
    expect(body.match(/ALTER TABLE/g)?.length).toBe(2);
    expect(body).toContain("ALTER TABLE public.goods_receipts ENABLE ROW LEVEL SECURITY");
    expect(body).toContain("ALTER TABLE public.goods_receipt_lines ENABLE ROW LEVEL SECURITY");
    expect(body).not.toMatch(/(INSERT INTO|DELETE FROM)\s+public\.(purchase_orders|document_attachments|inbound_emails|jobs|invoices|suppliers)\b/);
    const updates = body.match(/UPDATE public\.purchase_orders\s+SET[^;]*;/g) ?? [];
    expect(updates.length).toBe(2);
    for (const u of updates) {
      const set = u.slice(0, u.lastIndexOf("WHERE id"));
      const columns = [...set.matchAll(/(?:SET|,)\s+(\w+)\s*=/g)].map((m) => m[1]);
      expect(new Set(columns)).toEqual(new Set(["status", "received_at", "updated_at", "updated_by"]));
    }
    expect(body).not.toMatch(/UPDATE public\.(jobs|invoices|suppliers|document_attachments|inbound_emails)\b/);
  });
  it("row security: one select policy each, admin and office, purchase-orders section, select wrapped; no write grant or policy", () => {
    for (const t of ["goods_receipts", "goods_receipt_lines"]) {
      expect(body).toContain(`REVOKE ALL ON public.${t} FROM PUBLIC, anon, authenticated`);
      expect(body).toContain(`GRANT SELECT ON public.${t} TO authenticated`);
      expect(body).toContain(`CREATE POLICY "${t} rbac select" ON public.${t} FOR SELECT TO authenticated\n  USING (organization_id = (SELECT public.current_user_organization_id()) AND (SELECT public.has_org_role(ARRAY['admin', 'office'])) AND (SELECT public.section_allowed('purchase-orders')));`);
    }
    expect(body).not.toMatch(/CREATE POLICY[^;]*FOR (INSERT|UPDATE|DELETE|ALL)/);
    expect(body).not.toMatch(/GRANT (INSERT|UPDATE|DELETE|TRUNCATE|ALL)/);
  });
  it("same-company, support read-only and admin second-step triggers on both tables; no row-copy audit trigger", () => {
    for (const t of ["zz_same_org_purchase_order_id", "zz_same_org_supplier_dn_attachment_id", "zz_same_org_inbound_email_id", "zz_same_org_goods_receipt_id",
      "support_read_only", "admin_mfa", "goods_receipts_guard", "goods_receipt_lines_guard"]) expect(body).toContain(`CREATE TRIGGER ${t}`);
    expect(body.match(/CREATE TRIGGER support_read_only/g)?.length).toBe(2);
    expect(body.match(/CREATE TRIGGER admin_mfa/g)?.length).toBe(2);
    expect(body).not.toContain("log_row_change");
  });
  it("guards: a receipt only gains a void once (or loses a deleted link); lines never change; browser sessions never delete", () => {
    const head = fn("goods_receipts_guard");
    expect(head).toContain("ARRAY['voided_at', 'voided_by', 'void_reason', 'supplier_dn_attachment_id', 'inbound_email_id', 'graph_attachment_id']");
    expect(head).toContain("OLD.voided_at IS NULL");
    expect(head).toContain("NEW.supplier_dn_attachment_id IS NULL");
    expect(head).toContain("IN ('anon', 'authenticated')");
    expect(head).toContain("HINT = 'append_only'");
    const lines = fn("goods_receipt_lines_guard");
    expect(lines).toContain("NOT IN ('anon', 'authenticated')");
    expect(lines).toContain("HINT = 'append_only'");
  });
});

describe("p191 functions", () => {
  const browser = ["receive_purchase_order_lines", "receive_purchase_order_in_full", "void_goods_receipt"];
  it("every function is SECURITY DEFINER with search_path pg_catalog, public; the browser gets exactly three", () => {
    expect(body.match(/SECURITY DEFINER/g)?.length).toBe(8);
    expect(body.match(/SET search_path = pg_catalog, public/g)?.length).toBe(8);
    for (const f of browser) {
      expect(body).toMatch(new RegExp(`REVOKE ALL ON FUNCTION public\\.${f}\\([^)]*\\) FROM PUBLIC, anon;`));
      expect(body).toMatch(new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${f}\\([^)]*\\) TO authenticated;`));
    }
    expect(body.match(/GRANT EXECUTE ON FUNCTION/g)?.length).toBe(3);
    for (const f of ["goods_in_caller()", "goods_in_line_qty(JSONB)", "goods_receipts_guard()", "goods_receipt_lines_guard()"]) {
      expect(body).toContain(`REVOKE ALL ON FUNCTION public.${f} FROM PUBLIC, anon, authenticated`);
    }
    expect(body).toContain("REVOKE ALL ON FUNCTION public.goods_in_receive(UUID, JSONB, BOOLEAN, DATE, TEXT, UUID, UUID, TEXT, BOOLEAN, UUID) FROM PUBLIC, anon, authenticated");
  });
  it("the caller: second step first, admin or office, purchase-orders section, not support, not read-only, and the goods-in:on switch", () => {
    const caller = fn("goods_in_caller");
    expect(caller.indexOf("assert_privileged_aal")).toBeGreaterThan(-1);
    expect(caller.indexOf("assert_privileged_aal")).toBeLessThan(caller.indexOf("my_session"));
    expect(caller).toContain("public.has_org_role(ARRAY['admin', 'office'])");
    expect(caller).toContain("public.section_allowed('purchase-orders')");
    expect(caller).toContain("(v_session ->> 'support')");
    expect(caller).toContain("(v_session ->> 'read_only')");
    expect(caller).toContain("'goods-in:on' = ANY (s.hidden_nav)");
    expect(caller).toContain("HINT = 'switch_off'");
    expect(fn("goods_in_receive")).toContain("public.goods_in_caller()");
    expect(fn("void_goods_receipt")).toContain("public.goods_in_caller()");
  });
  it("receive: own-company PO locked, idempotent request id, receivable statuses, date window, over-delivery needs the tick, nothing written before every line passes", () => {
    const w = fn("goods_in_receive");
    expect(w).toContain("WHERE p.id = p_po AND p.organization_id = v_org FOR UPDATE");
    expect(w).toContain("g.request_id = p_request_id");
    expect(w).toContain("HINT = 'request_reused'");
    expect(w).toContain("NOT IN ('issued', 'sent', 'confirmed', 'partial_received')");
    expect(w).toContain("HINT = 'not_receivable'");
    expect(w).toContain("v_on > v_today OR v_on < v_today - 366");
    expect(w).toContain("HINT = 'over_received'");
    expect(w).toContain("a.purchase_order_id = p_po");
    expect(w).toContain("HINT = 'bad_attachment'");
    expect(w).toContain("HINT = 'bad_email'");
    expect(w).toContain("p_graph_attachment TEXT");
    // GRN numbers grow past 9999 (lpad alone would cut 10000 to "1000" and hit the unique key)
    expect(w).toContain("lpad(v_next::TEXT, greatest(4, length(v_next::TEXT)), '0')");
    expect(body).not.toMatch(/lpad\([^,]+,\s*4\s*,/);
    expect(w).toContain("p_graph_attachment IS NOT NULL AND (p_inbound_email IS NULL OR btrim(p_graph_attachment) = '' OR char_length(p_graph_attachment) > 1024)");
    expect(w).toContain("g.voided_at IS NULL");
    expect(w.indexOf("HINT = 'over_received'")).toBeLessThan(w.indexOf("INSERT INTO public.goods_receipts"));
    expect(w.indexOf("HINT = 'bad_qty'")).toBeLessThan(w.indexOf("INSERT INTO public.goods_receipts"));
    expect(w).toContain("pg_advisory_xact_lock(hashtextextended('goods_receipts:' || v_org::TEXT, 0))");
    expect(w).toContain("'received' ELSE 'partial_received'");
    expect(w).toContain("received_at = CASE WHEN v_after = 'received' THEN now() ELSE received_at END");
    expect(w).not.toMatch(/UPDATE public\.goods_receipts/);
  });
  it("void: latest only, while the PO still shows what the receipt set; puts the status before back", () => {
    const v = fn("void_goods_receipt");
    expect(v).toContain("HINT = 'not_latest'");
    expect(v).toContain("HINT = 'po_changed'");
    expect(v).toContain("HINT = 'already_voided'");
    expect(v).toContain("HINT = 'bad_reason'");
    expect(v).toContain("SET status = v_grn.po_status_before");
    expect(v).toContain("UPDATE public.goods_receipts SET voided_at = now(), voided_by = v_uid, void_reason = v_reason WHERE id = v_grn.id");
  });
  it("audit rows hold ids, numbers, states and quantities only (never the delivery note ref or a reason)", () => {
    const audits = body.match(/INSERT INTO security_audit\.audit_log[\s\S]*?;\n/g) ?? [];
    expect(audits.length).toBe(2);
    for (const a of audits) {
      expect(a).not.toMatch(/v_ref|supplier_dn_ref|v_reason|void_reason|description/);
    }
  });
  it("the ordered qty rule matches the app's (missing or unreadable is 1)", () => {
    expect(fn("goods_in_line_qty")).toContain("ELSE 1 END");
  });
});

describe("p191 rollback and registration", () => {
  it("rollback refuses while any receipt exists and drops only p191's objects", () => {
    const r = code(back);
    expect(r).toContain("RAISE EXCEPTION 'p191 rollback: % goods receipt(s) exist");
    expect(r.indexOf("RAISE EXCEPTION 'p191 rollback")).toBeLessThan(r.indexOf("DROP TABLE"));
    expect(r.indexOf("LOCK TABLE public.goods_receipts IN ACCESS EXCLUSIVE MODE")).toBeLessThan(r.indexOf("SELECT count(*) FROM public.goods_receipts"));
    expect(r.match(/DROP TABLE IF EXISTS/g)?.length).toBe(2);
    expect(r.match(/DROP FUNCTION IF EXISTS/g)?.length).toBe(8);
    expect(r).not.toMatch(/DELETE FROM|UPDATE public\.|ALTER TABLE/);
  });
  it("is registered as a proposal (plan and preflight) and is not a numbered phase", () => {
    const plan = JSON.parse(read("supabase/release-plan.json")) as { phases: { source: string }[]; other_proposals: { source: string; disposition: string }[] };
    const mine = plan.other_proposals.filter((p) => p.source.includes("p191_goods_in"));
    expect(mine.map((p) => p.source).sort()).toEqual(["supabase/proposals/p191_goods_in.rollback.sql", "supabase/proposals/p191_goods_in.sql"]);
    expect(mine.find((p) => p.source.endsWith("p191_goods_in.sql"))?.disposition).toContain("not applied anywhere hosted");
    expect(plan.phases.map((p) => p.source).join()).not.toContain("p191");
    const preflight = read("supabase/verify/release_preflight.sql");
    expect(preflight).toContain("'supabase/proposals/p191_goods_in.sql'");
    expect(preflight).toContain("'supabase/proposals/p191_goods_in.rollback.sql'");
  });
});
