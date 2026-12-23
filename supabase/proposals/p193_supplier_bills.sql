-- p193 (proposed release 193, Track F): supplier bills and credit notes, checked against the purchase order and the goods received (3-way match),
-- approved for payment (or rejected) by a person. Design: docs/plans/SUPPLIER_SIDE.md.
-- PROPOSAL ONLY. Not applied to production or to any hosted database. Not yet rehearsed: supabase/proposals/p193_supplier_bills.rehearsal.md is the plan.
-- Rollback: supabase/proposals/p193_supplier_bills.rollback.sql (refuses while any bill or credit note exists).
--
-- WHAT IT IS: a supplier's bill (or credit note) as a person typed or checked it: supplier, their ref, dates, net, VAT, total and lines (each
--   optionally one PO line by its index in purchase_orders.items, as p191). The match flags are worked out by the database when the bill is
--   entered and again when it is approved, from the PO's prices, value and VAT, the goods booked in (p191) and the bills already approved:
--     no_po              the bill names no PO, or a credit note names neither a PO nor a bill (approve only with a reason)
--     no_line_match      the bill is on a PO but no line is one of the PO's lines (no lines, or all not on the PO): approve only with the
--                        "approve without line match" tick, seeing PO v bill
--     not_on_po          a line is not one of the PO's lines (carriage, extras, a line not linked)
--     no_receipt         a billed PO line has nothing booked in
--     qty_over_received  a billed qty is more than booked in, less what approved bills already took (approved credit notes give it back)
--     price_differs      a unit price is more than 1% off the PO line's price, or the line more than 1 pound off qty x the PO price
--     over_po_total      this bill plus the approved bills, less the approved credit notes, comes to more than the PO's value plus 1%
--                        (a PO with no described lines, an imported lump sum, is valued at its total_value)
--     total_differs      the net differs from the sum of the lines by more than 1p
--     vat_differs        the VAT differs from the PO's VAT rates: on the lines (1p a line; a line not on the PO at the PO's rate, 0 with the
--                        PO's VAT off, and not checked when the PO's lines have different rates) or, with no lines, the PO's own VAT share (1p)
--     over_credited      a credit note credits more than is left on the bill it names, on the net, the VAT or the total (approved credit
--                        notes taken off), or gives back more qty on a PO line than is billed on it (approved bills less approved credit
--                        notes, this one left out), or credits more net than the PO has approved (approved bills less approved credit notes).
--                        An approved-anyway credit can still go past these, so the line check reads "billed" as at least zero.
--                        A credit note is on the same PO as the bill it names (hint bad_credit_link otherwise).
--   A duplicate supplier ref is refused (hint duplicate_ref). Approve with no flag is one click; any flag, no_po too, needs a reason,
--   stored with the flags at that moment ("Approve anyway"). Admin and office approve (Rhys: "Office too"); workshop never does.
--   "Approved" is a mark for whoever pays. NOTHING here pays, posts or sends anything, and nothing goes to Xero (docs/plans/XERO_ACCPAY.md).
-- INPUTS: none. OUTPUTS (all new):
--   public.supplier_bills, public.supplier_bill_lines        the bill as entered, its lines, its flags, its status and who did what.
--   public.supplier_bills_caller()                           internal guard (also refuses while the company switch supplier-bills:on is off).
--   public.supplier_bill_flags(org, kind, po, credits, net, vat, lines, exclude)   internal: the match flags for these figures.
--   public.supplier_bills_guard(), public.supplier_bill_lines_guard()     trigger functions: forward-only status, lines never change.
--   public.goods_receipts_bills_guard()     trigger function on goods_receipts (zz_goods_receipts_bills_guard): a goods receipt can't be voided while
--                                           approved bills rely on its goods (hint bills_matched); void or credit those bills first, then void the receipt.
--   public.enter_supplier_bill(...), public.approve_supplier_bill(bill, reason, without_line_match), public.reject_supplier_bill(bill, reason),
--   public.void_supplier_bill(bill, reason), public.void_supplier_bill_with_credits(bill, reason) (a bill and the credit notes naming it, voided together)
-- WHO: admin and office with the purchase-orders section (approve too). Not workshop or viewer, not support, not read-only.
-- NEEDS: p191 (goods receipts) and p196 (filed documents) applied first.
-- MUST NOT CHANGE: any existing table, column, policy, trigger, function or grant. No money is written anywhere but these two new tables, and
--   only as a person entered it. The audit rows carry ids, states and flags, never amounts or refs.
-- NOTE for the data wipe: OPERATIONAL data, deleted before purchase_orders, suppliers, filed_documents and document_attachments.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $needs$
BEGIN
  IF to_regclass('public.purchase_orders') IS NULL OR to_regclass('public.suppliers') IS NULL OR to_regclass('public.document_attachments') IS NULL
     OR to_regclass('public.inbound_emails') IS NULL OR to_regclass('public.organization_settings') IS NULL
     OR to_regclass('public.goods_receipts') IS NULL OR to_regclass('public.goods_receipt_lines') IS NULL OR to_regclass('public.filed_documents') IS NULL
     OR to_regprocedure('public.assert_privileged_aal()') IS NULL OR to_regprocedure('public.my_session()') IS NULL
     OR to_regprocedure('public.has_org_role(text[])') IS NULL OR to_regprocedure('public.section_allowed(text)') IS NULL
     OR to_regprocedure('public.enforce_same_org_parent()') IS NULL OR to_regprocedure('public.support_readonly_guard()') IS NULL
     OR to_regprocedure('public.require_admin_mfa_guard()') IS NULL OR to_regprocedure('public.goods_in_line_qty(jsonb)') IS NULL THEN
    RAISE EXCEPTION 'p193 needs purchase_orders, suppliers, document_attachments (067), inbound_emails (031), p191 goods receipts, p196 filed documents and the access helpers';
  END IF;
END
$needs$;

CREATE TABLE IF NOT EXISTS public.supplier_bills (
  id                           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id              UUID NOT NULL REFERENCES public.organizations(id),
  kind                         TEXT NOT NULL CONSTRAINT supplier_bills_kind CHECK (kind IN ('bill', 'credit')),
  supplier_id                  UUID REFERENCES public.suppliers(id) ON DELETE SET NULL,
  supplier_name                TEXT NOT NULL CONSTRAINT supplier_bills_supplier_name CHECK (char_length(supplier_name) BETWEEN 1 AND 200),
  supplier_ref                 TEXT NOT NULL CONSTRAINT supplier_bills_supplier_ref CHECK (char_length(supplier_ref) BETWEEN 1 AND 100),
  bill_date                    DATE NOT NULL,
  due_date                     DATE CONSTRAINT supplier_bills_due CHECK (due_date IS NULL OR due_date >= bill_date),
  purchase_order_id            UUID REFERENCES public.purchase_orders(id) ON DELETE RESTRICT,
  credits_bill_id              UUID REFERENCES public.supplier_bills(id) ON DELETE RESTRICT,
  net                          NUMERIC(14,2) NOT NULL CONSTRAINT supplier_bills_net CHECK (net >= 0 AND net <= 10000000),
  vat                          NUMERIC(14,2) NOT NULL CONSTRAINT supplier_bills_vat CHECK (vat >= 0 AND vat <= 10000000),
  total                        NUMERIC(14,2) NOT NULL,
  match_flags                  TEXT[] NOT NULL DEFAULT '{}',
  filed_document_id            UUID REFERENCES public.filed_documents(id) ON DELETE SET NULL,
  po_attachment_id             UUID REFERENCES public.document_attachments(id) ON DELETE SET NULL,
  inbound_email_id             UUID REFERENCES public.inbound_emails(id) ON DELETE SET NULL,
  -- Track C's attachment: its Microsoft Graph id (text, up to 1,024), kept only with an email of this company. No key yet: Track C's
  -- inbound_email_attachments is unique on (inbound_email_id, graph_attachment_id), and a later proposal adds that composite key.
  graph_attachment_id          TEXT CONSTRAINT supplier_bills_graph_attachment CHECK (graph_attachment_id IS NULL OR char_length(graph_attachment_id) BETWEEN 1 AND 1024),
  CONSTRAINT supplier_bills_attachment_with_email CHECK (graph_attachment_id IS NULL OR inbound_email_id IS NOT NULL),
  status                       TEXT NOT NULL CONSTRAINT supplier_bills_status CHECK (status IN ('entered', 'approved', 'rejected', 'void')),
  request_id                   UUID NOT NULL,
  entered_by                   UUID NOT NULL,
  entered_at                   TIMESTAMPTZ NOT NULL DEFAULT now(),
  approved_by                  UUID,
  approved_at                  TIMESTAMPTZ,
  approved_flags               TEXT[],
  approve_reason               TEXT CONSTRAINT supplier_bills_approve_reason CHECK (approve_reason IS NULL OR char_length(approve_reason) BETWEEN 3 AND 500),
  rejected_by                  UUID,
  rejected_at                  TIMESTAMPTZ,
  reject_reason                TEXT CONSTRAINT supplier_bills_reject_reason CHECK (reject_reason IS NULL OR char_length(reject_reason) BETWEEN 3 AND 500),
  voided_by                    UUID,
  voided_at                    TIMESTAMPTZ,
  void_reason                  TEXT CONSTRAINT supplier_bills_void_reason CHECK (void_reason IS NULL OR char_length(void_reason) BETWEEN 3 AND 500),
  CONSTRAINT supplier_bills_total CHECK (total = net + vat),
  CONSTRAINT supplier_bills_credit_link CHECK (credits_bill_id IS NULL OR kind = 'credit'),
  CONSTRAINT supplier_bills_request_unique UNIQUE (organization_id, request_id),
  CONSTRAINT supplier_bills_flags_known CHECK (match_flags <@ ARRAY['no_po', 'no_line_match', 'not_on_po', 'no_receipt', 'qty_over_received', 'price_differs',
                                                                    'over_po_total', 'total_differs', 'vat_differs', 'over_credited']::TEXT[]),
  CONSTRAINT supplier_bills_who_fits CHECK ((approved_at IS NULL) = (approved_by IS NULL) AND (approved_at IS NULL) = (approved_flags IS NULL)
    AND (rejected_at IS NULL) = (rejected_by IS NULL) AND (rejected_at IS NULL) = (reject_reason IS NULL)
    AND (voided_at IS NULL) = (voided_by IS NULL) AND (voided_at IS NULL) = (void_reason IS NULL)
    AND (approve_reason IS NULL OR approved_at IS NOT NULL)),
  CONSTRAINT supplier_bills_status_fits CHECK (
    (status = 'entered' AND approved_at IS NULL AND rejected_at IS NULL AND voided_at IS NULL)
    OR (status = 'approved' AND approved_at IS NOT NULL AND rejected_at IS NULL AND voided_at IS NULL)
    OR (status = 'rejected' AND rejected_at IS NOT NULL AND approved_at IS NULL AND voided_at IS NULL)
    OR (status = 'void' AND voided_at IS NOT NULL AND NOT (approved_at IS NOT NULL AND rejected_at IS NOT NULL)))
);
-- The same supplier ref can't be entered twice while the first is live (entered or approved). A rejected or void bill frees its ref.
CREATE UNIQUE INDEX IF NOT EXISTS supplier_bills_ref_unique ON public.supplier_bills (organization_id, kind, lower(supplier_name), lower(supplier_ref))
  WHERE status IN ('entered', 'approved');
