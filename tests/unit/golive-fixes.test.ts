// Boundary: unit tests and source pins for go-live fixes (Workstreams A, B, C on neon/golive-fixes).
// Inputs: pure lib helpers, React hook render, and local SQL/component source files. Outputs: Vitest assertions.
// Must not change: never mocks away security checks or calls external services.
import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const uiState = vi.hoisted(() => ({
  company: "org-a",
  user: "user-1",
  loaded: true,
  localOnly: false,
  hiddenNav: [] as string[],
  navOrg: "org-a",
  navUser: "user-1",
  navList: [] as string[],
}));

vi.mock("@/lib/use-user", () => ({
  useUser: () => ({
    user: { id: uiState.user },
    profile: { organization_id: uiState.company },
  }),
}));

vi.mock("@/lib/org-settings", () => ({
  useOrgSettings: () => ({ loaded: uiState.loaded, localOnly: uiState.localOnly, hiddenNav: uiState.hiddenNav }),
  useConfirmedCompanyNavigation: () => ({ organizationId: uiState.navOrg, userId: uiState.navUser, hiddenNav: uiState.navList }),
}));

import { poComparison } from "@/lib/supplier-bills/match";
import { isUiV2Marker, UI_V2_OPT_OUT_MARKER, uiV2OffMarker, useCompanyUiSwitch } from "@/lib/use-company-ui-switch";

const root = path.resolve(__dirname, "../..");
const read = (f: string) => readFileSync(path.join(root, f), "utf8");

function readSwitch(marker: string, requiredFeature?: string): boolean {
  let value = false;
  function Probe() {
    value = useCompanyUiSwitch(marker, requiredFeature);
    return null;
  }
  renderToStaticMarkup(createElement(Probe));
  return value;
}

describe("Workstream A/B: money, mail, and PO/quote/invoice safety fixes", () => {
  it("poComparison clamps net billed value at 0p when credits exceed bills", () => {
    const cmp = poComparison([{ description: "Bar", qty: 10, unit_price: 5 }], true, BigInt(-1500), "20.00");
    expect(cmp).toEqual({ poNet: "50.00", billedBefore: "0.00", thisBill: "20.00", left: "30.00" });
  });

  it("invite-mail returns clear NO_PROVIDER error when company mail falls back to drafted/none", () => {
    const src = read("lib/integrations/invite-mail.ts");
    expect(src).toContain('provider === "none"');
    expect(src).toContain("NO_PROVIDER");
    expect(src).toContain("Connect Microsoft 365");
  });

  it("supplier-bills screen wires voidBillWithCredits behind an explicit human confirmation", () => {
    const src = read("components/supplier-bills/supplier-bills-screen.tsx");
    expect(src).toContain("voidBillWithCredits");
    expect(src).toContain('data-testid="void-with-credits-confirm"');
    expect(src).toContain("BILL_HINTS.has_credits");
    expect(src).toContain("Void bill and");
  });

  it("invoices onSent returns the promise and quotes guards askToSend and send-time validity", () => {
    const inv = read("app/(dashboard)/invoices/page.tsx");
    expect(inv).toContain("onSent: () => confirmInvoiceSent(invoice, false),");
    expect(inv).not.toContain("onSent: () => void confirmInvoiceSent(invoice, false),");

    const quotes = read("app/(dashboard)/quotes/page.tsx");
    expect(quotes).toContain("sendAskSeq");
    expect(quotes).toContain("withSendDate(rawBeforeDate, ready.fixValidUntil, latestProfile.defaultQuoteTerms, toDateInput(new Date()))");
  });

  it("purchase-orders gates direct Mark received when goods-in is off and live receipts exist", () => {
    const store = read("lib/goods-in/store.ts");
    expect(store).toContain("export async function purchaseOrdersWithReceipts(");
    const po = read("app/(dashboard)/purchase-orders/page.tsx");
    expect(po).toContain("purchaseOrdersWithReceipts");
    expect(po).toContain('status === "partial_received"');
    const docs = read("docs/FLAG_ROLLOUT.md");
    expect(docs).toContain("Do not turn `goods-in:on` OFF while purchase orders have open partial receipts");
  });
});

