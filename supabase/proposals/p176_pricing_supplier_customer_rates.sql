-- p176 (proposed release 176): Pricing and profit, stage A2 (Settings > Costing): the bought-in percentage PER SUPPLIER (with a company-wide fallback for
-- suppliers that have none) and the markup percentage PER CUSTOMER (15 to 200; owner 1 Dec: the plan said 15 to 50, the owner widened the top to 200). Visible and editable by the ONE designated costing viewer of p172 only
-- (owner-approved 1 Dec: migration allowed for this proposal SQL and the scratch rehearsal only).
-- PROPOSAL ONLY. Not applied to production. Rehearsed on the scratch database only: supabase/proposals/p176_pricing_supplier_customer_rates.rehearsal.md.
-- Rollback: supabase/proposals/p176_pricing_supplier_customer_rates.rollback.sql (refuses while any saved rate exists).
-- REQUIRES p172 (public.company_pricing_costs and the helpers). Apply p176 after p172; roll p176 back BEFORE p172 (the policies here depend on the p172 table,
--   so dropping that table first is refused by the database).
--
-- OUTPUTS (all new): three tables, one trigger function with two triggers, two functions:
--   public.company_pricing_rate_settings  ONE row per company: the company-wide fallback bought-in percent and the save version.
--   public.supplier_bought_in_rates       one row per supplier that HAS a percent (no row = not entered): organization_id, supplier_id, bought_in_pct 0..200.
--   public.customer_markup_rates          one row per customer that HAS a markup (no row = not entered): organization_id, customer_id, markup_pct 15..50.
--   public.pricing_rates_caller()                     internal guard (no grant to any browser role): company + admin + not support + not read-only + IS the designated viewer.
--   public.save_pricing_rates(jsonb, int)             the designated person only: saves the fallback and any number of supplier / customer rates in ONE call.
--   public.pricing_rates_clear_on_redesignation()     trigger function (no grant): deletes this company's rates when the designated person changes.
-- WHY NEW TABLES (not columns on suppliers / customers): office, workshop and viewer roles can read those two tables, so a column there would leak the figure.
--   The rates live where only the designated person's row-level-security predicate lets them out.
-- WHO CAN DO WHAT (the same model as p172):
--   * READ (row-level security, one select policy per table): only the designated person (company_pricing_costs.profit_viewer_id = auth.uid()), only in their own
--     session company, only while still an active admin and never in a support session (added over p172: rehearsal showed a platform-owner support session
--     recorded as designee by the table owner would otherwise read; the app functions can never designate one). Every other admin, office, workshop, viewer, anon, other company and a platform-owner support session
--     reads nothing (zero rows). With nobody designated nobody reads or writes.
--   * WRITE: no INSERT/UPDATE/DELETE grant and no write policy for any browser role. Only save_pricing_rates writes (SECURITY DEFINER, search_path pg_catalog, public);
--     it starts with pricing_rates_caller(): assert_privileged_aal(), a session company, role admin, NOT a support session, NOT read-only, AND the caller must BE the
--     designated person. Anybody else (another admin included) gets 42501.
--   * SAVE: p_values is {"fallbackBoughtInPct": number|null, "suppliers": [{"id","pct"}], "customers": [{"id","pct"}]}. Every key is optional (absent = leave as it is);
--     pct null = remove that rate (back to "not entered"). Bounds: bought-in percent 0..200 (also the fallback), markup 15..200 inclusive; outside = 22023. Unknown keys,
--     non-uuid ids, duplicate ids, more than 500 entries a list = 22023. A supplier or customer that is not in the caller's company (or does not exist) = 22023, the same
--     refusal for both, so ids of other companies cannot be probed. One company version guards the whole save: a stale p_base_version is refused (40001, hint
--     stale_version) and NOTHING is written (one transaction). Nothing has a default: a new company holds no rate at all.
-- RE-DESIGNATION: p172 blanks its own figures whenever the designated person changes (including clearing to nobody). The rates are cleared the same way, in the same
--   transaction, by an AFTER UPDATE OF profit_viewer_id trigger (and an AFTER INSERT trigger, so a p172 row deleted and created again cannot hand leftover rates to a later designee)
--   on public.company_pricing_costs. THIS IS THE ONE PLACE p176 TOUCHES A p172 TABLE: it adds two triggers and changes no column, constraint, policy or function of p172.
-- DELETING A SUPPLIER OR CUSTOMER: the foreign keys are ON DELETE CASCADE. A deleted supplier or customer can never be blocked by a rate (the delete goes through) and its
--   rate goes with it, so no orphaned figure is left behind that nobody could see or remove. (The cascade is a database action; nothing is audited for it.)
-- AUDIT: each save (and a re-designation that cleared rates) writes one security_audit.audit_log row from inside the function: the action, the company, the version and
--   COUNTS of entries. NEVER a rate, a percent, a name or an id of a supplier or customer.
-- MUST NOT CHANGE: any existing table, column, policy, function or grant (the two triggers on company_pricing_costs are the only addition). Nothing is gated here (the app keeps
--   it behind the pricing-costs:on company switch and treats a missing table or function as "not available yet").
-- NOTE for the data wipe: the three new tables have an organization_id and are KEPT company records (not operational data); supabase/cutover/wipe_operational_data.sql
--   is not on main yet, so whoever lands it must classify them KEPT (rows tied to a deleted supplier or customer go by the cascade anyway).
BEGIN;

