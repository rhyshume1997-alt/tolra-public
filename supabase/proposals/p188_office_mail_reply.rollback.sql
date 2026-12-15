-- Rollback of p188 (supabase/proposals/p188_office_mail_reply.sql): reserve_mail_send and complete_mail_send back to admin only, exactly
-- 031's text with 033's second-step check first (what they were before p188). Same signatures, grants and settings. Changes no row: a
-- reply or forward an office person already reserved keeps its ledger row and e-mail history; once this has run, office can't record
-- the outcome of one still 'sending', which then becomes 'unknown' when stale (031) for an admin to settle. Idempotent; one transaction.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $needs$
BEGIN
  IF to_regprocedure('public.reserve_mail_send(text,text,text[],text,text,uuid)') IS NULL OR to_regprocedure('public.assert_privileged_aal()') IS NULL THEN
    RAISE EXCEPTION 'p188 rollback: 031 or 033 is missing; nothing was changed';
  END IF;
END
$needs$;

CREATE OR REPLACE FUNCTION public.reserve_mail_send(p_kind TEXT, p_key TEXT, p_recipients TEXT[], p_subject TEXT,
                                                    p_body TEXT, p_rfq UUID)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org     UUID := public.current_user_organization_id();
  v_user    UUID := auth.uid();
  v_prior   security_audit.mail_send_ledger;
  v_history UUID;
  v_rfq     UUID;
  v_to      TEXT := array_to_string(p_recipients, ', ');
BEGIN
  PERFORM public.assert_privileged_aal();
  IF v_org IS NULL OR v_user IS NULL OR NOT public.has_org_role(ARRAY['admin']) THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  IF p_kind NOT IN ('send', 'reply', 'forward') OR coalesce(array_length(p_recipients, 1), 0) = 0 OR length(p_key) <> 64 THEN
    RAISE EXCEPTION 'Invalid mail send' USING ERRCODE = '22023';
  END IF;
  SELECT id INTO v_rfq FROM public.rfqs WHERE id = p_rfq AND organization_id = v_org;

  -- One reservation at a time per company, so two requests can't both take the last place.
  PERFORM pg_advisory_xact_lock(hashtextextended('mail-send:' || v_org::TEXT, 0));
  PERFORM public.expire_stale_mail_sends();

  SELECT * INTO v_prior FROM security_audit.mail_send_ledger WHERE organization_id = v_org AND idempotency_key = p_key;
  IF FOUND AND v_prior.status <> 'failed' THEN
    RAISE EXCEPTION 'Already sent or outcome unknown - check Sent Items before retrying' USING ERRCODE = 'PT409';
  END IF;

  -- The limit for this person and hour (a retried row is not counted twice: it is excluded here and counts again once
  -- it is dated now).
  IF (SELECT count(*) FROM security_audit.mail_send_ledger
      WHERE user_id = v_user AND created_at > now() - INTERVAL '1 hour' AND id IS DISTINCT FROM v_prior.id) >= 20 THEN
    RAISE EXCEPTION 'Rate limit exceeded. Max 20 emails per hour.' USING ERRCODE = 'PT429', HINT = 'user';
  END IF;

  IF v_prior.id IS NOT NULL THEN
    UPDATE public.email_history SET status = 'sending', to_email = v_to, drafted_by = v_user WHERE id = v_prior.history_id RETURNING id INTO v_history;
    IF v_history IS NULL THEN
      INSERT INTO public.email_history (organization_id, to_email, subject, body, related_to_type, related_to_id, drafted_by, status)
      VALUES (v_org, v_to, p_subject, p_body, CASE WHEN v_rfq IS NULL THEN 'general' ELSE 'rfq' END, v_rfq::TEXT, v_user, 'sending')
      RETURNING id INTO v_history;
    END IF;
    UPDATE security_audit.mail_send_ledger
    SET status = 'sending', user_id = v_user, history_id = v_history, recipients = p_recipients, created_at = now(), updated_at = now()
    WHERE id = v_prior.id;
    RETURN jsonb_build_object('send_id', v_prior.id, 'history_id', v_history);
  END IF;

  INSERT INTO public.email_history (organization_id, to_email, subject, body, related_to_type, related_to_id, drafted_by, status)
  VALUES (v_org, v_to, p_subject, p_body, CASE WHEN v_rfq IS NULL THEN 'general' ELSE 'rfq' END, v_rfq::TEXT, v_user, 'sending')
  RETURNING id INTO v_history;
  INSERT INTO security_audit.mail_send_ledger (organization_id, user_id, kind, idempotency_key, recipients, history_id, status)
  VALUES (v_org, v_user, p_kind, p_key, p_recipients, v_history, 'sending')
  RETURNING * INTO v_prior;
  RETURN jsonb_build_object('send_id', v_prior.id, 'history_id', v_history);
END
$$;
REVOKE ALL ON FUNCTION public.reserve_mail_send(TEXT, TEXT, TEXT[], TEXT, TEXT, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reserve_mail_send(TEXT, TEXT, TEXT[], TEXT, TEXT, UUID) TO authenticated;

-- Records the outcome of a reserved send: accepted (also sets the history to sent_via_system), failed, or unknown
-- (the history stays 'sending'). Only the person who reserved it, while it is still 'sending'.
CREATE OR REPLACE FUNCTION public.complete_mail_send(p_id UUID, p_outcome TEXT)
RETURNS VOID
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_row security_audit.mail_send_ledger;
BEGIN
  PERFORM public.assert_privileged_aal();
  IF p_outcome NOT IN ('accepted', 'failed', 'unknown') THEN
    RAISE EXCEPTION 'Unknown outcome' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_row FROM security_audit.mail_send_ledger
  WHERE id = p_id AND organization_id = public.current_user_organization_id() AND user_id = auth.uid() AND status = 'sending'
  FOR UPDATE;
  IF NOT FOUND OR NOT public.has_org_role(ARRAY['admin']) THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  UPDATE security_audit.mail_send_ledger SET status = p_outcome, updated_at = now() WHERE id = p_id;
  IF p_outcome = 'accepted' THEN
    UPDATE public.email_history SET status = 'sent_via_system', sent_at = now() WHERE id = v_row.history_id;
  ELSIF p_outcome = 'failed' THEN
    UPDATE public.email_history SET status = 'failed' WHERE id = v_row.history_id;
  END IF;
END
$$;
REVOKE ALL ON FUNCTION public.complete_mail_send(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.complete_mail_send(UUID, TEXT) TO authenticated;

DO $check$
BEGIN
  IF position('''office''' IN pg_get_functiondef('public.reserve_mail_send(text,text,text[],text,text,uuid)'::regprocedure)) > 0
     OR position('''office''' IN pg_get_functiondef('public.complete_mail_send(uuid,text)'::regprocedure)) > 0
     OR position('assert_privileged_aal' IN pg_get_functiondef('public.reserve_mail_send(text,text,text[],text,text,uuid)'::regprocedure)) = 0
     OR position('assert_privileged_aal' IN pg_get_functiondef('public.complete_mail_send(uuid,text)'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'p188 rollback self-check failed';
  END IF;
END
$check$;

COMMIT;