CREATE INDEX IF NOT EXISTS idx_supplier_bills_po ON public.supplier_bills (purchase_order_id) WHERE purchase_order_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_supplier_bills_supplier ON public.supplier_bills (organization_id, lower(supplier_name), bill_date);
CREATE INDEX IF NOT EXISTS idx_supplier_bills_credits ON public.supplier_bills (credits_bill_id) WHERE credits_bill_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.supplier_bill_lines (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id    UUID NOT NULL REFERENCES public.organizations(id),
  supplier_bill_id   UUID NOT NULL REFERENCES public.supplier_bills(id) ON DELETE RESTRICT,
  line_no            INTEGER NOT NULL CONSTRAINT supplier_bill_lines_no CHECK (line_no BETWEEN 0 AND 99),
  purchase_order_id  UUID REFERENCES public.purchase_orders(id) ON DELETE RESTRICT,
  po_line_index      INTEGER CONSTRAINT supplier_bill_lines_po_line CHECK (po_line_index IS NULL OR po_line_index BETWEEN 0 AND 49),
  description        TEXT NOT NULL CONSTRAINT supplier_bill_lines_description CHECK (char_length(description) BETWEEN 1 AND 500),
  qty                NUMERIC(14,3) NOT NULL CONSTRAINT supplier_bill_lines_qty CHECK (qty > 0 AND qty <= 1000000),
  unit_price         NUMERIC(14,4) NOT NULL CONSTRAINT supplier_bill_lines_price CHECK (unit_price >= 0 AND unit_price <= 10000000),
  net                NUMERIC(14,2) NOT NULL,
  CONSTRAINT supplier_bill_lines_net CHECK (net = round(qty * unit_price, 2)),
  CONSTRAINT supplier_bill_lines_po_fits CHECK ((po_line_index IS NULL) OR (purchase_order_id IS NOT NULL)),
  CONSTRAINT supplier_bill_lines_one_no UNIQUE (supplier_bill_id, line_no)
);
CREATE UNIQUE INDEX IF NOT EXISTS supplier_bill_lines_one_po_line ON public.supplier_bill_lines (supplier_bill_id, po_line_index) WHERE po_line_index IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_supplier_bill_lines_po ON public.supplier_bill_lines (purchase_order_id, po_line_index) WHERE purchase_order_id IS NOT NULL;

ALTER TABLE public.supplier_bills ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.supplier_bill_lines ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.supplier_bills FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.supplier_bill_lines FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.supplier_bills TO authenticated;
GRANT SELECT ON public.supplier_bill_lines TO authenticated;
DROP POLICY IF EXISTS "supplier_bills rbac select" ON public.supplier_bills;
CREATE POLICY "supplier_bills rbac select" ON public.supplier_bills FOR SELECT TO authenticated
  USING (organization_id = (SELECT public.current_user_organization_id()) AND (SELECT public.has_org_role(ARRAY['admin', 'office'])) AND (SELECT public.section_allowed('purchase-orders')));
DROP POLICY IF EXISTS "supplier_bill_lines rbac select" ON public.supplier_bill_lines;
CREATE POLICY "supplier_bill_lines rbac select" ON public.supplier_bill_lines FOR SELECT TO authenticated
  USING (organization_id = (SELECT public.current_user_organization_id()) AND (SELECT public.has_org_role(ARRAY['admin', 'office'])) AND (SELECT public.section_allowed('purchase-orders')));

DROP TRIGGER IF EXISTS zz_same_org_supplier_id ON public.supplier_bills;
CREATE TRIGGER zz_same_org_supplier_id BEFORE INSERT OR UPDATE ON public.supplier_bills
  FOR EACH ROW EXECUTE FUNCTION public.enforce_same_org_parent('suppliers', 'supplier_id');
DROP TRIGGER IF EXISTS zz_same_org_purchase_order_id ON public.supplier_bills;
CREATE TRIGGER zz_same_org_purchase_order_id BEFORE INSERT OR UPDATE ON public.supplier_bills
  FOR EACH ROW EXECUTE FUNCTION public.enforce_same_org_parent('purchase_orders', 'purchase_order_id');
DROP TRIGGER IF EXISTS zz_same_org_credits_bill_id ON public.supplier_bills;
CREATE TRIGGER zz_same_org_credits_bill_id BEFORE INSERT OR UPDATE ON public.supplier_bills
  FOR EACH ROW EXECUTE FUNCTION public.enforce_same_org_parent('supplier_bills', 'credits_bill_id');
DROP TRIGGER IF EXISTS zz_same_org_filed_document_id ON public.supplier_bills;
CREATE TRIGGER zz_same_org_filed_document_id BEFORE INSERT OR UPDATE ON public.supplier_bills
  FOR EACH ROW EXECUTE FUNCTION public.enforce_same_org_parent('filed_documents', 'filed_document_id');
DROP TRIGGER IF EXISTS zz_same_org_po_attachment_id ON public.supplier_bills;
CREATE TRIGGER zz_same_org_po_attachment_id BEFORE INSERT OR UPDATE ON public.supplier_bills
  FOR EACH ROW EXECUTE FUNCTION public.enforce_same_org_parent('document_attachments', 'po_attachment_id');
DROP TRIGGER IF EXISTS zz_same_org_inbound_email_id ON public.supplier_bills;
CREATE TRIGGER zz_same_org_inbound_email_id BEFORE INSERT OR UPDATE ON public.supplier_bills
  FOR EACH ROW EXECUTE FUNCTION public.enforce_same_org_parent('inbound_emails', 'inbound_email_id');
DROP TRIGGER IF EXISTS zz_same_org_supplier_bill_id ON public.supplier_bill_lines;
CREATE TRIGGER zz_same_org_supplier_bill_id BEFORE INSERT OR UPDATE ON public.supplier_bill_lines
  FOR EACH ROW EXECUTE FUNCTION public.enforce_same_org_parent('supplier_bills', 'supplier_bill_id');
DROP TRIGGER IF EXISTS zz_same_org_purchase_order_id ON public.supplier_bill_lines;
CREATE TRIGGER zz_same_org_purchase_order_id BEFORE INSERT OR UPDATE ON public.supplier_bill_lines
  FOR EACH ROW EXECUTE FUNCTION public.enforce_same_org_parent('purchase_orders', 'purchase_order_id');
DROP TRIGGER IF EXISTS support_read_only ON public.supplier_bills;
CREATE TRIGGER support_read_only BEFORE INSERT OR UPDATE OR DELETE ON public.supplier_bills
  FOR EACH STATEMENT EXECUTE FUNCTION public.support_readonly_guard();
DROP TRIGGER IF EXISTS support_read_only ON public.supplier_bill_lines;
CREATE TRIGGER support_read_only BEFORE INSERT OR UPDATE OR DELETE ON public.supplier_bill_lines
  FOR EACH STATEMENT EXECUTE FUNCTION public.support_readonly_guard();
DROP TRIGGER IF EXISTS admin_mfa ON public.supplier_bills;
CREATE TRIGGER admin_mfa BEFORE INSERT OR UPDATE OR DELETE ON public.supplier_bills
  FOR EACH STATEMENT EXECUTE FUNCTION public.require_admin_mfa_guard();
DROP TRIGGER IF EXISTS admin_mfa ON public.supplier_bill_lines;
CREATE TRIGGER admin_mfa BEFORE INSERT OR UPDATE OR DELETE ON public.supplier_bill_lines
  FOR EACH STATEMENT EXECUTE FUNCTION public.require_admin_mfa_guard();