DO $p176_guard$
BEGIN
  IF to_regclass('public.company_pricing_costs') IS NULL THEN
    RAISE EXCEPTION 'p176 needs p172 (public.company_pricing_costs) applied first; nothing was changed';
  END IF;
  IF to_regclass('public.suppliers') IS NULL OR to_regclass('public.customers') IS NULL THEN
    RAISE EXCEPTION 'p176 needs public.suppliers and public.customers; nothing was changed';
  END IF;
END
$p176_guard$;

-- ---- 1. The tables --------------------------------------------------------------------------------------------------------------
CREATE TABLE public.company_pricing_rate_settings (
  organization_id        UUID PRIMARY KEY REFERENCES public.organizations(id) ON DELETE CASCADE,
  fallback_bought_in_pct NUMERIC(5,2) CONSTRAINT company_pricing_rate_settings_fallback CHECK (fallback_bought_in_pct IS NULL OR fallback_bought_in_pct BETWEEN 0 AND 200),
  version                INTEGER NOT NULL DEFAULT 0 CONSTRAINT company_pricing_rate_settings_version CHECK (version >= 0),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by             UUID
);

CREATE TABLE public.supplier_bought_in_rates (
  supplier_id     UUID PRIMARY KEY REFERENCES public.suppliers(id) ON DELETE CASCADE,
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  bought_in_pct   NUMERIC(5,2) NOT NULL CONSTRAINT supplier_bought_in_rates_pct CHECK (bought_in_pct BETWEEN 0 AND 200),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by      UUID
);
CREATE INDEX supplier_bought_in_rates_org_idx ON public.supplier_bought_in_rates (organization_id);

CREATE TABLE public.customer_markup_rates (
  customer_id     UUID PRIMARY KEY REFERENCES public.customers(id) ON DELETE CASCADE,
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  markup_pct      NUMERIC(5,2) NOT NULL CONSTRAINT customer_markup_rates_pct CHECK (markup_pct BETWEEN 15 AND 200),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by      UUID
);
CREATE INDEX customer_markup_rates_org_idx ON public.customer_markup_rates (organization_id);

-- ---- 2. Row security and grants (select for the designated person only; no write grant) -------------------------------------------
ALTER TABLE public.company_pricing_rate_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.supplier_bought_in_rates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customer_markup_rates ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.company_pricing_rate_settings FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.supplier_bought_in_rates FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.customer_markup_rates FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.company_pricing_rate_settings TO authenticated;
GRANT SELECT ON public.supplier_bought_in_rates TO authenticated;
GRANT SELECT ON public.customer_markup_rates TO authenticated;
-- The predicate is p172's: own session company, the designated person (read through p172's own select policy), still an active admin.
CREATE POLICY "company_pricing_rate_settings viewer select" ON public.company_pricing_rate_settings FOR SELECT TO authenticated
  USING (organization_id = (SELECT public.current_user_organization_id())
         AND EXISTS (SELECT 1 FROM public.company_pricing_costs c WHERE c.organization_id = company_pricing_rate_settings.organization_id AND c.profit_viewer_id = (SELECT auth.uid()))
         AND (SELECT public.has_org_role(ARRAY['admin']))
         AND (SELECT CASE WHEN auth.uid() IS NULL THEN FALSE ELSE NOT coalesce((public.my_session() ->> 'support')::BOOLEAN, FALSE) END));
