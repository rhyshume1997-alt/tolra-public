-- p188 (proposed release 188): office may Reply and Forward an RFQ e-mail from Tolra (Integrations, module 6; plan "email to invoice,
-- never leave the app", PR 5, Rhys's answer G, 7 Dec 2026). Owner: Rhys Hume. PROPOSAL ONLY. Not applied to production or anywhere hosted.
-- Rehearsal record: supabase/proposals/p188_office_mail_reply.rehearsal.md. Rollback: supabase/proposals/p188_office_mail_reply.rollback.sql.
-- Needs 031 (the mail send ledger), 033 (the second-step check in both functions) and p184 (public.inbox_flow_on(uuid), the company
-- switch inbox-flow:on read in SQL; apply p183 and p184 first) applied; refuses, changing nothing, otherwise.
--
-- WHY: Reply, Forward and the RFQ's Clarify e-mail go through /api/mail/reply and /api/mail/forward, which reserve every send in the
--   database first (031 reserve_mail_send) and record the outcome after (031 complete_mail_send). Both functions allow an admin only, so
--   office people, who run the RFQ desk, could not answer a customer from Tolra.
-- WHAT IT CHANGES: those two functions only (CREATE OR REPLACE, same signatures, owner, SECURITY DEFINER, search_path and grants).
--   a. reserve_mail_send: an admin, as before; OR an office person of the company, for p_kind 'reply' or 'forward' only, never in a
--      support session, and only while the company's switch inbox-flow:on is on (p184's inbox_flow_on; hard rule 4: new features sit
--      behind a switch). A new e-mail (p_kind 'send') stays admin only. An admin is unaffected by the switch.
--   b. complete_mail_send: the same, read from the reserved row's kind (still only the person who reserved it, still only while 'sending'),
--      but WITHOUT the switch: whoever reserved a row may always record its outcome, so turning the switch off between reserve and
--      complete cannot leave a sent e-mail 'sending' (and then 'unknown'). The switch only decides who may start a send.
--   Everything else is 031's text exactly, with 033's `PERFORM public.assert_privileged_aal();` first (kept: an admin of a company that
--   requires the second step still needs it). The hourly limit (20 per person), the idempotency key and the per-company lock apply to
--   office as to admins.
-- NOT CHANGED: resolve_mail_send (settling an 'unknown' send stays admin only), the ledger table and its rules, email_history and its
--   rules (an office person could already read and draft e-mail history), the send route (new e-mail) and every other function, policy,
--   grant or row. No e-mail is sent by this file. Until it is applied the app keeps Reply/Forward/Send-from-Clarify for admins (the server
--   refuses office with "Only an admin can send from Tolra until the database update is applied").
-- Idempotent (apply twice = same result), one transaction, self-checked at the end. INPUTS: the database. OUTPUTS: two function bodies.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- ---- 0. Needs 031 and 033 (refuses, changing nothing, otherwise) ---------------------------------------------------------------------
DO $needs$
BEGIN
  IF to_regprocedure('public.reserve_mail_send(text,text,text[],text,text,uuid)') IS NULL
     OR to_regprocedure('public.complete_mail_send(uuid,text)') IS NULL
     OR to_regprocedure('public.assert_privileged_aal()') IS NULL OR to_regprocedure('public.my_session()') IS NULL
     OR to_regclass('security_audit.mail_send_ledger') IS NULL THEN
    RAISE EXCEPTION 'p188 needs 031 and 033 applied first; nothing was changed';
  END IF;
  IF position('assert_privileged_aal' IN pg_get_functiondef('public.reserve_mail_send(text,text,text[],text,text,uuid)'::regprocedure)) = 0
     OR position('assert_privileged_aal' IN pg_get_functiondef('public.complete_mail_send(uuid,text)'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'p188: the mail send functions do not carry 033''s second-step check; nothing was changed';
  END IF;
  IF to_regprocedure('public.inbox_flow_on(uuid)') IS NULL THEN
    RAISE EXCEPTION 'p188 needs p184 (public.inbox_flow_on) applied first; nothing was changed';
  END IF;
END
$needs$;

-- ---- 1. The two functions (031's text, 033's check, p188's office condition) ----------------------------------------------------------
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
  -- p188: an admin, as before; or office for a reply or forward of a stored e-mail (never a new e-mail, never in a support session).
  IF v_org IS NULL OR v_user IS NULL OR NOT (
       public.has_org_role(ARRAY['admin'])
       OR (p_kind IN ('reply', 'forward') AND public.has_org_role(ARRAY['office'])
           AND NOT coalesce((public.my_session() ->> 'support')::BOOLEAN, FALSE)
           AND public.inbox_flow_on(v_org))) THEN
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
  -- p188: office records the outcome of its own reply or forward (the row is theirs: user_id = auth.uid() above), whatever the company
  -- switch says now: the switch is checked when the send is reserved, never when an already reserved send is settled.
  IF NOT FOUND OR NOT (
       public.has_org_role(ARRAY['admin'])
       OR (v_row.kind IN ('reply', 'forward') AND public.has_org_role(ARRAY['office'])
           AND NOT coalesce((public.my_session() ->> 'support')::BOOLEAN, FALSE))) THEN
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

-- ---- 2. Self-check -------------------------------------------------------------------------------------------------------------------
DO $check$
DECLARE
  f TEXT;
  d TEXT;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.reserve_mail_send(text,text,text[],text,text,uuid)', 'public.complete_mail_send(uuid,text)'] LOOP
    d := pg_get_functiondef(f::regprocedure);
    IF position('PERFORM public.assert_privileged_aal()' IN d) = 0 OR position('SECURITY DEFINER' IN d) = 0
       OR position('''office''' IN d) = 0 OR position('''support''' IN d) = 0 THEN
      RAISE EXCEPTION 'p188 self-check: % is not as expected', f;
    END IF;
    -- The switch gates reserving a send, never settling one already reserved.
    IF (position('public.inbox_flow_on(' IN d) > 0) IS DISTINCT FROM (f LIKE 'public.reserve_mail_send%') THEN
      RAISE EXCEPTION 'p188 self-check: % has the switch in the wrong place', f;
    END IF;
    IF has_function_privilege('anon', f, 'EXECUTE') OR NOT has_function_privilege('authenticated', f, 'EXECUTE') THEN
      RAISE EXCEPTION 'p188 self-check: % grants changed', f;
    END IF;
  END LOOP;
  IF position('''office''' IN pg_get_functiondef('public.resolve_mail_send(uuid,text)'::regprocedure)) > 0 THEN
    RAISE EXCEPTION 'p188 self-check: resolve_mail_send must stay admin only';
  END IF;
END
$check$;

COMMIT;
