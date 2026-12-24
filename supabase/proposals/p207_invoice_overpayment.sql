-- p207 (proposed release 207): a payment bigger than the invoice owes can be recorded, and the extra is kept as customer credit.
-- PROPOSAL ONLY. Not applied anywhere hosted. Rollback: p207_invoice_overpayment.rollback.sql.
-- Needs 032 (invoice_payments, record_invoice_payment), 034 (customer credit) and 089 (invoice_receipts_guard); refuses, changing nothing, otherwise.
-- WHY: payments are written only by record_invoice_payment, which refuses anything over the balance, so money really received (150.00 on
--   a 100.00 invoice, or an invoice paid twice) could not be entered. The credit itself, applying it and refunding it have worked since 034.
-- WHAT IT ADDS: ONE function, record_invoice_overpayment. It is record_invoice_payment (same role, second step, section, field checks,
--   invoice lock, request id, drift check and refusals) except that:
--   * p_credit is the extra the person was shown and agreed to. It must equal the payment less what is owed at that moment, so a payment
--     recorded meanwhile by someone else is refused, and an ordinary payment can never go through here;
--   * p_seen_paid is what the person saw as received so far. It must still be so: on an invoice already paid, two people entering the same
--     extra would otherwise both get through, as the extra alone is the same figure for each;
--   * an invoice with imported payments still to confirm, or one marked paid with nothing recorded, is refused (the extra can't be told apart);
--   * the invoice becomes paid, or stays paid with its own settled date; the answer and the audit entry give the balance as 0 and the credit.
-- NOT CHANGED: record_invoice_payment, every other function, every table, column, check, policy, grant and row. VAT and totals are not touched.
-- Idempotent, one transaction, self-checked at the end. Until it is applied the app refuses more than the balance, as today.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $needs$
BEGIN
  IF to_regprocedure('public.record_invoice_payment(uuid,numeric,date,text,text,uuid)') IS NULL OR to_regprocedure('public.customer_credit(text)') IS NULL
     OR to_regprocedure('public.apply_customer_credit(uuid,uuid,numeric,uuid)') IS NULL OR to_regprocedure('public.assert_privileged_aal()') IS NULL
     OR to_regprocedure('public.section_allowed(text)') IS NULL OR to_regclass('public.customer_credit_ledger') IS NULL
     OR to_regclass('security_audit.audit_log') IS NULL THEN
    RAISE EXCEPTION 'p207 needs 032 and 034 applied first; nothing was changed';
  END IF;
  -- The guard on the invoice's paid figures must still let a payment function through by this setting.
  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE oid = to_regprocedure('public.invoice_receipts_guard()') AND prosrc LIKE '%quoteflow.invoice_payment%') THEN
    RAISE EXCEPTION 'p207 needs 089 (invoice_receipts_guard) as this repository has it; nothing was changed';
  END IF;
END
$needs$;

