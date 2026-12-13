-- Rollback of p194 (supabase/proposals/p194_supplier_quotes.sql). Drops ONLY what p194 added: the functions record_supplier_quote,
-- choose_supplier_quote, link_supplier_quote_po, withdraw_supplier_quote, supplier_quotes_caller, supplier_quotes_guard,
-- supplier_quote_lines_guard and the tables public.supplier_quote_lines and public.supplier_quotes (their policies, triggers, constraints and
-- indexes go with them). Purchase orders made from a quote are not touched (they were saved by today's purchase order path).
-- REFUSES, changing nothing, while any supplier quote or quote line exists: they are the company's own records, and this file never deletes
-- records. Safe to run when p194 is absent and safe to run twice. Run it BEFORE p196's rollback.
-- Inputs: the database. Outputs: nine objects removed. Must not change: anything else. Production only with a separate yes.
BEGIN;
SET LOCAL lock_timeout = '5s';
DO $rollback_guard$
DECLARE
  v_rows BIGINT := 0;
BEGIN
  -- Through EXECUTE, so a second run (tables already gone) never plans a query on a missing table. Locked before counting so no insert can race the drop.
  IF to_regclass('public.supplier_quotes') IS NOT NULL THEN
    EXECUTE 'LOCK TABLE public.supplier_quotes IN ACCESS EXCLUSIVE MODE';
    EXECUTE 'SELECT count(*) FROM public.supplier_quotes' INTO v_rows;
    IF v_rows > 0 THEN
      RAISE EXCEPTION 'p194 rollback: % supplier quote(s) exist; this file never deletes records, so nothing was changed', v_rows;
    END IF;
  END IF;
  IF to_regclass('public.supplier_quote_lines') IS NOT NULL THEN
    EXECUTE 'LOCK TABLE public.supplier_quote_lines IN ACCESS EXCLUSIVE MODE';
    EXECUTE 'SELECT count(*) FROM public.supplier_quote_lines' INTO v_rows;
    IF v_rows > 0 THEN
      RAISE EXCEPTION 'p194 rollback: supplier quote lines exist, so nothing was changed';
    END IF;
  END IF;
END
$rollback_guard$;
DROP FUNCTION IF EXISTS public.record_supplier_quote(UUID, TEXT, TEXT, DATE, DATE, INTEGER, TEXT, UUID, UUID, JSONB, UUID, UUID, TEXT, UUID);
DROP FUNCTION IF EXISTS public.choose_supplier_quote(UUID);
DROP FUNCTION IF EXISTS public.link_supplier_quote_po(UUID, UUID);
DROP FUNCTION IF EXISTS public.withdraw_supplier_quote(UUID, TEXT);
DROP TABLE IF EXISTS public.supplier_quote_lines;
DROP TABLE IF EXISTS public.supplier_quotes;
DROP FUNCTION IF EXISTS public.supplier_quotes_guard();
DROP FUNCTION IF EXISTS public.supplier_quote_lines_guard();
DROP FUNCTION IF EXISTS public.supplier_quotes_caller();
DO $check$
BEGIN
  IF to_regclass('public.supplier_quotes') IS NOT NULL OR to_regclass('public.supplier_quote_lines') IS NOT NULL
     OR to_regprocedure('public.supplier_quotes_caller()') IS NOT NULL OR to_regprocedure('public.link_supplier_quote_po(uuid, uuid)') IS NOT NULL THEN
    RAISE EXCEPTION 'p194 rollback self-check failed: something p194 added is still there';
  END IF;
END
$check$;
COMMIT;