-- ---- Forward-only guards (every role) -----------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.supplier_bills_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_links CONSTANT TEXT[] := ARRAY['supplier_id', 'filed_document_id', 'po_attachment_id', 'inbound_email_id', 'graph_attachment_id'];
  v_steps CONSTANT TEXT[] := ARRAY['status', 'approved_by', 'approved_at', 'approved_flags', 'approve_reason', 'rejected_by', 'rejected_at', 'reject_reason',
                                   'voided_by', 'voided_at', 'void_reason'];
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF coalesce(nullif(current_setting('role', TRUE), 'none'), session_user::TEXT) IN ('anon', 'authenticated') THEN
      RAISE EXCEPTION 'Supplier bills cannot be deleted; void it instead.' USING ERRCODE = '42501', HINT = 'append_only';
    END IF;
    RETURN OLD;
  END IF;
  -- The email went (inbound_email_id emptied by ON DELETE SET NULL): its Graph attachment id goes with it, so an attachment id is never
  -- kept without its email.
  IF NEW.inbound_email_id IS NULL THEN
    NEW.graph_attachment_id := NULL;
  END IF;
  IF (to_jsonb(NEW) - v_links - v_steps) = (to_jsonb(OLD) - v_links - v_steps)
     AND (NEW.supplier_id IS NOT DISTINCT FROM OLD.supplier_id OR NEW.supplier_id IS NULL)
     AND (NEW.filed_document_id IS NOT DISTINCT FROM OLD.filed_document_id OR NEW.filed_document_id IS NULL)
     AND (NEW.po_attachment_id IS NOT DISTINCT FROM OLD.po_attachment_id OR NEW.po_attachment_id IS NULL)
     AND (NEW.inbound_email_id IS NOT DISTINCT FROM OLD.inbound_email_id OR NEW.inbound_email_id IS NULL)
     AND (NEW.graph_attachment_id IS NOT DISTINCT FROM OLD.graph_attachment_id OR (NEW.graph_attachment_id IS NULL AND NEW.inbound_email_id IS NULL))
     AND (
       -- only a link emptied (ON DELETE SET NULL)
       (to_jsonb(NEW) - v_links) = (to_jsonb(OLD) - v_links)
       -- entered -> approved or rejected
       OR (OLD.status = 'entered' AND NEW.status IN ('approved', 'rejected'))
       -- entered, approved or rejected -> void (the decision before it is kept)
       OR (OLD.status IN ('entered', 'approved', 'rejected') AND NEW.status = 'void'
           AND NEW.approved_at IS NOT DISTINCT FROM OLD.approved_at AND NEW.approved_by IS NOT DISTINCT FROM OLD.approved_by
           AND NEW.approved_flags IS NOT DISTINCT FROM OLD.approved_flags AND NEW.approve_reason IS NOT DISTINCT FROM OLD.approve_reason
           AND NEW.rejected_at IS NOT DISTINCT FROM OLD.rejected_at AND NEW.rejected_by IS NOT DISTINCT FROM OLD.rejected_by
           AND NEW.reject_reason IS NOT DISTINCT FROM OLD.reject_reason)) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'A supplier bill only moves forward (entered, approved or rejected, void) and is never edited.' USING ERRCODE = '42501', HINT = 'append_only';
END
$$;
REVOKE ALL ON FUNCTION public.supplier_bills_guard() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS supplier_bills_guard ON public.supplier_bills;
CREATE TRIGGER supplier_bills_guard BEFORE UPDATE OR DELETE ON public.supplier_bills
  FOR EACH ROW EXECUTE FUNCTION public.supplier_bills_guard();

CREATE OR REPLACE FUNCTION public.supplier_bill_lines_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF TG_OP = 'DELETE' AND coalesce(nullif(current_setting('role', TRUE), 'none'), session_user::TEXT) NOT IN ('anon', 'authenticated') THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'Supplier bill lines are never changed; void the bill and enter it again.' USING ERRCODE = '42501', HINT = 'append_only';
END
$$;
REVOKE ALL ON FUNCTION public.supplier_bill_lines_guard() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS supplier_bill_lines_guard ON public.supplier_bill_lines;
CREATE TRIGGER supplier_bill_lines_guard BEFORE UPDATE OR DELETE ON public.supplier_bill_lines
  FOR EACH ROW EXECUTE FUNCTION public.supplier_bill_lines_guard();

-- A goods receipt can't be voided from under an approved bill. The match is computed when a bill is entered and again when it is approved, and
-- an approved bill keeps the flags it was approved with, so voiding the receipt afterwards would leave an approval whose goods are no longer
-- received. For each PO line on the receipt: what the other, non-void receipts hold must still cover what approved bills (less approved credit
-- notes) have billed on that line, or the void is refused. Bills not yet approved are re-checked at approve (the void just shows as no_receipt or
-- qty_over_received), so they do not block. p191's void takes the PO row lock first and so does approve: the two cannot interleave.
CREATE OR REPLACE FUNCTION public.goods_receipts_bills_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_line     RECORD;
  v_received NUMERIC;
  v_billed   NUMERIC;
BEGIN
  IF NOT (OLD.voided_at IS NULL AND NEW.voided_at IS NOT NULL) THEN
    RETURN NEW;
  END IF;
  FOR v_line IN SELECT DISTINCT l.po_line_index FROM public.goods_receipt_lines l WHERE l.goods_receipt_id = OLD.id LOOP
    SELECT coalesce(sum(l.qty_received), 0) INTO v_received
      FROM public.goods_receipt_lines l JOIN public.goods_receipts g ON g.id = l.goods_receipt_id
     WHERE g.purchase_order_id = OLD.purchase_order_id AND g.voided_at IS NULL AND g.id <> OLD.id AND l.po_line_index = v_line.po_line_index;
    SELECT coalesce(sum(CASE WHEN b.kind = 'bill' THEN bl.qty ELSE -bl.qty END), 0) INTO v_billed
      FROM public.supplier_bill_lines bl JOIN public.supplier_bills b ON b.id = bl.supplier_bill_id
     WHERE b.purchase_order_id = OLD.purchase_order_id AND b.status = 'approved' AND bl.po_line_index = v_line.po_line_index;
    IF v_billed > v_received THEN
      RAISE EXCEPTION 'Bills have been approved against these goods. Void or credit those bills first, then void the goods receipt.'
        USING ERRCODE = '55000', HINT = 'bills_matched';
    END IF;
  END LOOP;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION public.goods_receipts_bills_guard() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS zz_goods_receipts_bills_guard ON public.goods_receipts;
CREATE TRIGGER zz_goods_receipts_bills_guard BEFORE UPDATE ON public.goods_receipts
  FOR EACH ROW EXECUTE FUNCTION public.goods_receipts_bills_guard();

-- ---- Caller guard (internal) --------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.supplier_bills_caller()
RETURNS UUID
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org     UUID := public.current_user_organization_id();
  v_session JSONB;
BEGIN
  PERFORM public.assert_privileged_aal();
  SELECT public.my_session() INTO v_session;
  IF auth.uid() IS NULL OR v_org IS NULL OR NOT public.has_org_role(ARRAY['admin', 'office']) OR NOT public.section_allowed('purchase-orders')
     OR coalesce((v_session ->> 'support')::BOOLEAN, FALSE) OR coalesce((v_session ->> 'read_only')::BOOLEAN, FALSE) THEN
    RAISE EXCEPTION 'Not permitted' USING ERRCODE = '42501';
  END IF;
  IF NOT coalesce((SELECT 'supplier-bills:on' = ANY (s.hidden_nav) FROM public.organization_settings s WHERE s.organization_id = v_org), FALSE) THEN
    RAISE EXCEPTION 'Supplier bills is switched off for this company' USING ERRCODE = '42501', HINT = 'switch_off';
  END IF;
  RETURN v_org;
END
$$;
REVOKE ALL ON FUNCTION public.supplier_bills_caller() FROM PUBLIC, anon, authenticated;

-- ---- The 3-way match (internal; the same rules as lib/supplier-bills/match.ts) ------------------------------------------------------
-- p_lines: [{po_line: int|null, qty: numeric, unit_price: numeric, net: numeric}], already checked by the caller. p_credits: the bill a credit
-- note names (or NULL). p_exclude: a bill whose own approval must not count as "already billed" (the bill being approved).
CREATE OR REPLACE FUNCTION public.supplier_bill_flags(p_org UUID, p_kind TEXT, p_po UUID, p_credits UUID, p_net NUMERIC, p_vat NUMERIC, p_lines JSONB,
                                                      p_exclude UUID)
RETURNS TEXT[]
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_flags    TEXT[] := '{}';
  v_po       public.purchase_orders%ROWTYPE;
  v_line     JSONB;
  v_idx      INTEGER;
  v_qty      NUMERIC;
  v_item     JSONB;
  v_received NUMERIC;
  v_billed   NUMERIC;
  v_po_price NUMERIC;
  v_rate     NUMERIC;
  v_vat      NUMERIC := 0;
  v_vat_ok   BOOLEAN := TRUE;
  v_sum      NUMERIC := 0;
  v_count    INTEGER := 0;
  v_po_net   NUMERIC := 0;
  v_po_vat   NUMERIC := 0;
  v_value    NUMERIC := 0;
  v_linked   INTEGER := 0;
  v_po_lines INTEGER := 0;
  v_po_rates INTEGER := 0;
  v_po_rate  NUMERIC;
  v_other    NUMERIC;
  v_room_net NUMERIC;
  v_room_vat NUMERIC;
