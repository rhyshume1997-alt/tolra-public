-- p202 (proposed release 202): join two saved customer records that have the same name (module 5, Customers). PROPOSAL ONLY: not applied
-- anywhere hosted. Rehearsal record: supabase/proposals/p202_join_duplicate_customer.rehearsal.md. Rollback: p202_join_duplicate_customer.rollback.sql.
--
-- WHY: with two records of one name, statements, chasing, quote follow-up, sending and a delivery note made from a job all refuse (they need
--   exactly one), and customers_in_use_guard refuses to rename or delete either one once the name is on a document. Nobody can clear it.
-- WHAT IT ADDS:
--   1. customers_in_use_guard: one more way past it, for the one row the join is renaming, while the join is renaming it
--      (quoteflow.customer_join = that row's id, set by the function below around its one UPDATE and cleared after: the same pattern as the
--      quoteflow.data_import_undo the guard already has). Every rename or delete by hand is refused exactly as before.
--   2. public.join_duplicate_customer(p_keep, p_duplicate, p_reason): admin only, second step first, support refused, section not hidden, own
--      company, a reason. In one transaction: moves the duplicate's sales orders, unsent delivery notes, matched inbox e-mails, customer
--      e-mail links (p186), complaints (p198) and markup (p176, only when the kept record has none) to the kept record; carries its chasing
--      pause over; renames it "<name> (joined)"; fills the kept record's blank details; archives it; writes JOIN_CUSTOMERS to the audit log.
--      The duplicate's e-mail address always comes off it (and is kept in the audit entry, email_cleared): the inbox (p184) matches a sender to
--      any one record with the address, archived or not, and would make the next RFQ out to "<name> (joined)". When the kept record has no
--      address it takes this one. When it has a different one, an e-mail from the old address matches no customer until a person says who it is
--      (the dialog says so): the kept record holds one address, and it is never changed here.
--      Refuses, changing nothing: names that differ, an archived keeper, a duplicate on a delivery note already sent (that note is frozen) or
--      used by the customer portal. p176, p186 and p198 may not be applied: each table is looked for first.
-- MUST NOT CHANGE: the name, customer or figures on any quote, job, invoice, credit note or sent delivery note; import_source_rows (it may keep
--   pointing at the archived record). No table, column, policy or stored row is changed by applying this file. No e-mail is ever sent.
-- The app shows no join button until the function exists. Safe to run twice; one transaction; checks itself at the end.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- ---- 0. Needs what it uses, and the guard exactly as it is today (compared without white space, so Windows line ends don't matter) ----
DO $needs$
DECLARE v_guard TEXT;
BEGIN
  IF to_regclass('public.customers') IS NULL OR to_regclass('public.record_archive_state') IS NULL OR to_regclass('public.chase_pauses') IS NULL
     OR to_regprocedure('public.set_archive_state(text,uuid,text)') IS NULL OR to_regprocedure('public.assert_privileged_aal()') IS NULL
     OR to_regprocedure('public._session_membership()') IS NULL OR to_regprocedure('public.section_allowed(text)') IS NULL
     OR to_regprocedure('public.customers_in_use_guard()') IS NULL
     OR to_regprocedure('security_audit.log_named_event(uuid,text,text,text,jsonb)') IS NULL
     OR (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'customers' AND column_name IN ('mobile', 'traceable_default')) <> 2 THEN
    RAISE EXCEPTION 'p202 needs 033/035/036, 073, 082, 100 and 138 applied first; nothing was changed';
  END IF;
  SELECT md5(regexp_replace(p.prosrc, '\s', '', 'g')) INTO v_guard FROM pg_proc p WHERE p.oid = 'public.customers_in_use_guard()'::regprocedure;
  IF v_guard NOT IN ('f0eacba59c9e666f82083ff030cc966c', '0fbdd7881d71abb141a05575b174ed80') THEN
    RAISE EXCEPTION 'p202: customers_in_use_guard is not the body this file was written for; compare it first; nothing was changed';
  END IF;
END
$needs$;

-- ---- 1. The guard, with one line added (customer_join) --------------------------------------------------------------------------------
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
     OR (TG_OP = 'UPDATE' AND current_setting('quoteflow.customer_join', TRUE) = OLD.id::TEXT)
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

-- ---- 2. The join ------------------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.join_duplicate_customer(p_keep UUID, p_duplicate UUID, p_reason TEXT)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, security_audit
AS $$
DECLARE
  v_org        UUID := public.current_user_organization_id();
  v_reason     TEXT := btrim(coalesce(p_reason, ''));
  v_keep       public.customers%ROWTYPE;
  v_dup        public.customers%ROWTYPE;
  v_keep_pause public.chase_pauses%ROWTYPE;
  v_dup_pause  public.chase_pauses%ROWTYPE;
  v_portal     BOOLEAN := FALSE;
  v_found      BOOLEAN;
  v_name       TEXT;
  v_cleared    TEXT; -- the duplicate's e-mail address, taken off it whatever the kept record has
  v_n          INTEGER := 1;
  v_orders     INTEGER;
  v_notes      INTEGER;
  v_emails     INTEGER := 0;
  v_complaints INTEGER := 0;
BEGIN
  -- Who may. The app asks whether this function exists by calling it with NULLs: it must be refused below, before anything is read or changed.
  PERFORM public.assert_privileged_aal();
  IF v_org IS NULL OR auth.uid() IS NULL OR NOT public.has_org_role(ARRAY['admin']) OR NOT public.section_allowed('customers') THEN
    RAISE EXCEPTION 'Only an admin can join two customer records.' USING ERRCODE = '42501';
  END IF;
  IF coalesce((SELECT s.is_support FROM public._session_membership() s LIMIT 1), TRUE) THEN
    RAISE EXCEPTION 'Support access can''t join customer records.' USING ERRCODE = '42501', HINT = 'support_refused';
  END IF;
  IF p_keep IS NULL OR p_duplicate IS NULL OR p_keep = p_duplicate THEN
    RAISE EXCEPTION 'Choose two different customer records.' USING ERRCODE = '22023';
  END IF;
  IF char_length(v_reason) NOT BETWEEN 3 AND 300 THEN
    RAISE EXCEPTION 'Say why these are the same customer (3 to 300 characters).' USING ERRCODE = '22023';
  END IF;

  PERFORM 1 FROM public.customers c WHERE c.id IN (p_keep, p_duplicate) AND c.organization_id = v_org ORDER BY c.id FOR UPDATE;
  SELECT * INTO v_keep FROM public.customers c WHERE c.id = p_keep AND c.organization_id = v_org;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'That customer couldn''t be found.' USING ERRCODE = 'P0002';
  END IF;
  SELECT * INTO v_dup FROM public.customers c WHERE c.id = p_duplicate AND c.organization_id = v_org;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'That customer couldn''t be found.' USING ERRCODE = 'P0002';
  END IF;

  -- What can't be joined.
  IF lower(btrim(v_keep.name)) IS DISTINCT FROM lower(btrim(v_dup.name)) THEN
    RAISE EXCEPTION 'Only two records with the same name can be joined.' USING ERRCODE = '22023', HINT = 'join_names_differ';
  END IF;
  IF EXISTS (SELECT 1 FROM public.record_archive_state a WHERE a.record_table = 'customers' AND a.record_id = p_keep AND a.state = 'archived') THEN
    RAISE EXCEPTION 'The record you are keeping is archived. Unarchive it first.' USING ERRCODE = '22023', HINT = 'join_keep_archived';
  END IF;
  -- A note that has gone out is frozen (delivery_notes_link_guard): it must keep the record it names.
  IF EXISTS (SELECT 1 FROM public.delivery_notes d WHERE d.organization_id = v_org AND d.customer_id = p_duplicate AND d.status IN ('despatched', 'delivered', 'signed')) THEN
    IF EXISTS (SELECT 1 FROM public.delivery_notes d WHERE d.organization_id = v_org AND d.customer_id = p_keep AND d.status IN ('despatched', 'delivered', 'signed')) THEN
      RAISE EXCEPTION 'Both records are on delivery notes already sent, so they can''t be joined.' USING ERRCODE = '22023', HINT = 'join_sent_notes';
    END IF;
    RAISE EXCEPTION 'The other record is on delivery notes already sent, which can''t be changed. Keep that record instead.' USING ERRCODE = '22023', HINT = 'join_sent_notes';
  END IF;
  -- Used by the customer portal: a live contact, or a document link a person checked (an unchecked backfilled link does nothing).
  IF to_regclass('public.customer_portal_contacts') IS NOT NULL THEN
    EXECUTE 'SELECT EXISTS (SELECT 1 FROM public.customer_portal_contacts p WHERE p.customer_id = $1 AND p.revoked_at IS NULL)' INTO v_portal USING p_duplicate;
  END IF;
  IF NOT v_portal AND to_regclass('public.document_customer_links') IS NOT NULL THEN
    EXECUTE 'SELECT EXISTS (SELECT 1 FROM public.document_customer_links l WHERE l.customer_id = $1 AND l.unlinked_at IS NULL AND l.verified_at IS NOT NULL)' INTO v_portal USING p_duplicate;
  END IF;
  IF v_portal THEN
    RAISE EXCEPTION 'The other record is used by the customer portal. Keep that record instead.' USING ERRCODE = '22023', HINT = 'join_portal';
  END IF;

  -- What points at the duplicate now points at the kept record.
  UPDATE public.sales_orders SET customer_id = p_keep WHERE organization_id = v_org AND customer_id = p_duplicate;
  GET DIAGNOSTICS v_orders = ROW_COUNT;
  UPDATE public.delivery_notes SET customer_id = p_keep WHERE organization_id = v_org AND customer_id = p_duplicate;
  GET DIAGNOSTICS v_notes = ROW_COUNT;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'inbound_emails' AND column_name = 'matched_customer_id') THEN
    EXECUTE 'UPDATE public.inbound_emails SET matched_customer_id = $1 WHERE organization_id = $2 AND matched_customer_id = $3' USING p_keep, v_org, p_duplicate;
    GET DIAGNOSTICS v_emails = ROW_COUNT;
  END IF;
  IF to_regclass('public.inbound_email_record_links') IS NOT NULL THEN
    -- An e-mail linked to both keeps one link: the one a person made, if either was.
    EXECUTE 'DELETE FROM public.inbound_email_record_links k USING public.inbound_email_record_links d
             WHERE k.organization_id = $2 AND k.record_type = ''customer'' AND k.record_id = $1 AND k.link_status = ''suggested''
               AND d.organization_id = $2 AND d.record_type = ''customer'' AND d.record_id = $3 AND d.link_status = ''manual'' AND d.inbound_email_id = k.inbound_email_id' USING p_keep, v_org, p_duplicate;
    EXECUTE 'UPDATE public.inbound_email_record_links d SET record_id = $1 WHERE d.organization_id = $2 AND d.record_type = ''customer'' AND d.record_id = $3
               AND NOT EXISTS (SELECT 1 FROM public.inbound_email_record_links k WHERE k.inbound_email_id = d.inbound_email_id AND k.record_type = ''customer'' AND k.record_id = $1)' USING p_keep, v_org, p_duplicate;
    EXECUTE 'DELETE FROM public.inbound_email_record_links WHERE organization_id = $1 AND record_type = ''customer'' AND record_id = $2' USING v_org, p_duplicate;
  END IF;
  IF to_regclass('public.complaints') IS NOT NULL THEN
    EXECUTE 'UPDATE public.complaints SET customer_id = $1 WHERE organization_id = $2 AND customer_id = $3' USING p_keep, v_org, p_duplicate;
    GET DIAGNOSTICS v_complaints = ROW_COUNT;
  END IF;
  -- p176's markup is private to one person: moved without being read out, reported or logged here.
  IF to_regclass('public.customer_markup_rates') IS NOT NULL THEN
    EXECUTE 'UPDATE public.customer_markup_rates SET customer_id = $1 WHERE organization_id = $2 AND customer_id = $3
               AND NOT EXISTS (SELECT 1 FROM public.customer_markup_rates k WHERE k.customer_id = $1)' USING p_keep, v_org, p_duplicate;
  END IF;

  -- A chasing pause carries over (or a paused customer would be chased again). It is made new: a pause can't change its customer.
  SELECT * INTO v_dup_pause FROM public.chase_pauses p WHERE p.customer_id = p_duplicate;
  v_found := FOUND;
  IF v_found THEN
    SELECT * INTO v_keep_pause FROM public.chase_pauses p WHERE p.customer_id = p_keep;
    IF NOT FOUND THEN
      INSERT INTO public.chase_pauses (organization_id, customer_id, reason, paused_until) VALUES (v_org, p_keep, v_dup_pause.reason, v_dup_pause.paused_until);
    ELSIF v_keep_pause.paused_until IS NOT NULL AND (v_dup_pause.paused_until IS NULL OR v_dup_pause.paused_until > v_keep_pause.paused_until) THEN
      UPDATE public.chase_pauses SET reason = v_dup_pause.reason, paused_until = v_dup_pause.paused_until WHERE id = v_keep_pause.id;
    END IF;
    DELETE FROM public.chase_pauses WHERE id = v_dup_pause.id;
  END IF;

  -- The duplicate gets a name of its own, past the in-use guard for this one row and this one statement.
  v_name := btrim(v_dup.name) || ' (joined)';
  WHILE EXISTS (SELECT 1 FROM public.customers c WHERE c.organization_id = v_org AND lower(btrim(c.name)) = lower(v_name)) LOOP
    v_n := v_n + 1;
    v_name := btrim(v_dup.name) || ' (joined ' || v_n || ')';
  END LOOP;
  -- Its e-mail address always comes off, as it was typed: no e-mail may ever be matched to the retired record.
  IF btrim(v_dup.email) <> '' THEN
    v_cleared := v_dup.email;
  END IF;
  PERFORM set_config('quoteflow.customer_join', p_duplicate::TEXT, TRUE);
  UPDATE public.customers SET name = v_name, email = NULL WHERE id = p_duplicate AND organization_id = v_org;
  PERFORM set_config('quoteflow.customer_join', '', TRUE);

  -- Blanks only. Traceable material stays on if either record had it (jobs_traceability applies it when any record of the name has it).
  UPDATE public.customers SET
    contact_name = coalesce(nullif(btrim(contact_name), ''), v_dup.contact_name),
    email = coalesce(nullif(btrim(email), ''), v_dup.email),
    phone = coalesce(nullif(btrim(phone), ''), v_dup.phone),
    mobile = coalesce(nullif(btrim(mobile), ''), v_dup.mobile),
    address = coalesce(nullif(btrim(address), ''), v_dup.address),
    notes = coalesce(nullif(btrim(notes), ''), v_dup.notes),
    traceable_default = traceable_default OR v_dup.traceable_default
  WHERE id = p_keep AND organization_id = v_org;
  PERFORM public.set_archive_state('customers', p_duplicate, 'archived');

  PERFORM security_audit.log_named_event(v_org, 'JOIN_CUSTOMERS', 'customers', p_keep::TEXT, jsonb_build_object(
    'duplicate_id', p_duplicate, 'name', btrim(v_keep.name), 'renamed_to', v_name, 'reason', v_reason,
    'sales_orders', v_orders, 'delivery_notes', v_notes, 'emails', v_emails, 'complaints', v_complaints, 'pause_carried', v_found, 'email_cleared', v_cleared));
  RETURN jsonb_build_object('kept', p_keep, 'renamed_to', v_name, 'sales_orders', v_orders, 'delivery_notes', v_notes, 'emails', v_emails, 'complaints', v_complaints);
END
$$;
REVOKE ALL ON FUNCTION public.join_duplicate_customer(UUID, UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.join_duplicate_customer(UUID, UUID, TEXT) TO authenticated;

-- ---- 3. Self-check ---------------------------------------------------------------------------------------------------------------------
DO $check$
BEGIN
  IF (SELECT md5(regexp_replace(p.prosrc, '\s', '', 'g')) FROM pg_proc p WHERE p.oid = 'public.customers_in_use_guard()'::regprocedure) <> '0fbdd7881d71abb141a05575b174ed80'
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.customers'::regclass AND tgname = 'customers_in_use_guard' AND tgenabled = 'O') THEN
    RAISE EXCEPTION 'p202 self-check: the in-use guard is not the expected one; nothing was applied';
  END IF;
  IF NOT (SELECT p.prosecdef FROM pg_proc p WHERE p.oid = 'public.join_duplicate_customer(uuid,uuid,text)'::regprocedure)
     OR has_function_privilege('anon', 'public.join_duplicate_customer(uuid,uuid,text)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.join_duplicate_customer(uuid,uuid,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'p202 self-check: the join has the wrong rights; nothing was applied';
  END IF;
END
$check$;

COMMIT;
