-- p203 (proposed release 203): unlink an inbox e-mail from the quote or purchase order it was linked to by mistake (e-mail links, 125).
-- PROPOSAL ONLY: not applied anywhere hosted. Rehearsal record: supabase/proposals/p203_unlink_inbound_email.rehearsal.md. Rollback:
-- supabase/proposals/p203_unlink_inbound_email.rollback.sql. Needs 125 (link_inbound_email and its columns).
--
-- WHY: browser roles can't write inbound_emails, link_inbound_email can only put one link in place of another, and p186's
--   unlink_inbound_email_record removes only p186's own links. While a wrong e-mail is linked, its quote counts as replied to.
-- WHAT IT ADDS: public.unlink_inbound_email(p_email, p_kind, p_target). Admin or office, second step first, support refused, the record's
--   section not hidden, own company. It removes the link only if it is still the one the person saw (p_kind, p_target); otherwise it changes
--   nothing and says changed = false. An e-mail with suggestions goes back to 'suggested', any other to no link. Audited as UNLINK_INBOUND_EMAIL.
-- MUST NOT CHANGE: the quote or order (its status, value, lines and customer PO number stay), the e-mail's RFQ and invoice links, filed
--   documents, files copied to the quote, p186's links. No table, column, policy or stored row is changed by applying this. No e-mail is sent.
-- The app shows no Unlink button until the function exists. Safe to run twice; one transaction; checks itself at the end.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $needs$
BEGIN
  IF to_regclass('public.inbound_emails') IS NULL OR to_regprocedure('public.link_inbound_email(uuid,text,uuid,text,text)') IS NULL
     OR (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'inbound_emails'
           AND column_name IN ('linked_quote_id', 'linked_purchase_order_id', 'link_status', 'linked_po_number', 'link_suggestions')) <> 5
     OR to_regprocedure('public.assert_privileged_aal()') IS NULL OR to_regprocedure('public._session_membership()') IS NULL
     OR to_regprocedure('public.section_allowed(text)') IS NULL OR to_regprocedure('security_audit.log_named_event(uuid,text,text,text,jsonb)') IS NULL THEN
    RAISE EXCEPTION 'p203 needs 125 applied first; nothing was changed';
  END IF;
END
$needs$;

CREATE OR REPLACE FUNCTION public.unlink_inbound_email(p_email UUID, p_kind TEXT, p_target UUID)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org    UUID := public.current_user_organization_id();
  v_mail   public.inbound_emails%ROWTYPE;
  v_ref    TEXT;
  v_status TEXT;
BEGIN
  -- Who may. The app asks whether this function exists by calling it with NULLs: it must be refused below, before anything is read or changed.
  PERFORM public.assert_privileged_aal();
  IF v_org IS NULL OR auth.uid() IS NULL OR NOT public.has_org_role(ARRAY['admin', 'office']) THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  IF coalesce((SELECT s.is_support FROM public._session_membership() s LIMIT 1), TRUE) THEN
    RAISE EXCEPTION 'Support access can''t unlink e-mails.' USING ERRCODE = '42501', HINT = 'support_refused';
  END IF;
  IF p_email IS NULL OR p_target IS NULL OR p_kind IS NULL OR p_kind NOT IN ('quote', 'purchase_order') THEN
    RAISE EXCEPTION 'Invalid e-mail link' USING ERRCODE = '22023';
  END IF;
  IF NOT public.section_allowed(CASE p_kind WHEN 'quote' THEN 'quotes' ELSE 'purchase-orders' END) THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_mail FROM public.inbound_emails e WHERE e.id = p_email AND e.organization_id = v_org FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'E-mail not found' USING ERRCODE = 'P0002';
  END IF;
  IF (CASE p_kind WHEN 'quote' THEN v_mail.linked_quote_id ELSE v_mail.linked_purchase_order_id END) IS DISTINCT FROM p_target THEN
    RETURN jsonb_build_object('email', p_email, 'changed', FALSE, 'link_status', v_mail.link_status);
  END IF;
  IF p_kind = 'quote' THEN
    SELECT q.quote_ref INTO v_ref FROM public.quotes q WHERE q.id = p_target AND q.organization_id = v_org;
  ELSE
    SELECT coalesce(o.po_ref, o.po_number) INTO v_ref FROM public.purchase_orders o WHERE o.id = p_target AND o.organization_id = v_org;
  END IF;

  v_status := CASE WHEN jsonb_array_length(v_mail.link_suggestions) > 0 THEN 'suggested' END;
  UPDATE public.inbound_emails SET linked_quote_id = NULL, linked_purchase_order_id = NULL, linked_po_number = NULL, link_status = v_status WHERE id = p_email;
  PERFORM security_audit.log_named_event(v_org, 'UNLINK_INBOUND_EMAIL', 'inbound_emails', p_email::TEXT, jsonb_build_object(
    'kind', p_kind, 'target_id', p_target, 'target_ref', v_ref, 'previous_link_status', v_mail.link_status, 'previous_po_number', v_mail.linked_po_number));
  RETURN jsonb_build_object('email', p_email, 'changed', TRUE, 'link_status', v_status);
END
$$;
REVOKE ALL ON FUNCTION public.unlink_inbound_email(UUID, TEXT, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.unlink_inbound_email(UUID, TEXT, UUID) TO authenticated;

DO $check$
BEGIN
  IF NOT (SELECT p.prosecdef FROM pg_proc p WHERE p.oid = 'public.unlink_inbound_email(uuid,text,uuid)'::regprocedure)
     OR has_function_privilege('anon', 'public.unlink_inbound_email(uuid,text,uuid)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.unlink_inbound_email(uuid,text,uuid)', 'EXECUTE')
     OR has_table_privilege('authenticated', 'public.inbound_emails', 'UPDATE') THEN
    RAISE EXCEPTION 'p203 self-check: wrong rights; nothing was applied';
  END IF;
END
$check$;

COMMIT;