BEGIN
  FOR v_line IN SELECT v.el FROM jsonb_array_elements(coalesce(p_lines, '[]'::JSONB)) AS v(el) LOOP
    v_count := v_count + 1;
    v_sum := v_sum + (v_line ->> 'net')::NUMERIC;
    IF jsonb_typeof(v_line -> 'po_line') = 'number' THEN v_linked := v_linked + 1; END IF;
  END LOOP;

  -- A credit note that names neither a PO nor an original bill has nothing to be checked against: no_po (approve only with a reason).
  -- A credit that names a PO or a bill is unchanged. Bills as before.
  IF p_kind = 'credit' AND p_po IS NULL AND p_credits IS NULL THEN
    v_flags := v_flags || 'no_po'::TEXT;
  END IF;
  IF p_kind = 'bill' THEN
    IF p_po IS NULL THEN
      v_flags := v_flags || 'no_po'::TEXT;
    ELSE
      SELECT * INTO v_po FROM public.purchase_orders p WHERE p.id = p_po AND p.organization_id = p_org;
      -- The PO's value: each described line (first 50) qty x price to the penny (an unreadable price counts 0), and its VAT at the PO's rates.
      SELECT coalesce(sum(x.net), 0), coalesce(sum(x.net * x.rate / 100), 0), count(*), count(DISTINCT x.rate), max(x.rate)
        INTO v_po_net, v_po_vat, v_po_lines, v_po_rates, v_po_rate
        FROM (SELECT round(public.goods_in_line_qty(e.item)
                           * CASE WHEN coalesce(e.item ->> 'unit_price', '') ~ '^-?[0-9]{1,10}(\.[0-9]{1,6})?$' THEN (e.item ->> 'unit_price')::NUMERIC ELSE 0 END, 2) AS net,
                     CASE WHEN NOT coalesce(v_po.vat_enabled, FALSE) OR coalesce(e.item ->> 'vat_exempt', 'false') = 'true' THEN 0
                          WHEN coalesce(e.item ->> 'vat_pct', '') ~ '^[0-9]{1,3}(\.[0-9]{1,2})?$' THEN (e.item ->> 'vat_pct')::NUMERIC
                          ELSE 20 END AS rate
                FROM jsonb_array_elements(CASE WHEN jsonb_typeof(v_po.items) = 'array' THEN v_po.items ELSE '[]'::JSONB END) WITH ORDINALITY AS e(item, n)
               WHERE e.n <= 50 AND nullif(btrim(coalesce(e.item ->> 'description', '')), '') IS NOT NULL) x;
      -- A PO with no described lines (an imported lump sum, items '[]') is valued at its stored total, at the standard 20% when its VAT is on.
      IF v_po_lines = 0 THEN
        v_po_net := coalesce(round(v_po.total_value, 2), 0);
        v_po_vat := v_po_net * CASE WHEN coalesce(v_po.vat_enabled, FALSE) THEN 20 ELSE 0 END / 100;
      END IF;
      -- The rate a line NOT on the PO (carriage, extras) is checked at: 0 with the PO's VAT off; the PO's rate when its lines share one (a
      -- lump-sum PO: 20); NULL when its lines differ, so the bill's own VAT stands.
      v_other := CASE WHEN NOT coalesce(v_po.vat_enabled, FALSE) THEN 0 WHEN v_po_lines = 0 THEN 20 WHEN v_po_rates = 1 THEN v_po_rate END;
      IF v_linked = 0 THEN
        v_flags := v_flags || 'no_line_match'::TEXT;
      END IF;
      FOR v_line IN SELECT v.el FROM jsonb_array_elements(coalesce(p_lines, '[]'::JSONB)) AS v(el) LOOP
        IF jsonb_typeof(v_line -> 'po_line') IS DISTINCT FROM 'number' THEN
          IF NOT 'not_on_po' = ANY (v_flags) THEN v_flags := v_flags || 'not_on_po'::TEXT; END IF;
          IF v_other IS NULL THEN v_vat_ok := FALSE; ELSE v_vat := v_vat + (v_line ->> 'net')::NUMERIC * v_other / 100; END IF;
          CONTINUE;
        END IF;
        v_idx := (v_line ->> 'po_line')::INTEGER;
        v_qty := (v_line ->> 'qty')::NUMERIC;
        v_item := CASE WHEN jsonb_typeof(v_po.items) = 'array' THEN v_po.items -> v_idx END;
        SELECT coalesce(sum(l.qty_received), 0) INTO v_received
          FROM public.goods_receipt_lines l JOIN public.goods_receipts g ON g.id = l.goods_receipt_id
         WHERE g.purchase_order_id = p_po AND g.voided_at IS NULL AND l.po_line_index = v_idx;
        -- Already billed: approved bills less approved credit notes on this PO line.
        SELECT coalesce(sum(CASE WHEN b.kind = 'bill' THEN bl.qty ELSE -bl.qty END), 0) INTO v_billed
          FROM public.supplier_bill_lines bl JOIN public.supplier_bills b ON b.id = bl.supplier_bill_id
         WHERE b.purchase_order_id = p_po AND b.status = 'approved' AND bl.po_line_index = v_idx
           AND b.id IS DISTINCT FROM p_exclude;
        IF v_received = 0 THEN
          IF NOT 'no_receipt' = ANY (v_flags) THEN v_flags := v_flags || 'no_receipt'::TEXT; END IF;
        ELSIF v_qty > v_received - greatest(v_billed, 0) THEN
          IF NOT 'qty_over_received' = ANY (v_flags) THEN v_flags := v_flags || 'qty_over_received'::TEXT; END IF;
        END IF;
        -- Price: within 1% of the PO's unit price, and the line within 1 pound of qty x the PO price.
        v_po_price := CASE WHEN coalesce(v_item ->> 'unit_price', '') ~ '^-?[0-9]{1,10}(\.[0-9]{1,6})?$' THEN (v_item ->> 'unit_price')::NUMERIC END;
        IF v_po_price IS NULL OR abs((v_line ->> 'unit_price')::NUMERIC - v_po_price) * 100 > abs(v_po_price) * 1
           OR abs((v_line ->> 'net')::NUMERIC - round(v_qty * v_po_price, 2)) > 1 THEN
          IF NOT 'price_differs' = ANY (v_flags) THEN v_flags := v_flags || 'price_differs'::TEXT; END IF;
        END IF;
        v_rate := CASE WHEN NOT coalesce(v_po.vat_enabled, FALSE) OR coalesce(v_item ->> 'vat_exempt', 'false') = 'true' THEN 0
                       WHEN coalesce(v_item ->> 'vat_pct', '') ~ '^[0-9]{1,3}(\.[0-9]{1,2})?$' THEN (v_item ->> 'vat_pct')::NUMERIC
                       ELSE 20 END;
        v_vat := v_vat + (v_line ->> 'net')::NUMERIC * v_rate / 100;
      END LOOP;
      -- The PO's value: this bill plus the approved bills, less the approved credit notes, within 1% of it.
      SELECT coalesce(sum(CASE WHEN b.kind = 'bill' THEN b.net ELSE -b.net END), 0) INTO v_value
        FROM public.supplier_bills b WHERE b.purchase_order_id = p_po AND b.status = 'approved' AND b.id IS DISTINCT FROM p_exclude;
      -- Read as at least zero (as the line quantity above): an approved credit note whose bill was voided can take the sum below zero, which
      -- must not widen what a later bill may bill beyond the PO's value.
      v_value := greatest(v_value, 0);
      IF (p_net + v_value) * 100 > v_po_net * 101 THEN
        v_flags := v_flags || 'over_po_total'::TEXT;
      END IF;
    END IF;
  END IF;

  IF v_count > 0 AND abs(p_net - v_sum) > 0.01 THEN
    v_flags := v_flags || 'total_differs'::TEXT;
  END IF;
  -- VAT: with lines, the PO's rate on each line (1p a line: suppliers round line by line); without, the PO's own share of VAT (1p).
  IF p_kind = 'bill' AND p_po IS NOT NULL AND v_count > 0 AND v_vat_ok AND abs(p_vat - round(v_vat, 2)) > 0.01 * v_count THEN
    v_flags := v_flags || 'vat_differs'::TEXT;
  ELSIF p_kind = 'bill' AND p_po IS NOT NULL AND v_count = 0
        AND abs(p_vat - CASE WHEN v_po_net > 0 THEN round(p_net * v_po_vat / v_po_net, 2) ELSE 0 END) > 0.01 THEN
    v_flags := v_flags || 'vat_differs'::TEXT;
  END IF;
  -- A credit note naming a bill: no more than is left on that bill, on the net, the VAT and the total each (nothing is left once it is
  -- rejected or void).
  IF p_kind = 'credit' AND p_credits IS NOT NULL THEN
    SELECT CASE WHEN b.status IN ('entered', 'approved') THEN b.net ELSE 0 END - coalesce(c.net, 0),
           CASE WHEN b.status IN ('entered', 'approved') THEN b.vat ELSE 0 END - coalesce(c.vat, 0)
      INTO v_room_net, v_room_vat
      FROM public.supplier_bills b
      LEFT JOIN LATERAL (SELECT sum(x.net) AS net, sum(x.vat) AS vat FROM public.supplier_bills x
                          WHERE x.credits_bill_id = b.id AND x.kind = 'credit' AND x.status = 'approved' AND x.id IS DISTINCT FROM p_exclude) c ON TRUE
     WHERE b.id = p_credits AND b.organization_id = p_org;
    IF p_net > coalesce(v_room_net, 0) OR p_vat > coalesce(v_room_vat, 0) OR p_net + p_vat > coalesce(v_room_net, 0) + coalesce(v_room_vat, 0) THEN
      v_flags := v_flags || 'over_credited'::TEXT;
    END IF;
  END IF;
  -- A credit note on a PO: no more net than the PO has approved (approved bills less approved credit notes, this one left out), whether or
  -- not it names a bill, so a credit with no lines and no named bill (500 on a 100 PO) is still flagged.
  IF p_kind = 'credit' AND p_po IS NOT NULL THEN
    SELECT coalesce(sum(CASE WHEN b.kind = 'bill' THEN b.net ELSE -b.net END), 0) INTO v_value
      FROM public.supplier_bills b WHERE b.purchase_order_id = p_po AND b.status = 'approved' AND b.id IS DISTINCT FROM p_exclude;
    IF p_net > v_value AND NOT 'over_credited' = ANY (v_flags) THEN
      v_flags := v_flags || 'over_credited'::TEXT;
    END IF;
  END IF;
  -- A credit note's lines on PO lines: no more qty back than is billed on that line (approved bills less approved credit notes, this one
  -- left out). Otherwise "billed" goes below zero and a later bill for goods never received would pass the match.
  IF p_kind = 'credit' AND p_po IS NOT NULL THEN
    FOR v_line IN SELECT v.el FROM jsonb_array_elements(coalesce(p_lines, '[]'::JSONB)) AS v(el) LOOP
      CONTINUE WHEN jsonb_typeof(v_line -> 'po_line') IS DISTINCT FROM 'number';
      v_idx := (v_line ->> 'po_line')::INTEGER;
      SELECT coalesce(sum(CASE WHEN b.kind = 'bill' THEN bl.qty ELSE -bl.qty END), 0) INTO v_billed
        FROM public.supplier_bill_lines bl JOIN public.supplier_bills b ON b.id = bl.supplier_bill_id
       WHERE b.purchase_order_id = p_po AND b.status = 'approved' AND bl.po_line_index = v_idx
         AND b.id IS DISTINCT FROM p_exclude;
      IF (v_line ->> 'qty')::NUMERIC > v_billed AND NOT 'over_credited' = ANY (v_flags) THEN
        v_flags := v_flags || 'over_credited'::TEXT;
      END IF;
    END LOOP;
  END IF;
  -- The fixed order (as lib/supplier-bills/match.ts MATCH_FLAGS).
  RETURN (SELECT coalesce(array_agg(f ORDER BY array_position(ARRAY['no_po', 'no_line_match', 'not_on_po', 'no_receipt', 'qty_over_received', 'price_differs',
                                                                    'over_po_total', 'total_differs', 'vat_differs', 'over_credited']::TEXT[], f)), '{}'::TEXT[])
            FROM unnest(v_flags) AS f);
