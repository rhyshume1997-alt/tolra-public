-- Rollback of p176 (supabase/proposals/p176_pricing_supplier_customer_rates.sql). Drops ONLY what p176 added: the triggers pricing_rates_clear_on_redesignation and
-- pricing_rates_clear_on_designation_insert (on public.company_pricing_costs), the functions pricing_rates_clear_on_redesignation, save_pricing_rates, pricing_rates_caller
-- and the tables public.customer_markup_rates, public.supplier_bought_in_rates, public.company_pricing_rate_settings (policies, constraints and indexes go with them).
-- REFUSES, changing nothing, while any saved rate exists (a supplier rate, a customer markup or a company fallback percent): those figures exist nowhere else and this
-- file never deletes them (export them first, or have the owner decide). A settings row that holds only a version and no figure is dropped with its table. Safe to run
-- when p176 is absent (nothing to do) and safe to run twice. Run it BEFORE the p172 rollback. After it, the app treats the tables as missing ("not available yet").
-- Inputs: the database. Outputs: eight objects removed. Must not change: anything else (p172's table, columns, policy and functions are untouched). Production only with a separate yes.
BEGIN;
DO $rollback_guard$
BEGIN
  -- Nested IFs on purpose: a query that names a missing table fails at planning, so each table is only looked at once it is known to exist.
  IF to_regclass('public.supplier_bought_in_rates') IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM public.supplier_bought_in_rates) THEN
      RAISE EXCEPTION 'p176 rollback: supplier bought-in rates exist; they exist nowhere else and this file never deletes them, so nothing was changed';
    END IF;
  END IF;
  IF to_regclass('public.customer_markup_rates') IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM public.customer_markup_rates) THEN
      RAISE EXCEPTION 'p176 rollback: customer markups exist; they exist nowhere else and this file never deletes them, so nothing was changed';
    END IF;
  END IF;
  IF to_regclass('public.company_pricing_rate_settings') IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM public.company_pricing_rate_settings WHERE fallback_bought_in_pct IS NOT NULL) THEN
      RAISE EXCEPTION 'p176 rollback: a company-wide bought-in percent exists; it exists nowhere else and this file never deletes it, so nothing was changed';
    END IF;
  END IF;
END
$rollback_guard$;
DO $drop_triggers$
BEGIN
  IF to_regclass('public.company_pricing_costs') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS pricing_rates_clear_on_redesignation ON public.company_pricing_costs;
    DROP TRIGGER IF EXISTS pricing_rates_clear_on_designation_insert ON public.company_pricing_costs;
  END IF;
END
$drop_triggers$;
DROP FUNCTION IF EXISTS public.pricing_rates_clear_on_redesignation();
DROP FUNCTION IF EXISTS public.save_pricing_rates(JSONB, INTEGER);
DROP FUNCTION IF EXISTS public.pricing_rates_caller();
DROP TABLE IF EXISTS public.customer_markup_rates;
DROP TABLE IF EXISTS public.supplier_bought_in_rates;
DROP TABLE IF EXISTS public.company_pricing_rate_settings;
COMMIT;