describe("Workstream B: SQL proposal lock timeouts, guards, rollbacks, and support isolation", () => {
  it("sets SET LOCAL lock_timeout = '5s' on p183, p184, p187, p191, p192, p193, p194, p196, p197, p198", () => {
    const files = [
      "supabase/proposals/p183_rollouts_new_design.sql",
      "supabase/proposals/p184_inbox_threading.sql",
      "supabase/proposals/p187_inbound_email_attachments.sql",
      "supabase/proposals/p191_goods_in.sql",
      "supabase/proposals/p192_material_certs.sql",
      "supabase/proposals/p193_supplier_bills.sql",
      "supabase/proposals/p194_supplier_quotes.sql",
      "supabase/proposals/p196_filed_documents.sql",
      "supabase/proposals/p197_quote_line_costing_hours.sql",
      "supabase/proposals/p198_complaints.sql",
    ];
    for (const f of files) {
      expect(read(f), f).toContain("SET LOCAL lock_timeout = '5s';");
    }
  });

  it("p192 and p194 rollbacks lock tables ACCESS EXCLUSIVE before counting rows", () => {
    const b192 = read("supabase/proposals/p192_material_certs.rollback.sql");
    expect(b192).toContain("LOCK TABLE public.material_certs IN ACCESS EXCLUSIVE MODE");
    const b194 = read("supabase/proposals/p194_supplier_quotes.rollback.sql");
    expect(b194).toContain("LOCK TABLE public.supplier_quotes IN ACCESS EXCLUSIVE MODE");
    expect(b194).toContain("LOCK TABLE public.supplier_quote_lines IN ACCESS EXCLUSIVE MODE");
  });

  it("p191 rollback refuses while p193 is installed and names p193 (not p192)", () => {
    const b191 = read("supabase/proposals/p191_goods_in.rollback.sql");
    expect(b191).toContain("to_regclass('public.supplier_bills') IS NOT NULL");
    expect(b191).toMatch(/p193/);
    expect(b191).not.toContain("p192 and p193");
  });

  it("p184 guards bounce_email_id same-org and validates constraints after COMMIT", () => {
    const p184 = read("supabase/proposals/p184_inbox_threading.sql");
    expect(p184).toContain("CREATE TRIGGER zz_same_org_bounce_email_id BEFORE INSERT OR UPDATE OF bounce_email_id, organization_id ON public.email_history");
    expect(p184).toContain("VALIDATE CONSTRAINT inbound_emails_kind_check;");
    const b184 = read("supabase/proposals/p184_inbox_threading.rollback.sql");
    expect(b184).toContain("DROP TRIGGER IF EXISTS zz_same_org_bounce_email_id ON public.email_history;");
  });

  it("p197 guard verifies 123 (quotes.customer_po) and exact patch anchors before altering quote_line_items", () => {
    const p197 = read("supabase/proposals/p197_quote_line_costing_hours.sql");
    expect(p197).toContain("column_name = 'customer_po'");
    expect(p197).toContain("position('customer_po' IN v_def) = 0");
    expect(p197).toContain("IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.quote_line_items'::regclass AND conname = 'quote_line_items_costing_hours_check')");
  });

  it("p196 and p198 block support sessions in storage SELECT policies and complaints_caller", () => {
    const p196 = read("supabase/proposals/p196_filed_documents.sql");
    expect(p196).toMatch(/"filed-documents org select"[\s\S]*?my_session\(\) ->> 'support'/);
    const p198 = read("supabase/proposals/p198_complaints.sql");
    expect(p198).toMatch(/"document-attachments complaints select"[\s\S]*?my_session\(\) ->> 'support'/);
    expect(p198).toContain("Support access cannot change complaints");
    expect(p198).toContain("ALTER TABLE public.document_attachments VALIDATE CONSTRAINT document_attachments_one_parent;");
  });

  it("p196 and p198 also exclude every support session from storage writes with a restrictive rule, and p196's table insert", () => {
    const p196 = read("supabase/proposals/p196_filed_documents.sql");
    expect(p196).toContain('"filed-documents no support" ON storage.objects AS RESTRICTIVE FOR ALL TO authenticated');
    expect(p196).toMatch(/"filed_documents rbac insert"[\s\S]*?my_session\(\) ->> 'support'/);
    expect(read("supabase/proposals/p196_filed_documents.rollback.sql")).toContain('DROP POLICY IF EXISTS "filed-documents no support"');
    const p198 = read("supabase/proposals/p198_complaints.sql");
    expect(p198).toContain('"document-attachments complaints no support" ON storage.objects AS RESTRICTIVE FOR ALL TO authenticated');
    expect(read("supabase/proposals/p198_complaints.rollback.sql")).toContain('DROP POLICY IF EXISTS "document-attachments complaints no support"');
  });

  it("p193 credit entry locks the purchase order before the credited bill", () => {
    const sql = read("supabase/proposals/p193_supplier_bills.sql");
    const enter = sql.slice(sql.indexOf("CREATE OR REPLACE FUNCTION public.enter_supplier_bill"), sql.indexOf("CREATE OR REPLACE FUNCTION public.approve_supplier_bill"));
    const poLock = "p.id = v_po_id AND p.organization_id = v_org FOR UPDATE;";
    const billLock = "b.id = p_credits_bill AND b.organization_id = v_org FOR SHARE;";
    expect(enter).toContain(poLock);
    expect(enter.indexOf(poLock)).toBeLessThan(enter.indexOf(billLock));
    expect(enter).toContain("v_credit.purchase_order_id IS DISTINCT FROM v_po_id");
  });

  it("p197 checks the column types, the whole CHECK and the full patch, not just a name or a mention", () => {
    const p197 = read("supabase/proposals/p197_quote_line_costing_hours.sql");
    expect(p197).toContain("format_type(atttypid, atttypmod) = 'numeric(10,4)'");
    expect(p197).toContain("pg_get_expr(c.conbin, c.conrelid) = pg_get_expr(e.conbin, e.conrelid)");
    expect(p197).toContain("incomplete or unexpected costing-hours patch");
  });
});