END
$$;
REVOKE ALL ON FUNCTION public.supplier_bill_flags(UUID, TEXT, UUID, UUID, NUMERIC, NUMERIC, JSONB, UUID) FROM PUBLIC, anon, authenticated;

-- ---- Enter (a person typed or checked it) -------------------------------------------------------------------------------------------
-- p_lines: [{po_line: int|null, description: text, qty: "n", unit_price: "n"}] (0 to 100). Line nets are worked out here (qty x price, to the penny).
CREATE OR REPLACE FUNCTION public.enter_supplier_bill(p_kind TEXT, p_supplier UUID, p_supplier_name TEXT, p_supplier_ref TEXT, p_bill_date DATE,
                                                      p_due_date DATE, p_po UUID, p_credits_bill UUID, p_net NUMERIC, p_vat NUMERIC, p_total NUMERIC,
                                                      p_lines JSONB, p_filed_document UUID, p_po_attachment UUID, p_inbound_email UUID,
                                                      p_graph_attachment TEXT, p_request_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org     UUID := public.supplier_bills_caller();
  v_uid     UUID := auth.uid();
  v_name    TEXT := nullif(btrim(regexp_replace(coalesce(p_supplier_name, ''), '[[:cntrl:]]+', ' ', 'g')), '');
  v_ref     TEXT := nullif(btrim(regexp_replace(coalesce(p_supplier_ref, ''), '[[:cntrl:]]+', ' ', 'g')), '');
  v_po      public.purchase_orders%ROWTYPE;
  v_po_id   UUID := p_po;
  v_credit  public.supplier_bills;
  v_row     public.supplier_bills;
  v_el      JSONB;
  v_valid   JSONB := '[]'::JSONB;
  v_seen    INTEGER[] := '{}';
  v_idx     INTEGER;
  v_qty     NUMERIC;
  v_price   NUMERIC;
  v_desc    TEXT;
  v_flags   TEXT[];
  v_n       INTEGER := 0;
BEGIN
  IF p_request_id IS NULL THEN
    RAISE EXCEPTION 'A request id is needed' USING ERRCODE = '22023', HINT = 'request_reused';
  END IF;
  SELECT * INTO v_row FROM public.supplier_bills b WHERE b.organization_id = v_org AND b.request_id = p_request_id;
  IF FOUND THEN
    -- The same press again: the same kind, ref, figures and PO or credited bill (a changed form is a new press with a new id, never this bill).
    IF v_row.kind IS DISTINCT FROM p_kind OR lower(v_row.supplier_ref) IS DISTINCT FROM lower(v_ref)
       OR v_row.net IS DISTINCT FROM p_net OR v_row.vat IS DISTINCT FROM p_vat OR v_row.total IS DISTINCT FROM p_total
       OR v_row.credits_bill_id IS DISTINCT FROM p_credits_bill
       OR (p_kind = 'bill' AND v_row.purchase_order_id IS DISTINCT FROM p_po) THEN
      RAISE EXCEPTION 'That request id was used for another bill' USING ERRCODE = '22023', HINT = 'request_reused';
    END IF;
    RETURN jsonb_build_object('supplier_bill_id', v_row.id, 'status', v_row.status, 'flags', to_jsonb(v_row.match_flags), 'repeat', TRUE);
  END IF;

  IF coalesce(p_kind, '') NOT IN ('bill', 'credit') THEN
    RAISE EXCEPTION 'Unknown kind' USING ERRCODE = '22023', HINT = 'bad_kind';
  END IF;
  IF p_supplier IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM public.suppliers s WHERE s.id = p_supplier AND s.organization_id = v_org) THEN
      RAISE EXCEPTION 'Supplier not found' USING ERRCODE = '22023', HINT = 'bad_supplier';
    END IF;
    v_name := coalesce(v_name, (SELECT nullif(btrim(s.name), '') FROM public.suppliers s WHERE s.id = p_supplier));
  END IF;
  IF v_name IS NULL OR char_length(v_name) > 200 THEN
    RAISE EXCEPTION 'Enter the supplier' USING ERRCODE = '22023', HINT = 'bad_supplier';
  END IF;
  IF v_ref IS NULL OR char_length(v_ref) > 100 THEN
    RAISE EXCEPTION 'Enter the supplier''s invoice or credit note number (100 characters at most)' USING ERRCODE = '22023', HINT = 'bad_ref';
  END IF;
  IF p_bill_date IS NULL OR p_bill_date > current_date + 31 OR p_bill_date < current_date - 1096
     OR (p_due_date IS NOT NULL AND (p_due_date < p_bill_date OR p_due_date > p_bill_date + 366)) THEN
    RAISE EXCEPTION 'Check the dates' USING ERRCODE = '22023', HINT = 'bad_date';
  END IF;
  IF p_net IS NULL OR p_vat IS NULL OR p_total IS NULL OR p_net <> round(p_net, 2) OR p_vat <> round(p_vat, 2) OR p_total <> round(p_total, 2)
     OR p_net < 0 OR p_vat < 0 OR p_net > 10000000 OR p_vat > 10000000 THEN
    RAISE EXCEPTION 'Amounts must be 0 or more, in pounds and pence' USING ERRCODE = '22023', HINT = 'bad_amount';
  END IF;
  IF p_total <> p_net + p_vat THEN
    RAISE EXCEPTION 'The total must be the net plus the VAT' USING ERRCODE = '22023', HINT = 'bad_total';
  END IF;

  IF p_kind = 'credit' AND p_credits_bill IS NOT NULL THEN
    -- Lock order (same as approve/reject/void/void_with_credits): purchase order, then the parent bill. Read the bill's PO without a lock,
    -- lock that PO, then lock the bill and re-check it (it may have been rejected or voided while this waited).
    SELECT b.purchase_order_id INTO v_po_id FROM public.supplier_bills b WHERE b.id = p_credits_bill AND b.organization_id = v_org;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'A credit note can only name a live bill from the same supplier, on the same purchase order' USING ERRCODE = '22023', HINT = 'bad_credit_link';
    END IF;
    IF v_po_id IS NOT NULL THEN
      PERFORM 1 FROM public.purchase_orders p WHERE p.id = v_po_id AND p.organization_id = v_org FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'The purchase order must be one of yours and issued' USING ERRCODE = '22023', HINT = 'bad_po';
      END IF;
    END IF;
    -- FOR SHARE: the credited bill can't be voided or rejected while this credit note is entered against it.
    SELECT * INTO v_credit FROM public.supplier_bills b WHERE b.id = p_credits_bill AND b.organization_id = v_org FOR SHARE;
    IF NOT FOUND OR v_credit.kind <> 'bill' OR v_credit.status NOT IN ('entered', 'approved') OR lower(v_credit.supplier_name) <> lower(v_name)
       OR v_credit.purchase_order_id IS DISTINCT FROM v_po_id
       OR (p_po IS NOT NULL AND p_po IS DISTINCT FROM v_credit.purchase_order_id) THEN
      RAISE EXCEPTION 'A credit note can only name a live bill from the same supplier, on the same purchase order' USING ERRCODE = '22023', HINT = 'bad_credit_link';
    END IF;
  ELSIF p_credits_bill IS NOT NULL THEN
    RAISE EXCEPTION 'Only a credit note names a bill' USING ERRCODE = '22023', HINT = 'bad_credit_link';
  END IF;
  IF v_po_id IS NOT NULL THEN
    SELECT * INTO v_po FROM public.purchase_orders p WHERE p.id = v_po_id AND p.organization_id = v_org;
    IF NOT FOUND OR coalesce(v_po.status, 'draft') IN ('draft', 'cancelled') THEN
      RAISE EXCEPTION 'The purchase order must be one of yours and issued' USING ERRCODE = '22023', HINT = 'bad_po';
    END IF;
  END IF;

  IF jsonb_typeof(coalesce(p_lines, '[]'::JSONB)) <> 'array' OR jsonb_array_length(coalesce(p_lines, '[]'::JSONB)) > 100 THEN
    RAISE EXCEPTION 'Up to 100 lines' USING ERRCODE = '22023', HINT = 'bad_lines';
  END IF;
  FOR v_el IN SELECT v.el FROM jsonb_array_elements(coalesce(p_lines, '[]'::JSONB)) AS v(el) LOOP
    v_desc := nullif(btrim(regexp_replace(coalesce(v_el ->> 'description', ''), '[[:cntrl:]]+', ' ', 'g')), '');
    IF jsonb_typeof(v_el) <> 'object' OR v_desc IS NULL OR char_length(v_desc) > 500 THEN
      RAISE EXCEPTION 'Each line needs a description (500 characters at most)' USING ERRCODE = '22023', HINT = 'bad_lines';
    END IF;
    IF coalesce(v_el ->> 'qty', '') !~ '^[0-9]{1,7}(\.[0-9]{1,3})?$' OR (v_el ->> 'qty')::NUMERIC <= 0 OR (v_el ->> 'qty')::NUMERIC > 1000000 THEN
      RAISE EXCEPTION 'Each quantity must be more than 0 (up to 3 decimal places)' USING ERRCODE = '22023', HINT = 'bad_qty';
    END IF;
    IF coalesce(v_el ->> 'unit_price', '') !~ '^[0-9]{1,8}(\.[0-9]{1,4})?$' OR (v_el ->> 'unit_price')::NUMERIC > 10000000 THEN
      RAISE EXCEPTION 'Each unit price must be 0 or more (up to 4 decimal places)' USING ERRCODE = '22023', HINT = 'bad_price';
    END IF;
    v_qty := (v_el ->> 'qty')::NUMERIC;
    v_price := (v_el ->> 'unit_price')::NUMERIC;
    v_idx := NULL;
    IF v_el ? 'po_line' AND jsonb_typeof(v_el -> 'po_line') <> 'null' THEN
      IF v_po_id IS NULL OR jsonb_typeof(v_el -> 'po_line') <> 'number' OR (v_el ->> 'po_line') !~ '^[0-9]{1,2}$' THEN
        RAISE EXCEPTION 'That line isn''t on the purchase order' USING ERRCODE = '22023', HINT = 'bad_line';
      END IF;
      v_idx := (v_el ->> 'po_line')::INTEGER;
      IF v_idx > 49 OR v_idx = ANY (v_seen) OR jsonb_typeof(v_po.items) <> 'array'
         OR nullif(btrim(coalesce(v_po.items -> v_idx ->> 'description', '')), '') IS NULL THEN
        RAISE EXCEPTION 'That line isn''t on the purchase order (or is billed twice on this bill)' USING ERRCODE = '22023', HINT = 'bad_line';
      END IF;
      v_seen := v_seen || v_idx;
    END IF;
    v_valid := v_valid || jsonb_build_array(jsonb_build_object('po_line', v_idx, 'description', v_desc, 'qty', v_qty, 'unit_price', v_price,
                                                                'net', round(v_qty * v_price, 2)));
  END LOOP;

  IF p_filed_document IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.filed_documents f WHERE f.id = p_filed_document AND f.organization_id = v_org
                                                   AND f.kind = CASE p_kind WHEN 'bill' THEN 'supplier_bill' ELSE 'supplier_credit' END) THEN
    RAISE EXCEPTION 'The file must be a filed supplier bill or credit note' USING ERRCODE = '22023', HINT = 'bad_file';
  END IF;
  IF p_po_attachment IS NOT NULL AND (v_po_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.document_attachments a
                                       WHERE a.id = p_po_attachment AND a.organization_id = v_org AND a.purchase_order_id = v_po_id)) THEN
    RAISE EXCEPTION 'The file must be one of this purchase order''s files' USING ERRCODE = '22023', HINT = 'bad_attachment';
  END IF;
  IF p_inbound_email IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.inbound_emails e WHERE e.id = p_inbound_email AND e.organization_id = v_org) THEN
    RAISE EXCEPTION 'Unknown email' USING ERRCODE = '22023', HINT = 'bad_email';
  END IF;
  -- An email attachment (Track C's Graph id, text up to 1,024) is kept only with an email of this company (checked above). No key yet.
  IF p_graph_attachment IS NOT NULL AND (p_inbound_email IS NULL OR btrim(p_graph_attachment) = '' OR char_length(p_graph_attachment) > 1024) THEN
    RAISE EXCEPTION 'An email attachment needs its email and a Graph id of 1 to 1,024 characters' USING ERRCODE = '22023', HINT = 'bad_attachment';
  END IF;
  IF EXISTS (SELECT 1 FROM public.supplier_bills b WHERE b.organization_id = v_org AND b.kind = p_kind AND lower(b.supplier_name) = lower(v_name)
             AND lower(b.supplier_ref) = lower(v_ref) AND b.status IN ('entered', 'approved')) THEN
    RAISE EXCEPTION 'That supplier ref is already entered' USING ERRCODE = '23505', HINT = 'duplicate_ref';
  END IF;

  v_flags := public.supplier_bill_flags(v_org, p_kind, v_po_id, p_credits_bill, p_net, p_vat, v_valid, NULL);
  BEGIN
    INSERT INTO public.supplier_bills (organization_id, kind, supplier_id, supplier_name, supplier_ref, bill_date, due_date, purchase_order_id, credits_bill_id,
                                       net, vat, total, match_flags, filed_document_id, po_attachment_id, inbound_email_id, graph_attachment_id,
                                       status, request_id, entered_by)
    VALUES (v_org, p_kind, p_supplier, v_name, v_ref, p_bill_date, p_due_date, v_po_id, p_credits_bill, p_net, p_vat, p_total, v_flags, p_filed_document,
            p_po_attachment, p_inbound_email, p_graph_attachment, 'entered', p_request_id, v_uid)
    RETURNING * INTO v_row;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'That supplier ref is already entered' USING ERRCODE = '23505', HINT = 'duplicate_ref';
  END;
  FOR v_el IN SELECT v.el FROM jsonb_array_elements(v_valid) AS v(el) LOOP
    INSERT INTO public.supplier_bill_lines (organization_id, supplier_bill_id, line_no, purchase_order_id, po_line_index, description, qty, unit_price, net)
    VALUES (v_org, v_row.id, v_n, CASE WHEN jsonb_typeof(v_el -> 'po_line') = 'number' THEN v_po_id END,
            CASE WHEN jsonb_typeof(v_el -> 'po_line') = 'number' THEN (v_el ->> 'po_line')::INTEGER END,
            v_el ->> 'description', (v_el ->> 'qty')::NUMERIC, (v_el ->> 'unit_price')::NUMERIC, (v_el ->> 'net')::NUMERIC);
    v_n := v_n + 1;
  END LOOP;

  INSERT INTO security_audit.audit_log (organization_id, actor_user_id, actor_email, action, entity_table, entity_id, new_data, metadata)
  VALUES (v_org, v_uid, nullif(auth.jwt() ->> 'email', ''), 'supplier_bill.enter', 'supplier_bills', v_row.id::TEXT,
          jsonb_build_object('kind', p_kind, 'status', v_row.status, 'purchase_order_id', v_po_id, 'credits_bill_id', p_credits_bill, 'lines', v_n,
                             'flags', to_jsonb(v_flags), 'inbound_email_id', p_inbound_email),
          jsonb_build_object('source', 'supplier_bills_function'));
  RETURN jsonb_build_object('supplier_bill_id', v_row.id, 'status', v_row.status, 'flags', to_jsonb(v_flags), 'repeat', FALSE);
END
$$;
REVOKE ALL ON FUNCTION public.enter_supplier_bill(TEXT, UUID, TEXT, TEXT, DATE, DATE, UUID, UUID, NUMERIC, NUMERIC, NUMERIC, JSONB, UUID, UUID, UUID, TEXT, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.enter_supplier_bill(TEXT, UUID, TEXT, TEXT, DATE, DATE, UUID, UUID, NUMERIC, NUMERIC, NUMERIC, JSONB, UUID, UUID, UUID, TEXT, UUID) TO authenticated;

-- ---- Approve (a person: admin or office; flags worked out again now) ---------------------------------------------------------------
-- p_without_line_match: the person's explicit "approve without line match" tick, needed (with a reason) for a bill on a PO with no lines.
CREATE OR REPLACE FUNCTION public.approve_supplier_bill(p_bill UUID, p_reason TEXT, p_without_line_match BOOLEAN)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org          UUID := public.supplier_bills_caller();
  v_uid          UUID := auth.uid();
  v_reason       TEXT := nullif(btrim(regexp_replace(coalesce(p_reason, ''), '[[:cntrl:]]+', ' ', 'g')), '');
  v_po_id        UUID;
  v_credit_bill  UUID;
  v_row          public.supplier_bills;
  v_lines        JSONB;
  v_flags        TEXT[];
  v_blocking     BOOLEAN;
BEGIN
  -- Canonical lock order across p191 + p193: purchase_orders -> parent bill (credits_bill_id) -> target bill/credit.
  -- Prevents AB-BA deadlocks between approve, reject, void, void_with_credits, and void_goods_receipt.
  SELECT b.purchase_order_id, b.credits_bill_id INTO v_po_id, v_credit_bill
    FROM public.supplier_bills b WHERE b.id = p_bill AND b.organization_id = v_org;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Supplier bill not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_po_id IS NOT NULL THEN
    PERFORM 1 FROM public.purchase_orders p WHERE p.id = v_po_id FOR UPDATE;
  END IF;
  IF v_credit_bill IS NOT NULL THEN
    PERFORM 1 FROM public.supplier_bills b WHERE b.id = v_credit_bill FOR UPDATE;
  END IF;
  SELECT * INTO v_row FROM public.supplier_bills b WHERE b.id = p_bill AND b.organization_id = v_org FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Supplier bill not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_row.status <> 'entered' THEN
    RAISE EXCEPTION 'Only an entered bill can be approved' USING ERRCODE = '55000', HINT = 'wrong_state';
  END IF;
  IF v_reason IS NOT NULL AND char_length(v_reason) NOT BETWEEN 3 AND 500 THEN
    RAISE EXCEPTION 'The reason must be 3 to 500 characters' USING ERRCODE = '22023', HINT = 'bad_reason';
  END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('po_line', l.po_line_index, 'qty', l.qty, 'unit_price', l.unit_price, 'net', l.net) ORDER BY l.line_no), '[]'::JSONB)
    INTO v_lines FROM public.supplier_bill_lines l WHERE l.supplier_bill_id = v_row.id;
  v_flags := public.supplier_bill_flags(v_org, v_row.kind, v_row.purchase_order_id, v_row.credits_bill_id, v_row.net, v_row.vat, v_lines, v_row.id);
  v_blocking := v_flags && ARRAY['no_po', 'no_line_match', 'not_on_po', 'no_receipt', 'qty_over_received', 'price_differs', 'over_po_total', 'total_differs',
                                 'vat_differs', 'over_credited']::TEXT[];
  IF v_blocking AND v_reason IS NULL THEN
    RAISE EXCEPTION 'This bill does not match (%): say why it should be approved anyway', array_to_string(v_flags, ', ')
      USING ERRCODE = '22023', HINT = 'needs_reason';
  END IF;
  IF 'no_line_match' = ANY (v_flags) AND NOT coalesce(p_without_line_match, FALSE) THEN
    RAISE EXCEPTION 'This bill has no lines matched to the purchase order: tick "approve without line match" to approve it'
      USING ERRCODE = '22023', HINT = 'needs_line_match_confirm';
  END IF;
  UPDATE public.supplier_bills SET status = 'approved', approved_by = v_uid, approved_at = now(), approved_flags = v_flags,
         approve_reason = CASE WHEN v_blocking THEN v_reason END
   WHERE id = v_row.id RETURNING * INTO v_row;
  INSERT INTO security_audit.audit_log (organization_id, actor_user_id, actor_email, action, entity_table, entity_id, new_data, metadata)
  VALUES (v_org, v_uid, nullif(auth.jwt() ->> 'email', ''), 'supplier_bill.approve', 'supplier_bills', v_row.id::TEXT,
          jsonb_build_object('kind', v_row.kind, 'status', v_row.status, 'purchase_order_id', v_row.purchase_order_id, 'flags', to_jsonb(v_flags),
                             'approved_anyway', v_blocking, 'without_line_match', 'no_line_match' = ANY (v_flags)),
          jsonb_build_object('source', 'supplier_bills_function'));
  RETURN jsonb_build_object('supplier_bill_id', v_row.id, 'status', v_row.status, 'flags', to_jsonb(v_flags), 'approved_anyway', v_blocking);
