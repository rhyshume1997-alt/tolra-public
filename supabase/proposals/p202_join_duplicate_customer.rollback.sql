-- Rolls back p202 (proposal). ONLY with approval, after a backup. Puts customers_in_use_guard back exactly as it was and drops the join.
-- Records already joined stay as they are and keep working; the old ones stay under Archived,
-- without their e-mail address (it is in the JOIN_CUSTOMERS audit entry, email_cleared; this file puts none back). Refuses, changing nothing, if the guard is
-- neither p202's body nor the one before it. Safe to run twice.
BEGIN;
SET LOCAL lock_timeout = '5s';
DO $r$
BEGIN
  IF (SELECT md5(regexp_replace(p.prosrc, '\s', '', 'g')) FROM pg_proc p WHERE p.oid = to_regprocedure('public.customers_in_use_guard()')) IS DISTINCT FROM '0fbdd7881d71abb141a05575b174ed80'
     AND (SELECT md5(regexp_replace(p.prosrc, '\s', '', 'g')) FROM pg_proc p WHERE p.oid = to_regprocedure('public.customers_in_use_guard()')) IS DISTINCT FROM 'f0eacba59c9e666f82083ff030cc966c' THEN
    RAISE EXCEPTION 'p202 rollback: customers_in_use_guard was changed by something later; roll that back first; nothing was changed';
  END IF;
END
$r$;
CREATE OR REPLACE FUNCTION public.customers_in_use_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_org  UUID := OLD.organization_id;
  v_name TEXT := lower(btrim(OLD.name));
  v_n    INTEGER;
BEGIN
  IF coalesce(nullif(current_setting('role', TRUE), 'none'), session_user::TEXT) NOT IN ('anon', 'authenticated')
     OR (TG_OP = 'DELETE' AND current_setting('quoteflow.data_import_undo', TRUE) = OLD.organization_id::TEXT)
     OR (TG_OP = 'UPDATE' AND lower(btrim(NEW.name)) IS NOT DISTINCT FROM v_name) THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  SELECT (SELECT count(*) FROM public.quotes x WHERE x.organization_id = v_org AND lower(btrim(x.customer)) = v_name)
       + (SELECT count(*) FROM public.rfqs x WHERE x.organization_id = v_org AND lower(btrim(x.customer)) = v_name)
       + (SELECT count(*) FROM public.sales_orders x WHERE x.organization_id = v_org AND (x.customer_id = OLD.id OR lower(btrim(x.customer)) = v_name))
       + (SELECT count(*) FROM public.jobs x WHERE x.organization_id = v_org AND lower(btrim(x.customer)) = v_name)
       + (SELECT count(*) FROM public.delivery_notes x WHERE x.organization_id = v_org AND (x.customer_id = OLD.id OR lower(btrim(x.customer)) = v_name))
       + (SELECT count(*) FROM public.invoices x WHERE x.organization_id = v_org AND lower(btrim(x.customer)) = v_name)
       + (SELECT count(*) FROM public.credit_notes x WHERE x.organization_id = v_org AND lower(btrim(x.customer)) = v_name)
    INTO v_n;
  IF v_n > 0 THEN
    RAISE EXCEPTION '% is on % (quotes, RFQs, orders, jobs, delivery notes, invoices or credit notes) and can''t be %: those records keep its name.',
      btrim(OLD.name), v_n || CASE WHEN v_n = 1 THEN ' document' ELSE ' documents' END, CASE WHEN TG_OP = 'DELETE' THEN 'deleted' ELSE 'renamed' END
      USING ERRCODE = '22023', HINT = 'customer_in_use';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END
$function$;
DROP FUNCTION IF EXISTS public.join_duplicate_customer(UUID, UUID, TEXT);
COMMIT;