describe("Workstream C: UI v2 default ON with opt-out while keeping all feature switches strictly OFF", () => {
  it("classifies UI v2 markers and computes per-screen opt-out markers", () => {
    expect(isUiV2Marker("ui-dashboard-v2:on")).toBe(true);
    expect(isUiV2Marker("ui-admin-iso-v2:on")).toBe(true);
    expect(isUiV2Marker("inbox-flow:on")).toBe(false);
    expect(isUiV2Marker("reports:on")).toBe(false);
    expect(uiV2OffMarker("ui-dashboard-v2:on")).toBe("ui-dashboard-v2:off");
  });

  it("defaults UI v2 ON for empty/pending/failed settings, turns OFF only on confirmed opt-out, and keeps all 7 go-live switches OFF", () => {
    Object.assign(uiState, { company: "org-a", user: "user-1", loaded: true, localOnly: false, hiddenNav: [], navOrg: "org-a", navUser: "user-1", navList: [] });

    // Default ON for existing and new companies
    expect(readSwitch("ui-dashboard-v2:on")).toBe(true);
    expect(readSwitch("ui-jobs-v2:on")).toBe(true);

    // Zero old-look flash while pending or localOnly
    uiState.loaded = false;
    expect(readSwitch("ui-dashboard-v2:on")).toBe(true);
    uiState.loaded = true;
    uiState.localOnly = true;
    expect(readSwitch("ui-dashboard-v2:on")).toBe(true);
    uiState.localOnly = false;

    // Opt-out markers turn UI v2 OFF for confirmed company only
    uiState.navList = [UI_V2_OPT_OUT_MARKER];
    expect(readSwitch("ui-dashboard-v2:on")).toBe(false);
    expect(readSwitch("ui-jobs-v2:on")).toBe(false);
    uiState.company = "org-b"; // different company ignores org-a's opt-out
    expect(readSwitch("ui-dashboard-v2:on")).toBe(true);
    uiState.company = "org-a";

    // Per-screen opt-out turns only that screen OFF
    uiState.navList = ["ui-jobs-v2:off"];
    expect(readSwitch("ui-jobs-v2:on")).toBe(false);
    expect(readSwitch("ui-dashboard-v2:on")).toBe(true);

    // Reports stays strictly gated on reports:on
    uiState.hiddenNav = [];
    uiState.navList = [];
    expect(readSwitch("ui-reports-v2:on", "reports:on")).toBe(false);
    uiState.hiddenNav = ["reports:on"];
    uiState.navList = ["reports:on"];
    expect(readSwitch("ui-reports-v2:on", "reports:on")).toBe(true);
    uiState.navList = ["reports:on", UI_V2_OPT_OUT_MARKER];
    expect(readSwitch("ui-reports-v2:on", "reports:on")).toBe(false);

    // All 7 go-live feature switches remain strictly OFF by default
    uiState.hiddenNav = [];
    uiState.navList = [];
    for (const sw of [
      "inbox-flow:on",
      "book-from-costing:on",
      "complaints:on",
      "goods-in:on",
      "material-certs:on",
      "supplier-bills:on",
      "supplier-quotes:on",
    ]) {
      expect(readSwitch(sw), sw).toBe(false);
    }
  });
});