END
$$;
REVOKE ALL ON FUNCTION public.approve_supplier_bill(UUID, TEXT, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.approve_supplier_bill(UUID, TEXT, BOOLEAN) TO authenticated;

-- ---- Reject and void (a person, with a reason) --------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.reject_supplier_bill(p_bill UUID, p_reason TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org          UUID := public.supplier_bills_caller();
  v_uid          UUID := auth.uid();
  v_reason       TEXT := nullif(btrim(regexp_replace(coalesce(p_reason, ''), '[[:cntrl:]]+', ' ', 'g')), '');
  v_po_id        UUID;
  v_credit_bill  UUID;
  v_row          public.supplier_bills;
BEGIN
  IF v_reason IS NULL OR char_length(v_reason) NOT BETWEEN 3 AND 500 THEN
    RAISE EXCEPTION 'Say why it is rejected (3 to 500 characters)' USING ERRCODE = '22023', HINT = 'bad_reason';
  END IF;
  SELECT b.purchase_order_id, b.credits_bill_id INTO v_po_id, v_credit_bill
    FROM public.supplier_bills b WHERE b.id = p_bill AND b.organization_id = v_org;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Supplier bill not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_po_id IS NOT NULL THEN
    PERFORM 1 FROM public.purchase_orders p WHERE p.id = v_po_id FOR UPDATE;
  END IF;
  IF v_credit_bill IS NOT NULL THEN
    PERFORM 1 FROM public.supplier_bills b WHERE b.id = v_credit_bill FOR UPDATE;
  END IF;
  SELECT * INTO v_row FROM public.supplier_bills b WHERE b.id = p_bill AND b.organization_id = v_org FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Supplier bill not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_row.status <> 'entered' THEN
    RAISE EXCEPTION 'Only an entered bill can be rejected' USING ERRCODE = '55000', HINT = 'wrong_state';
  END IF;
  IF EXISTS (SELECT 1 FROM public.supplier_bills c WHERE c.credits_bill_id = v_row.id AND c.status = 'approved') THEN
    RAISE EXCEPTION 'An approved credit note names this bill; void the credit note first' USING ERRCODE = '55000', HINT = 'has_credits';
  END IF;
  UPDATE public.supplier_bills SET status = 'rejected', rejected_by = v_uid, rejected_at = now(), reject_reason = v_reason WHERE id = v_row.id RETURNING * INTO v_row;
  INSERT INTO security_audit.audit_log (organization_id, actor_user_id, actor_email, action, entity_table, entity_id, new_data, metadata)
  VALUES (v_org, v_uid, nullif(auth.jwt() ->> 'email', ''), 'supplier_bill.reject', 'supplier_bills', v_row.id::TEXT,
          jsonb_build_object('kind', v_row.kind, 'status', v_row.status, 'purchase_order_id', v_row.purchase_order_id),
          jsonb_build_object('source', 'supplier_bills_function'));
  RETURN jsonb_build_object('supplier_bill_id', v_row.id, 'status', v_row.status);
END
$$;
REVOKE ALL ON FUNCTION public.reject_supplier_bill(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reject_supplier_bill(UUID, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.void_supplier_bill(p_bill UUID, p_reason TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org          UUID := public.supplier_bills_caller();
  v_uid          UUID := auth.uid();
  v_reason       TEXT := nullif(btrim(regexp_replace(coalesce(p_reason, ''), '[[:cntrl:]]+', ' ', 'g')), '');
  v_po_id        UUID;
  v_credit_bill  UUID;
  v_row          public.supplier_bills;
  v_line         RECORD;
  v_received     NUMERIC;
  v_billed       NUMERIC;
BEGIN
  IF v_reason IS NULL OR char_length(v_reason) NOT BETWEEN 3 AND 500 THEN
    RAISE EXCEPTION 'Say why it is voided (3 to 500 characters)' USING ERRCODE = '22023', HINT = 'bad_reason';
  END IF;
  -- Canonical lock order: purchase_orders -> parent bill (credits_bill_id) -> target bill/credit.
  SELECT b.purchase_order_id, b.credits_bill_id INTO v_po_id, v_credit_bill
    FROM public.supplier_bills b WHERE b.id = p_bill AND b.organization_id = v_org;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Supplier bill not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_po_id IS NOT NULL THEN
    PERFORM 1 FROM public.purchase_orders p WHERE p.id = v_po_id FOR UPDATE;
  END IF;
  IF v_credit_bill IS NOT NULL THEN
    PERFORM 1 FROM public.supplier_bills b WHERE b.id = v_credit_bill FOR UPDATE;
  END IF;
  SELECT * INTO v_row FROM public.supplier_bills b WHERE b.id = p_bill AND b.organization_id = v_org FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Supplier bill not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_row.status = 'void' THEN
    RAISE EXCEPTION 'This bill is already void' USING ERRCODE = '55000', HINT = 'wrong_state';
  END IF;
  IF EXISTS (SELECT 1 FROM public.supplier_bills c WHERE c.credits_bill_id = v_row.id AND c.status <> 'void') THEN
    RAISE EXCEPTION 'A credit note names this bill; void the credit note first' USING ERRCODE = '55000', HINT = 'has_credits';
  END IF;
  -- Voiding an approved credit note raises what is billed again (the same check as voiding a goods receipt): on each PO line it gave back, the
  -- goods received must still cover what approved bills less the other approved credit notes have billed.
  IF v_row.kind = 'credit' AND v_row.status = 'approved' AND v_row.purchase_order_id IS NOT NULL THEN
    FOR v_line IN SELECT DISTINCT bl.po_line_index FROM public.supplier_bill_lines bl
                   WHERE bl.supplier_bill_id = v_row.id AND bl.po_line_index IS NOT NULL LOOP
      SELECT coalesce(sum(l.qty_received), 0) INTO v_received
        FROM public.goods_receipt_lines l JOIN public.goods_receipts g ON g.id = l.goods_receipt_id
       WHERE g.purchase_order_id = v_row.purchase_order_id AND g.voided_at IS NULL AND l.po_line_index = v_line.po_line_index;
      SELECT coalesce(sum(CASE WHEN b.kind = 'bill' THEN bl.qty ELSE -bl.qty END), 0) INTO v_billed
        FROM public.supplier_bill_lines bl JOIN public.supplier_bills b ON b.id = bl.supplier_bill_id
       WHERE b.purchase_order_id = v_row.purchase_order_id AND b.status = 'approved' AND bl.po_line_index = v_line.po_line_index
         AND b.id <> v_row.id;
      IF v_billed > v_received THEN
        RAISE EXCEPTION 'Voiding this credit note would put more billed than was received. Book the goods in first.'
          USING ERRCODE = '55000', HINT = 'credit_needed';
      END IF;
    END LOOP;
  END IF;
  UPDATE public.supplier_bills SET status = 'void', voided_by = v_uid, voided_at = now(), void_reason = v_reason WHERE id = v_row.id RETURNING * INTO v_row;
  INSERT INTO security_audit.audit_log (organization_id, actor_user_id, actor_email, action, entity_table, entity_id, new_data, metadata)
  VALUES (v_org, v_uid, nullif(auth.jwt() ->> 'email', ''), 'supplier_bill.void', 'supplier_bills', v_row.id::TEXT,
          jsonb_build_object('kind', v_row.kind, 'status', v_row.status, 'purchase_order_id', v_row.purchase_order_id),
          jsonb_build_object('source', 'supplier_bills_function'));
  RETURN jsonb_build_object('supplier_bill_id', v_row.id, 'status', v_row.status);
END
$$;
REVOKE ALL ON FUNCTION public.void_supplier_bill(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.void_supplier_bill(UUID, TEXT) TO authenticated;

-- A bill and every live credit note that names it, voided together in ONE transaction. void_supplier_bill refuses a bill while a credit note names
-- it (has_credits), and refuses the credit note when that would put more billed than received (credit_needed), so on a fully received or
-- cancelled purchase order (where goods can no longer be booked in) an over-billed bill and its credit note could never be voided.
-- Canonical lock order: purchase_orders -> bill -> live credit notes (ORDER BY id). If any approved credit note being voided was approved-anyway
-- over_credited (or credited a different PO line than the bill) so voiding the pair would raise net billed on a line above received, that line is
-- still refused with credit_needed; for every normal bill+credit pair (credit qty <= bill qty per line), voiding both never increases net billed.
-- Same caller, switch, reason rule and audit as void_supplier_bill; each row gets its own audit entry. Returns the ids voided.
CREATE OR REPLACE FUNCTION public.void_supplier_bill_with_credits(p_bill UUID, p_reason TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org            UUID := public.supplier_bills_caller();
  v_uid            UUID := auth.uid();
  v_reason         TEXT := nullif(btrim(regexp_replace(coalesce(p_reason, ''), '[[:cntrl:]]+', ' ', 'g')), '');
  v_po_id          UUID;
  v_row            public.supplier_bills;
  v_c              public.supplier_bills;
  v_credit_ids     UUID[] := ARRAY[]::UUID[];
  v_approved_cids  UUID[] := ARRAY[]::UUID[];
  v_all_void_ids   UUID[];
  v_ids            UUID[] := ARRAY[]::UUID[];
  v_line           RECORD;
  v_credit_qty     NUMERIC;
  v_bill_qty       NUMERIC;
  v_received       NUMERIC;
  v_billed         NUMERIC;
BEGIN
  IF v_reason IS NULL OR char_length(v_reason) NOT BETWEEN 3 AND 500 THEN
    RAISE EXCEPTION 'Say why it is voided (3 to 500 characters)' USING ERRCODE = '22023', HINT = 'bad_reason';
  END IF;
  -- Canonical lock order: purchase_orders -> parent bill -> live credit notes (ORDER BY id).
  SELECT b.purchase_order_id INTO v_po_id
    FROM public.supplier_bills b WHERE b.id = p_bill AND b.organization_id = v_org AND b.kind = 'bill';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Supplier bill not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_po_id IS NOT NULL THEN
    PERFORM 1 FROM public.purchase_orders p WHERE p.id = v_po_id FOR UPDATE;
  END IF;
  SELECT * INTO v_row FROM public.supplier_bills b WHERE b.id = p_bill AND b.organization_id = v_org AND b.kind = 'bill' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Supplier bill not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_row.status = 'void' THEN
    RAISE EXCEPTION 'This bill is already void' USING ERRCODE = '55000', HINT = 'wrong_state';
  END IF;
  -- Lock all live credit notes naming this bill in deterministic id order before checking/mutating.
  FOR v_c IN SELECT * FROM public.supplier_bills c WHERE c.credits_bill_id = p_bill AND c.organization_id = v_org AND c.status <> 'void' ORDER BY c.id FOR UPDATE LOOP
    v_credit_ids := v_credit_ids || v_c.id;
    IF v_c.status = 'approved' THEN
      v_approved_cids := v_approved_cids || v_c.id;
    END IF;
  END LOOP;
  -- Guard against an over-credited or cross-line approved credit note raising net billed above received when voided together with the bill.
  IF v_row.purchase_order_id IS NOT NULL AND coalesce(cardinality(v_approved_cids), 0) > 0 THEN
    v_all_void_ids := v_credit_ids || p_bill;
    FOR v_line IN SELECT DISTINCT bl.po_line_index FROM public.supplier_bill_lines bl
                   WHERE bl.supplier_bill_id = ANY (v_approved_cids) AND bl.po_line_index IS NOT NULL LOOP
      SELECT coalesce(sum(bl.qty), 0) INTO v_credit_qty
        FROM public.supplier_bill_lines bl
       WHERE bl.supplier_bill_id = ANY (v_approved_cids) AND bl.po_line_index = v_line.po_line_index;
      IF v_row.status = 'approved' THEN
        SELECT coalesce(sum(bl.qty), 0) INTO v_bill_qty
          FROM public.supplier_bill_lines bl
         WHERE bl.supplier_bill_id = p_bill AND bl.po_line_index = v_line.po_line_index;
      ELSE
        v_bill_qty := 0;
      END IF;
      IF v_credit_qty > v_bill_qty THEN
        SELECT coalesce(sum(l.qty_received), 0) INTO v_received
          FROM public.goods_receipt_lines l JOIN public.goods_receipts g ON g.id = l.goods_receipt_id
         WHERE g.purchase_order_id = v_row.purchase_order_id AND g.voided_at IS NULL AND l.po_line_index = v_line.po_line_index;
        SELECT coalesce(sum(CASE WHEN b.kind = 'bill' THEN bl.qty ELSE -bl.qty END), 0) INTO v_billed
          FROM public.supplier_bill_lines bl JOIN public.supplier_bills b ON b.id = bl.supplier_bill_id
         WHERE b.purchase_order_id = v_row.purchase_order_id AND b.status = 'approved' AND bl.po_line_index = v_line.po_line_index
           AND NOT (b.id = ANY (v_all_void_ids));
        IF v_billed > v_received THEN
          RAISE EXCEPTION 'Voiding this bill and its credit notes would put more billed than was received. Book the goods in first.'
            USING ERRCODE = '55000', HINT = 'credit_needed';
        END IF;
      END IF;
    END LOOP;
  END IF;
  -- Void the credit notes first (already locked in id order), then the bill.
  FOR v_c IN SELECT * FROM public.supplier_bills c WHERE c.id = ANY (v_credit_ids) ORDER BY c.id LOOP
    UPDATE public.supplier_bills SET status = 'void', voided_by = v_uid, voided_at = now(), void_reason = v_reason WHERE id = v_c.id RETURNING * INTO v_c;
    v_ids := v_ids || v_c.id;
    INSERT INTO security_audit.audit_log (organization_id, actor_user_id, actor_email, action, entity_table, entity_id, new_data, metadata)
    VALUES (v_org, v_uid, nullif(auth.jwt() ->> 'email', ''), 'supplier_bill.void', 'supplier_bills', v_c.id::TEXT,
            jsonb_build_object('kind', v_c.kind, 'status', v_c.status, 'purchase_order_id', v_c.purchase_order_id),
            jsonb_build_object('source', 'supplier_bills_function', 'with_bill', p_bill));
  END LOOP;
  UPDATE public.supplier_bills SET status = 'void', voided_by = v_uid, voided_at = now(), void_reason = v_reason WHERE id = p_bill RETURNING * INTO v_row;
  v_ids := v_ids || v_row.id;
  INSERT INTO security_audit.audit_log (organization_id, actor_user_id, actor_email, action, entity_table, entity_id, new_data, metadata)
  VALUES (v_org, v_uid, nullif(auth.jwt() ->> 'email', ''), 'supplier_bill.void', 'supplier_bills', v_row.id::TEXT,
          jsonb_build_object('kind', v_row.kind, 'status', v_row.status, 'purchase_order_id', v_row.purchase_order_id),
          jsonb_build_object('source', 'supplier_bills_function', 'with_credits', cardinality(v_ids) - 1));
  RETURN jsonb_build_object('supplier_bill_id', v_row.id, 'status', v_row.status, 'voided_ids', to_jsonb(v_ids));
END
$$;
REVOKE ALL ON FUNCTION public.void_supplier_bill_with_credits(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.void_supplier_bill_with_credits(UUID, TEXT) TO authenticated;

DO $check$
BEGIN
  IF to_regclass('public.supplier_bills') IS NULL OR to_regclass('public.supplier_bill_lines') IS NULL
     OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.supplier_bills'::regclass)
     OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.supplier_bill_lines'::regclass)
     OR to_regprocedure('public.void_supplier_bill_with_credits(uuid, text)') IS NULL
     OR has_function_privilege('anon', 'public.void_supplier_bill_with_credits(uuid, text)', 'EXECUTE')
     OR (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename IN ('supplier_bills', 'supplier_bill_lines')) <> 2
     OR has_table_privilege('authenticated', 'public.supplier_bills', 'INSERT, UPDATE, DELETE, TRUNCATE')
     OR has_table_privilege('authenticated', 'public.supplier_bill_lines', 'INSERT, UPDATE, DELETE, TRUNCATE')
     OR has_table_privilege('anon', 'public.supplier_bills', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE')
     OR has_table_privilege('anon', 'public.supplier_bill_lines', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE') THEN
    RAISE EXCEPTION 'p193 self-check failed: the supplier bill tables are not as written';
  END IF;
END
$check$;
COMMIT;
