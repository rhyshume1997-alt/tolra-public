-- Rollback of p193 (supabase/proposals/p193_supplier_bills.sql). Drops ONLY what p193 added: the functions enter_supplier_bill,
-- approve_supplier_bill, reject_supplier_bill, void_supplier_bill, void_supplier_bill_with_credits, supplier_bill_flags, supplier_bills_caller, supplier_bills_guard,
-- supplier_bill_lines_guard and the tables public.supplier_bill_lines and public.supplier_bills (their policies, triggers, constraints and
-- indexes go with them). The filed bill files (p196) and PO files (067) are not touched.
-- REFUSES, changing nothing, while any bill, credit note or bill line exists: they are the company's own records of what suppliers charged,
-- and this file never deletes records. Safe to run when p193 is absent and safe to run twice. Run it BEFORE p191's and p196's rollbacks.
-- Inputs: the database. Outputs: twelve objects removed (2 tables and 10 functions) plus the trigger zz_goods_receipts_bills_guard on goods_receipts. Must not change: anything else. Production only with a separate yes.
BEGIN;
SET LOCAL lock_timeout = '5s';
DO $rollback_guard$
DECLARE
  v_rows BIGINT := 0;
BEGIN
  -- Through EXECUTE, so a second run (tables already gone) never plans a query on a missing table.
  -- Each table is locked BEFORE it is counted, so a bill entered meanwhile cannot slip in between the count and the drop.
  IF to_regclass('public.supplier_bills') IS NOT NULL THEN
    EXECUTE 'LOCK TABLE public.supplier_bills IN ACCESS EXCLUSIVE MODE';
    EXECUTE 'SELECT count(*) FROM public.supplier_bills' INTO v_rows;
    IF v_rows > 0 THEN
      RAISE EXCEPTION 'p193 rollback: % supplier bill(s) or credit note(s) exist; this file never deletes records, so nothing was changed', v_rows;
    END IF;
  END IF;
  IF to_regclass('public.supplier_bill_lines') IS NOT NULL THEN
    EXECUTE 'LOCK TABLE public.supplier_bill_lines IN ACCESS EXCLUSIVE MODE';
    EXECUTE 'SELECT count(*) FROM public.supplier_bill_lines' INTO v_rows;
    IF v_rows > 0 THEN
      RAISE EXCEPTION 'p193 rollback: supplier bill lines exist, so nothing was changed';
    END IF;
  END IF;
END
$rollback_guard$;
-- The trigger sits on p191's table: when p191 is absent (or already rolled back) there is no table, and DROP TRIGGER ... ON would raise.
DO $drop_trigger$
BEGIN
  IF to_regclass('public.goods_receipts') IS NOT NULL THEN
    EXECUTE 'DROP TRIGGER IF EXISTS zz_goods_receipts_bills_guard ON public.goods_receipts';
  END IF;
END
$drop_trigger$;
DROP FUNCTION IF EXISTS public.goods_receipts_bills_guard();
DROP FUNCTION IF EXISTS public.enter_supplier_bill(TEXT, UUID, TEXT, TEXT, DATE, DATE, UUID, UUID, NUMERIC, NUMERIC, NUMERIC, JSONB, UUID, UUID, UUID, TEXT, UUID);
DROP FUNCTION IF EXISTS public.approve_supplier_bill(UUID, TEXT, BOOLEAN);
DROP FUNCTION IF EXISTS public.reject_supplier_bill(UUID, TEXT);
DROP FUNCTION IF EXISTS public.void_supplier_bill_with_credits(UUID, TEXT);
DROP FUNCTION IF EXISTS public.void_supplier_bill(UUID, TEXT);
DROP TABLE IF EXISTS public.supplier_bill_lines;
DROP TABLE IF EXISTS public.supplier_bills;
DROP FUNCTION IF EXISTS public.supplier_bill_flags(UUID, TEXT, UUID, UUID, NUMERIC, NUMERIC, JSONB, UUID);
DROP FUNCTION IF EXISTS public.supplier_bills_guard();
DROP FUNCTION IF EXISTS public.supplier_bill_lines_guard();
DROP FUNCTION IF EXISTS public.supplier_bills_caller();
DO $check$
BEGIN
  IF to_regclass('public.supplier_bills') IS NOT NULL OR to_regclass('public.supplier_bill_lines') IS NOT NULL
     OR to_regprocedure('public.supplier_bills_caller()') IS NOT NULL OR to_regprocedure('public.approve_supplier_bill(uuid, text, boolean)') IS NOT NULL THEN
    RAISE EXCEPTION 'p193 rollback self-check failed: something p193 added is still there';
  END IF;
END
$check$;
COMMIT;