CREATE POLICY "supplier_bought_in_rates viewer select" ON public.supplier_bought_in_rates FOR SELECT TO authenticated
  USING (organization_id = (SELECT public.current_user_organization_id())
         AND EXISTS (SELECT 1 FROM public.company_pricing_costs c WHERE c.organization_id = supplier_bought_in_rates.organization_id AND c.profit_viewer_id = (SELECT auth.uid()))
         AND (SELECT public.has_org_role(ARRAY['admin']))
         AND (SELECT CASE WHEN auth.uid() IS NULL THEN FALSE ELSE NOT coalesce((public.my_session() ->> 'support')::BOOLEAN, FALSE) END));
CREATE POLICY "customer_markup_rates viewer select" ON public.customer_markup_rates FOR SELECT TO authenticated
  USING (organization_id = (SELECT public.current_user_organization_id())
         AND EXISTS (SELECT 1 FROM public.company_pricing_costs c WHERE c.organization_id = customer_markup_rates.organization_id AND c.profit_viewer_id = (SELECT auth.uid()))
         AND (SELECT public.has_org_role(ARRAY['admin']))
         AND (SELECT CASE WHEN auth.uid() IS NULL THEN FALSE ELSE NOT coalesce((public.my_session() ->> 'support')::BOOLEAN, FALSE) END));

-- ---- 3. Caller guard (internal): the p172 pattern, plus the caller must BE the designated person -----------------------------------
CREATE FUNCTION public.pricing_rates_caller()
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
  IF auth.uid() IS NULL OR v_org IS NULL OR NOT public.has_org_role(ARRAY['admin'])
     OR coalesce((v_session ->> 'support')::BOOLEAN, FALSE) OR coalesce((v_session ->> 'read_only')::BOOLEAN, FALSE)
     OR NOT EXISTS (SELECT 1 FROM public.company_pricing_costs c WHERE c.organization_id = v_org AND c.profit_viewer_id = auth.uid()) THEN
    RAISE EXCEPTION 'Not permitted' USING ERRCODE = '42501';
  END IF;
  RETURN v_org;
END
$$;
REVOKE ALL ON FUNCTION public.pricing_rates_caller() FROM PUBLIC, anon, authenticated;

