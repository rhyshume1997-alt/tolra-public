-- Rollback of p191 (supabase/proposals/p191_goods_in.sql). Drops ONLY what p191 added: the functions receive_purchase_order_lines,
-- receive_purchase_order_in_full, void_goods_receipt, goods_in_receive, goods_in_line_qty, goods_in_caller, goods_receipts_guard,
-- goods_receipt_lines_guard and the tables public.goods_receipt_lines and public.goods_receipts (their triggers, policies, constraints and indexes
-- go with them). The purchase orders' status and received_at are left as they are (they are the company's own progress).
-- REFUSES, changing nothing, while p193 (supplier bills) is installed or while any goods receipt exists: the receipts are the company's own
-- records, exist nowhere else, and this file never deletes records. Safe to run when p191 is absent (nothing to do) and safe to run twice.
-- Run p193's rollback first if applied (p193 refers to goods receipts and goods_in_line_qty). After it the app treats the tables as missing
-- ("not available yet") and the purchase order page behaves as today.
-- Inputs: the database. Outputs: ten objects removed (8 functions, 2 tables). Must not change: anything else. Production only with a separate yes.
BEGIN;
SET LOCAL lock_timeout = '5s';
DO $rollback_guard$
DECLARE
  v_rows BIGINT := 0;
BEGIN
  IF to_regclass('public.supplier_bills') IS NOT NULL
     OR to_regprocedure('public.supplier_bill_flags(uuid,text,uuid,uuid,numeric,numeric,jsonb,uuid)') IS NOT NULL THEN
    RAISE EXCEPTION 'p191 rollback: p193 (supplier bills) is applied; roll back p193 first. Nothing was changed.';
  END IF;
  -- Through EXECUTE, so a second run (tables already gone) never plans a query on a missing table. Each table is locked before it is counted,
  -- so no receipt can be booked in between the count and the drop.
  IF to_regclass('public.goods_receipts') IS NOT NULL THEN
    EXECUTE 'LOCK TABLE public.goods_receipts IN ACCESS EXCLUSIVE MODE';
    EXECUTE 'SELECT count(*) FROM public.goods_receipts' INTO v_rows;
    IF v_rows > 0 THEN
      RAISE EXCEPTION 'p191 rollback: % goods receipt(s) exist; they exist nowhere else and this file never deletes records, so nothing was changed', v_rows;
    END IF;
  END IF;
  IF to_regclass('public.goods_receipt_lines') IS NOT NULL THEN
    EXECUTE 'LOCK TABLE public.goods_receipt_lines IN ACCESS EXCLUSIVE MODE';
    EXECUTE 'SELECT count(*) FROM public.goods_receipt_lines' INTO v_rows;
    IF v_rows > 0 THEN
      RAISE EXCEPTION 'p191 rollback: goods receipt lines exist, so nothing was changed';
    END IF;
  END IF;
END
$rollback_guard$;
DROP FUNCTION IF EXISTS public.receive_purchase_order_lines(UUID, JSONB, DATE, TEXT, UUID, UUID, TEXT, BOOLEAN, UUID);
DROP FUNCTION IF EXISTS public.receive_purchase_order_in_full(UUID, DATE, TEXT, UUID, UUID, TEXT, UUID);
DROP FUNCTION IF EXISTS public.void_goods_receipt(UUID, TEXT);
DROP FUNCTION IF EXISTS public.goods_in_receive(UUID, JSONB, BOOLEAN, DATE, TEXT, UUID, UUID, TEXT, BOOLEAN, UUID);
DROP TABLE IF EXISTS public.goods_receipt_lines;
DROP TABLE IF EXISTS public.goods_receipts;
DROP FUNCTION IF EXISTS public.goods_receipts_guard();
DROP FUNCTION IF EXISTS public.goods_receipt_lines_guard();
DROP FUNCTION IF EXISTS public.goods_in_line_qty(JSONB);
DROP FUNCTION IF EXISTS public.goods_in_caller();
DO $check$
BEGIN
  IF to_regclass('public.goods_receipts') IS NOT NULL OR to_regclass('public.goods_receipt_lines') IS NOT NULL
     OR to_regprocedure('public.goods_in_caller()') IS NOT NULL OR to_regprocedure('public.void_goods_receipt(uuid, text)') IS NOT NULL THEN
    RAISE EXCEPTION 'p191 rollback self-check failed: something p191 added is still there';
  END IF;
END
$check$;
COMMIT;