CREATE OR REPLACE FUNCTION public.record_invoice_overpayment(p_invoice uuid, p_amount numeric, p_paid_on date, p_method text, p_reference text, p_request_id uuid, p_credit numeric, p_seen_paid numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'security_audit'
AS $function$
DECLARE
  v_org     UUID := public.current_user_organization_id();
  v_user    UUID := auth.uid();
  v_today   DATE := (now() AT TIME ZONE 'Europe/London')::DATE;
  v_inv     RECORD;
  v_status  TEXT;
  v_label   TEXT;
  v_ref     TEXT := nullif(btrim(p_reference), '');
  v_method  TEXT := nullif(btrim(p_method), '');
  v_sum     NUMERIC(12,2);
  v_balance NUMERIC(12,2);
  v_new_sum NUMERIC(12,2);
  v_new_status TEXT;
  v_paid_at TIMESTAMPTZ;
  v_payment UUID;
  v_email   TEXT;
  v_prior   RECORD;
  v_credit  NUMERIC(12,2);
BEGIN
  PERFORM public.assert_privileged_aal();
  IF v_org IS NULL OR v_user IS NULL OR NOT public.has_org_role(ARRAY['admin', 'office']) OR NOT public.section_allowed('invoices') THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  IF p_request_id IS NULL THEN
    RAISE EXCEPTION 'A request id is required.' USING ERRCODE = '22023';
  END IF;
  IF p_amount IS NULL OR p_amount <= 0 OR p_amount = 'NaN'::NUMERIC THEN
    RAISE EXCEPTION 'The payment must be more than zero.' USING ERRCODE = '22023';
  END IF;
  -- record_invoice_payment never meets a silly figure (it refuses anything over the balance), so the size is checked here.
  IF p_amount > 99999999.99 THEN
    RAISE EXCEPTION 'That is too much for one payment: nothing was recorded. Check the amount.' USING ERRCODE = '22023';
  END IF;
  IF p_amount <> round(p_amount, 2) THEN
    RAISE EXCEPTION 'The payment can have at most two decimal places (pence); it is not rounded.' USING ERRCODE = '22023';
  END IF;
  IF p_paid_on IS NULL THEN
    RAISE EXCEPTION 'The date the payment was received is required.' USING ERRCODE = '22023';
  END IF;
  IF p_paid_on > v_today THEN
    RAISE EXCEPTION 'The payment date can''t be in the future.' USING ERRCODE = '22023';
  END IF;
  IF v_method IS NOT NULL AND v_method NOT IN ('BACS', 'cheque', 'card', 'cash', 'other') THEN
    RAISE EXCEPTION 'The payment method must be BACS, cheque, card, cash or other.' USING ERRCODE = '22023';
  END IF;
  IF length(v_ref) > 100 THEN
    RAISE EXCEPTION 'The payment reference can be at most 100 characters.' USING ERRCODE = '22023';
  END IF;

  SELECT id, invoice_ref, status, total, amount_paid, credited_amount, refunded_amount, payment_unverified, paid_at INTO v_inv
  FROM public.invoices WHERE id = p_invoice AND organization_id = v_org FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invoice not found' USING ERRCODE = 'P0002';
  END IF;
  -- The same request again (with the invoice locked, so also when two arrive together): the first one stands.
  SELECT id, invoice_id INTO v_prior FROM public.invoice_payments WHERE organization_id = v_org AND request_id = p_request_id;
  IF FOUND THEN
    IF v_prior.invoice_id <> p_invoice THEN
      RAISE EXCEPTION 'That request id was used for another invoice.' USING ERRCODE = '22023';
    END IF;
    SELECT coalesce(sum(amount), 0) INTO v_sum FROM public.invoice_payments WHERE invoice_id = p_invoice;
    v_balance := v_inv.total - v_sum - (v_inv.credited_amount - v_inv.refunded_amount);
    RETURN jsonb_build_object('payment_id', v_prior.id, 'amount_paid', v_sum, 'balance_due', greatest(v_balance, 0),
                              'customer_credit', greatest(-v_balance, 0), 'status', v_inv.status, 'repeated', TRUE);
  END IF;
  v_status := lower(coalesce(v_inv.status, 'draft'));
  v_label := coalesce(v_inv.invoice_ref, 'This invoice');
  IF v_status = 'draft' THEN
    RAISE EXCEPTION '% is still a draft: issue it before recording a payment.', v_label USING ERRCODE = '22023';
  END IF;
  IF v_status IN ('void', 'voided', 'cancelled', 'canceled', 'credited', 'written_off') THEN
    RAISE EXCEPTION '% is % and can''t take a payment.', v_label, v_status USING ERRCODE = '22023';
  END IF;

  SELECT coalesce(sum(amount), 0) INTO v_sum FROM public.invoice_payments WHERE invoice_id = p_invoice;
  IF v_sum IS DISTINCT FROM v_inv.amount_paid THEN
    RAISE EXCEPTION '% shows % paid but its payments add up to %: nothing was recorded. Ask for the payments to be checked.',
      v_label, chr(163) || to_char(v_inv.amount_paid, 'FM999999990.00'), chr(163) || to_char(v_sum, 'FM999999990.00') USING ERRCODE = '22023';
  END IF;
  v_balance := v_inv.total - v_sum - (v_inv.credited_amount - v_inv.refunded_amount); -- credits applied to the invoice (034) are not payments, but they settle it
  IF v_inv.payment_unverified THEN
    RAISE EXCEPTION '% has imported payments still to be confirmed: confirm them before recording more than it owes.', v_label USING ERRCODE = '22023';
  END IF;
  IF v_status = 'paid' AND (v_sum <= 0 OR v_balance > 0) THEN
    RAISE EXCEPTION '% is marked paid but what was received was never recorded, so extra money can''t be told apart: nothing was recorded.', v_label USING ERRCODE = '22023';
  END IF;
  -- The extra the person was shown and agreed to. If anything changed on the invoice since, the extra is a different figure: ask again.
  IF p_credit IS NULL OR p_credit <= 0 OR p_credit IS DISTINCT FROM p_amount - greatest(v_balance, 0) THEN
    RAISE EXCEPTION 'What % owes has changed (now %): nothing was recorded. Close this box, check the invoice and try again.', v_label, chr(163) || to_char(greatest(v_balance, 0), 'FM999999990.00') USING ERRCODE = '22023';
  END IF;

  -- On an invoice already paid the extra is the same figure however many people type it, so the amount received so far must match too.
  IF p_seen_paid IS DISTINCT FROM v_sum THEN
    RAISE EXCEPTION '% has had a payment recorded or reversed since this box was opened (% received so far): nothing was recorded. Close this box, check the invoice and try again.', v_label, chr(163) || to_char(v_sum, 'FM999999990.00') USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.invoice_payments (organization_id, invoice_id, amount, paid_on, method, reference, source, created_by, request_id)
  VALUES (v_org, p_invoice, p_amount, p_paid_on, v_method, v_ref, 'recorded', v_user, p_request_id)
  RETURNING id INTO v_payment;

  v_new_sum := v_sum + p_amount;
  v_new_status := 'paid'; -- more than the balance has come in
  v_credit := v_new_sum + v_inv.credited_amount - v_inv.refunded_amount - v_inv.total; -- all the credit now on the invoice, as customer_credit() counts it
  -- The date that clears the invoice, held at midday UTC so it reads as the same day in any UK time zone. Already paid: it keeps its date.
  v_paid_at := CASE WHEN v_status = 'paid' THEN v_inv.paid_at ELSE (p_paid_on + TIME '12:00') AT TIME ZONE 'UTC' END;
  PERFORM set_config('quoteflow.invoice_payment', p_invoice::TEXT, TRUE);
  UPDATE public.invoices SET amount_paid = v_new_sum, status = v_new_status, paid_at = v_paid_at
   WHERE id = p_invoice;
  PERFORM set_config('quoteflow.invoice_payment', '', TRUE);

  SELECT p.email INTO v_email FROM public.user_profiles p WHERE p.id = v_user;
  -- credit_amount and customer_credit_total: names the history's own money rule (is_money_key) hides from people who may not see money.
  INSERT INTO security_audit.audit_log (organization_id, actor_user_id, actor_email, action, entity_table, entity_id, metadata)
  VALUES (v_org, v_user, coalesce(nullif(auth.jwt() ->> 'email', ''), v_email), 'RECORD_PAYMENT', 'invoices', p_invoice::TEXT,
          jsonb_build_object('source', 'write_audit', 'payment_id', v_payment, 'invoice_ref', v_inv.invoice_ref, 'amount', p_amount,
                             'paid_on', p_paid_on, 'method', v_method, 'reference', v_ref, 'balance_due', 0,
                             'status', v_new_status, 'credit_amount', p_credit, 'customer_credit_total', v_credit));
  RETURN jsonb_build_object('payment_id', v_payment, 'amount_paid', v_new_sum, 'balance_due', 0, 'customer_credit', v_credit, 'status', v_new_status);
END
$function$;

REVOKE ALL ON FUNCTION public.record_invoice_overpayment(uuid,numeric,date,text,text,uuid,numeric,numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_invoice_overpayment(uuid,numeric,date,text,text,uuid,numeric,numeric) TO authenticated;

DO $check$
BEGIN
  IF to_regprocedure('public.record_invoice_overpayment(uuid,numeric,date,text,text,uuid,numeric,numeric)') IS NULL
     OR has_function_privilege('anon', 'public.record_invoice_overpayment(uuid,numeric,date,text,text,uuid,numeric,numeric)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.record_invoice_overpayment(uuid,numeric,date,text,text,uuid,numeric,numeric)', 'EXECUTE') THEN
    RAISE EXCEPTION 'p207 self-check failed; rolled back';
  END IF;
END
$check$;
COMMIT;