-- ---- 4. Save the rates (the designated person only), one call ----------------------------------------------------------------------
CREATE FUNCTION public.save_pricing_rates(p_values JSONB, p_base_version INTEGER)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org       UUID := public.pricing_rates_caller();
  v_uid       UUID := auth.uid();
  v_key       TEXT;
  v_list      TEXT;
  v_e         JSONB;
  v_id        UUID;
  v_pct       NUMERIC;
  v_seen      UUID[];
  v_version   INTEGER;
  v_set_fb    BOOLEAN := FALSE;
  v_fb        NUMERIC;
  v_n_sup     INTEGER := 0;
  v_n_cus     INTEGER := 0;
  v_new       INTEGER;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('pricing-rates:' || v_org::TEXT, 0));

  IF p_values IS NULL OR jsonb_typeof(p_values) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'Invalid rates' USING ERRCODE = '22023';
  END IF;
  FOR v_key IN SELECT jsonb_object_keys(p_values) LOOP
    IF v_key NOT IN ('fallbackBoughtInPct', 'suppliers', 'customers') THEN
      RAISE EXCEPTION 'Invalid rates' USING ERRCODE = '22023';
    END IF;
  END LOOP;

  IF p_values ? 'fallbackBoughtInPct' THEN
    IF jsonb_typeof(p_values -> 'fallbackBoughtInPct') NOT IN ('number', 'null') THEN
      RAISE EXCEPTION 'Invalid rates' USING ERRCODE = '22023';
    END IF;
    v_set_fb := TRUE;
    v_fb := (p_values ->> 'fallbackBoughtInPct')::NUMERIC;
    IF v_fb IS NOT NULL AND (v_fb < 0 OR v_fb > 200) THEN
      RAISE EXCEPTION 'The bought-in percent must be from 0 to 200' USING ERRCODE = '22023';
    END IF;
  END IF;

  SELECT s.version INTO v_version FROM public.company_pricing_rate_settings s WHERE s.organization_id = v_org FOR UPDATE;
  IF p_base_version IS DISTINCT FROM coalesce(v_version, 0) THEN
    RAISE EXCEPTION 'These rates changed since you opened them; reload before saving' USING ERRCODE = '40001', HINT = 'stale_version';
  END IF;

  -- Suppliers, then customers: the same shape check, then the company check, then the write.
  FOREACH v_list IN ARRAY ARRAY['suppliers', 'customers'] LOOP
    IF NOT (p_values ? v_list) OR jsonb_typeof(p_values -> v_list) = 'null' THEN CONTINUE; END IF;
    IF jsonb_typeof(p_values -> v_list) IS DISTINCT FROM 'array' OR jsonb_array_length(p_values -> v_list) > 500 THEN
      RAISE EXCEPTION 'Invalid rates' USING ERRCODE = '22023';
    END IF;
    v_seen := ARRAY[]::UUID[];
    FOR v_e IN SELECT value FROM jsonb_array_elements(p_values -> v_list) LOOP
      IF jsonb_typeof(v_e) IS DISTINCT FROM 'object' OR EXISTS (SELECT 1 FROM jsonb_object_keys(v_e) k WHERE k NOT IN ('id', 'pct'))
         OR jsonb_typeof(v_e -> 'id') IS DISTINCT FROM 'string'
         OR (v_e ->> 'id') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
         OR NOT (v_e ? 'pct') OR jsonb_typeof(v_e -> 'pct') NOT IN ('number', 'null') THEN
        RAISE EXCEPTION 'Invalid rates' USING ERRCODE = '22023';
      END IF;
      v_id := (v_e ->> 'id')::UUID;
      v_pct := (v_e ->> 'pct')::NUMERIC;
      IF v_id = ANY (v_seen) THEN
        RAISE EXCEPTION 'Invalid rates' USING ERRCODE = '22023';
      END IF;
      v_seen := v_seen || v_id;
      IF v_list = 'suppliers' THEN
        IF NOT EXISTS (SELECT 1 FROM public.suppliers s WHERE s.id = v_id AND s.organization_id = v_org) THEN
          RAISE EXCEPTION 'Choose a supplier of this company' USING ERRCODE = '22023';
        END IF;
        IF v_pct IS NOT NULL AND (v_pct < 0 OR v_pct > 200) THEN
          RAISE EXCEPTION 'The bought-in percent must be from 0 to 200' USING ERRCODE = '22023';
        END IF;
        IF v_pct IS NULL THEN
          DELETE FROM public.supplier_bought_in_rates r WHERE r.supplier_id = v_id AND r.organization_id = v_org;
        ELSE
          INSERT INTO public.supplier_bought_in_rates AS r (supplier_id, organization_id, bought_in_pct, updated_by) VALUES (v_id, v_org, round(v_pct, 2), v_uid)
          ON CONFLICT (supplier_id) DO UPDATE SET bought_in_pct = EXCLUDED.bought_in_pct, updated_at = now(), updated_by = v_uid WHERE r.organization_id = v_org;
        END IF;
        v_n_sup := v_n_sup + 1;
      ELSE
        IF NOT EXISTS (SELECT 1 FROM public.customers c WHERE c.id = v_id AND c.organization_id = v_org) THEN
          RAISE EXCEPTION 'Choose a customer of this company' USING ERRCODE = '22023';
        END IF;
        IF v_pct IS NOT NULL AND (v_pct < 15 OR v_pct > 200) THEN
          RAISE EXCEPTION 'The markup must be from 15 to 200 percent' USING ERRCODE = '22023';
        END IF;
        IF v_pct IS NULL THEN
          DELETE FROM public.customer_markup_rates r WHERE r.customer_id = v_id AND r.organization_id = v_org;
        ELSE
          INSERT INTO public.customer_markup_rates AS r (customer_id, organization_id, markup_pct, updated_by) VALUES (v_id, v_org, round(v_pct, 2), v_uid)
          ON CONFLICT (customer_id) DO UPDATE SET markup_pct = EXCLUDED.markup_pct, updated_at = now(), updated_by = v_uid WHERE r.organization_id = v_org;
        END IF;
        v_n_cus := v_n_cus + 1;
      END IF;
    END LOOP;
  END LOOP;

  INSERT INTO public.company_pricing_rate_settings AS s (organization_id, fallback_bought_in_pct, version, updated_by)
  VALUES (v_org, CASE WHEN v_set_fb THEN round(v_fb, 2) ELSE NULL END, 1, v_uid)
  ON CONFLICT (organization_id) DO UPDATE
    SET fallback_bought_in_pct = CASE WHEN v_set_fb THEN round(v_fb, 2) ELSE s.fallback_bought_in_pct END,
        version = s.version + 1, updated_at = now(), updated_by = v_uid
  RETURNING s.version INTO v_new;

  INSERT INTO security_audit.audit_log (organization_id, actor_user_id, actor_email, action, entity_table, entity_id, new_data, metadata)
  VALUES (v_org, v_uid, nullif(auth.jwt() ->> 'email', ''), 'pricing_rates.save', 'company_pricing_rate_settings', v_org::TEXT,
          jsonb_build_object('version', v_new, 'suppliers_touched', v_n_sup, 'customers_touched', v_n_cus, 'fallback_touched', v_set_fb),
          jsonb_build_object('source', 'pricing_rates_function'));

  RETURN jsonb_build_object('version', v_new, 'suppliers_touched', v_n_sup, 'customers_touched', v_n_cus);
END
$$;
REVOKE ALL ON FUNCTION public.save_pricing_rates(JSONB, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_pricing_rates(JSONB, INTEGER) TO authenticated;

-- ---- 5. Re-designation clears the rates, in the same transaction (the one touch of a p172 table: two triggers, nothing else) ----------
CREATE FUNCTION public.pricing_rates_clear_on_redesignation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org   UUID := NEW.organization_id;
  v_sup   INTEGER;
  v_cus   INTEGER;
  v_set   INTEGER;
BEGIN
  DELETE FROM public.supplier_bought_in_rates WHERE organization_id = v_org;
  GET DIAGNOSTICS v_sup = ROW_COUNT;
  DELETE FROM public.customer_markup_rates WHERE organization_id = v_org;
  GET DIAGNOSTICS v_cus = ROW_COUNT;
  DELETE FROM public.company_pricing_rate_settings WHERE organization_id = v_org;
  GET DIAGNOSTICS v_set = ROW_COUNT;
  IF v_sup + v_cus + v_set > 0 THEN
    INSERT INTO security_audit.audit_log (organization_id, actor_user_id, actor_email, action, entity_table, entity_id, new_data, metadata)
    VALUES (v_org, auth.uid(), nullif(auth.jwt() ->> 'email', ''), 'pricing_rates.cleared', 'company_pricing_rate_settings', v_org::TEXT,
            jsonb_build_object('suppliers_cleared', v_sup, 'customers_cleared', v_cus, 'settings_cleared', v_set),
            jsonb_build_object('source', 'pricing_rates_trigger', 'trigger_op', TG_OP));
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION public.pricing_rates_clear_on_redesignation() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER pricing_rates_clear_on_redesignation
  AFTER UPDATE OF profit_viewer_id ON public.company_pricing_costs
  FOR EACH ROW WHEN (OLD.profit_viewer_id IS DISTINCT FROM NEW.profit_viewer_id)
  EXECUTE FUNCTION public.pricing_rates_clear_on_redesignation();
CREATE TRIGGER pricing_rates_clear_on_designation_insert
  AFTER INSERT ON public.company_pricing_costs
  FOR EACH ROW
  EXECUTE FUNCTION public.pricing_rates_clear_on_redesignation();
COMMIT;
