-- p200 (proposed release 200): Business Inbox (Integrations, module 6; request by Rhys, 8 Dec 2026). PROPOSAL ONLY. Not applied to production or
-- anywhere hosted. Rehearsal record: supabase/proposals/p200_business_inbox.rehearsal.md. Rollback: supabase/proposals/p200_business_inbox.rollback.sql.
-- Needs p184 (inbound_emails.kind / sort_status / matched_customer_id / answers_history_id, inbox_flow_on, sort_inbound_email) already applied;
-- refuses, changing nothing, if it is missing. Changes no existing function (mailbox_record_inbound_v2 is NOT touched).
--
-- WHY: the Inbox lists every stored e-mail. An engineering office wants a "Business inbox" (correspondence and what needs attention), with
--   machine mail out of the way but never lost: a person can hide, restore and reclassify, and company rules can hide known noise.
-- WHAT IT ADDS (nothing existing is changed or removed; every existing row keeps its values; the new columns start empty):
--   a. public.inbound_emails gains: hidden_state (NULL = no decision, 'hidden', 'shown'), hidden_reason ('manual' = a person, 'rule'), hidden_by,
--      hidden_at, hidden_rule_id (the rule that hid it; plain id, may name a deleted rule), kind_auto (the classifier's original kind, kept the
--      first time a person or rule changes kind; NULL = never changed), kind_set_by (the person; NULL for a rule), kind_set_at, kind_rule_id.
--   b. public.inbox_rules: a company's rules. match_type: sender (exact address), domain (the whole domain, exactly), sender_pattern (the
--      sender's local part contains the text, e.g. "noreply"), subject_contains. action: hide, or set_kind (with one of the fixed kinds).
--      RLS: select for admin and office of the company; NO write grant: writes go through the functions below only.
--   c. Person functions (SECURITY DEFINER; the guard of sort_inbound_email: second step, admin or office, not a support session, the company's
--      inbox-flow switch on, the company's own rows only, audited): hide_inbound_email, restore_inbound_email, set_inbound_email_kind,
--      add_inbox_rule, delete_inbox_rule, apply_inbox_rules(p_email DEFAULT NULL) (NULL = every stored e-mail: the person's "apply to existing").
--   d. Server function apply_inbox_rules_server(p_org, p_email DEFAULT NULL): service role only; the poll calls it after it stores a message.
--   RULE SAFETY (enforced here, whatever the app does): a rule never hides a message whose kind is unsure or NULL, a bounce, one that answers
--   one of our sent e-mails (answers_history_id), one from a known customer (matched_customer_id) or a supplier kind; never touches a message
--   a person has decided (hidden_state not NULL: Restore is sticky, a manual hide stays; kind_set_by not NULL for set_kind); a set_kind rule
--   never moves an unsure, NULL-kind, bounce or answering message to auto_reply or system (that would hide it) and never changes a bounce.
--   Deleting a rule deletes the rule only: mail it already hid or reclassified keeps that decision (the person restores or reclassifies it).
--   Reclassifying a rule-hidden message to unsure, bounce or a supplier kind makes it visible again (hidden_state back to NULL).
--   A reclassified message keeps its kind when the mailbox is checked again: v2 stores a message once (ON CONFLICT DO NOTHING) and never updates it.
-- Post-COMMIT section: 3 VALIDATE CONSTRAINT and the indexes. Recovery: re-run it. Run it in a quiet window (index builds hold a SHARE lock).
-- Idempotent (apply twice = same result), one transaction, self-checked at the end. lock_timeout 5 s.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- ---- 0. Needs p184 (refuses, changing nothing, otherwise)
DO $needs$
BEGIN
  IF to_regclass('public.inbound_emails') IS NULL OR to_regclass('public.organizations') IS NULL
     OR to_regprocedure('public.sort_inbound_email(uuid,text)') IS NULL OR to_regprocedure('public.inbox_flow_on(uuid)') IS NULL
     OR to_regprocedure('public.assert_privileged_aal()') IS NULL OR to_regprocedure('public._session_membership()') IS NULL
     OR to_regprocedure('public.section_allowed(text)') IS NULL OR to_regprocedure('public.has_org_role(text[])') IS NULL
     OR to_regprocedure('public.current_user_organization_id()') IS NULL
     OR to_regprocedure('security_audit.log_named_event(uuid,text,text,text,jsonb)') IS NULL THEN
    RAISE EXCEPTION 'p200 needs p184 applied first; nothing was changed';
  END IF;
  IF (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'inbound_emails'
        AND column_name IN ('kind', 'sort_status', 'matched_customer_id', 'answers_history_id')) <> 4 THEN
    RAISE EXCEPTION 'p200 needs p184 (inbound_emails.kind, sort_status, matched_customer_id, answers_history_id) applied first; nothing was changed';
  END IF;
END
$needs$;

-- ---- 1. Columns
ALTER TABLE public.inbound_emails ADD COLUMN IF NOT EXISTS hidden_state TEXT;
ALTER TABLE public.inbound_emails ADD COLUMN IF NOT EXISTS hidden_reason TEXT;
ALTER TABLE public.inbound_emails ADD COLUMN IF NOT EXISTS hidden_by UUID;
ALTER TABLE public.inbound_emails ADD COLUMN IF NOT EXISTS hidden_at TIMESTAMPTZ;
ALTER TABLE public.inbound_emails ADD COLUMN IF NOT EXISTS hidden_rule_id UUID;
ALTER TABLE public.inbound_emails ADD COLUMN IF NOT EXISTS kind_auto TEXT;
ALTER TABLE public.inbound_emails ADD COLUMN IF NOT EXISTS kind_set_by UUID;
ALTER TABLE public.inbound_emails ADD COLUMN IF NOT EXISTS kind_set_at TIMESTAMPTZ;
ALTER TABLE public.inbound_emails ADD COLUMN IF NOT EXISTS kind_rule_id UUID;

-- The fixed kinds, as p184's CHECK (and lib/integrations/microsoft/inbox-kinds.ts) list them.
CREATE OR REPLACE FUNCTION public.inbox_kind_valid(p_kind TEXT)
RETURNS BOOLEAN LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public
AS $$
  SELECT p_kind = ANY (ARRAY['rfq', 'reply', 'customer_po', 'acceptance', 'chaser', 'complaint', 'drawing_revision', 'remittance', 'supplier_quote',
                             'supplier_invoice', 'supplier_delivery_note', 'material_cert', 'supplier', 'bounce', 'auto_reply', 'system', 'unsure'])
$$;
REVOKE ALL ON FUNCTION public.inbox_kind_valid(TEXT) FROM PUBLIC, anon, authenticated;

-- ---- 2. The rules table
CREATE TABLE IF NOT EXISTS public.inbox_rules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  match_type TEXT NOT NULL,
  match_value TEXT NOT NULL,
  action TEXT NOT NULL,
  kind TEXT,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

DO $constraints$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.inbound_emails'::regclass AND conname = 'inbound_emails_hidden_check') THEN
    ALTER TABLE public.inbound_emails ADD CONSTRAINT inbound_emails_hidden_check CHECK (
      (hidden_state IS NULL OR hidden_state IN ('hidden', 'shown')) AND (hidden_reason IS NULL OR hidden_reason IN ('manual', 'rule'))
      AND (hidden_state IS NOT NULL OR hidden_reason IS NULL)) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.inbound_emails'::regclass AND conname = 'inbound_emails_kind_auto_check') THEN
    ALTER TABLE public.inbound_emails ADD CONSTRAINT inbound_emails_kind_auto_check CHECK (kind_auto IS NULL OR public.inbox_kind_valid(kind_auto)) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.inbox_rules'::regclass AND conname = 'inbox_rules_shape_check') THEN
    ALTER TABLE public.inbox_rules ADD CONSTRAINT inbox_rules_shape_check CHECK (
      match_type IN ('sender', 'domain', 'sender_pattern', 'subject_contains') AND char_length(match_value) BETWEEN 1 AND 200
      AND match_value = lower(btrim(match_value))
      AND ((action = 'hide' AND kind IS NULL) OR (action = 'set_kind' AND kind IS NOT NULL AND public.inbox_kind_valid(kind)))) NOT VALID;
  END IF;
END
$constraints$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_inbox_rules_same ON public.inbox_rules (organization_id, match_type, match_value, action, coalesce(kind, ''));

ALTER TABLE public.inbox_rules ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "inbox_rules rbac select" ON public.inbox_rules;
CREATE POLICY "inbox_rules rbac select" ON public.inbox_rules FOR SELECT TO authenticated
  USING (organization_id = (SELECT public.current_user_organization_id()) AND (SELECT public.has_org_role(ARRAY['admin', 'office'])));
REVOKE ALL ON public.inbox_rules FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.inbox_rules TO authenticated;

-- ---- 3. The one rule engine (no grant: only the functions below call it)
-- p_org: the company; p_email: one message, or NULL for every stored message of the company. Returns what changed.
CREATE OR REPLACE FUNCTION public.inbox_rules_engine(p_org UUID, p_email UUID)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_kind INT := 0;
  v_hide INT := 0;
BEGIN
  -- 1. set_kind rules: only a message no person has reclassified, never a bounce, and never into auto_reply / system for a message that must stay visible.
  WITH pick AS (
    SELECT DISTINCT ON (e.id) e.id, r.id AS rule_id, r.kind AS new_kind
      FROM public.inbound_emails e
      JOIN public.inbox_rules r ON r.organization_id = e.organization_id AND r.action = 'set_kind'
       AND CASE r.match_type
             WHEN 'sender' THEN lower(btrim(e.from_address)) = r.match_value
             WHEN 'domain' THEN lower(split_part(btrim(e.from_address), '@', 2)) = r.match_value
             WHEN 'sender_pattern' THEN strpos(lower(split_part(btrim(e.from_address), '@', 1)), r.match_value) > 0
             ELSE strpos(lower(coalesce(e.subject, '')), r.match_value) > 0 END
     WHERE e.organization_id = p_org AND (p_email IS NULL OR e.id = p_email)
       AND e.kind_set_by IS NULL AND e.kind_set_at IS NULL AND e.kind_rule_id IS NULL
       AND e.kind IS DISTINCT FROM 'bounce' AND e.kind IS DISTINCT FROM r.kind
       AND NOT (r.kind IN ('auto_reply', 'system') AND (e.kind IS NULL OR e.kind = 'unsure' OR e.answers_history_id IS NOT NULL
                                                      OR e.matched_customer_id IS NOT NULL OR e.kind IN ('supplier_quote', 'supplier_invoice', 'supplier_delivery_note', 'material_cert', 'supplier')))
     ORDER BY e.id, r.created_at, r.id
  ), done AS (
    UPDATE public.inbound_emails e SET kind_auto = coalesce(e.kind_auto, e.kind), kind = pick.new_kind, kind_set_at = now(), kind_rule_id = pick.rule_id
      FROM pick WHERE e.id = pick.id RETURNING e.id
  )
  SELECT count(*) INTO v_kind FROM done;

  -- 2. hide rules: never unsure / NULL kind, bounce, a message that answers our sent e-mail, a known customer's or supplier's; never a message a person decided.
  WITH pick AS (
    SELECT DISTINCT ON (e.id) e.id, r.id AS rule_id
      FROM public.inbound_emails e
      JOIN public.inbox_rules r ON r.organization_id = e.organization_id AND r.action = 'hide'
       AND CASE r.match_type
             WHEN 'sender' THEN lower(btrim(e.from_address)) = r.match_value
             WHEN 'domain' THEN lower(split_part(btrim(e.from_address), '@', 2)) = r.match_value
             WHEN 'sender_pattern' THEN strpos(lower(split_part(btrim(e.from_address), '@', 1)), r.match_value) > 0
             ELSE strpos(lower(coalesce(e.subject, '')), r.match_value) > 0 END
     WHERE e.organization_id = p_org AND (p_email IS NULL OR e.id = p_email)
       AND e.hidden_state IS NULL
       AND e.kind IS NOT NULL AND e.kind NOT IN ('unsure', 'bounce', 'supplier_quote', 'supplier_invoice', 'supplier_delivery_note', 'material_cert', 'supplier')
       AND e.answers_history_id IS NULL AND e.matched_customer_id IS NULL
     ORDER BY e.id, r.created_at, r.id
  ), done AS (
    UPDATE public.inbound_emails e SET hidden_state = 'hidden', hidden_reason = 'rule', hidden_by = NULL, hidden_at = now(), hidden_rule_id = pick.rule_id
      FROM pick WHERE e.id = pick.id RETURNING e.id
  )
  SELECT count(*) INTO v_hide FROM done;
  RETURN jsonb_build_object('kind_set', v_kind, 'hidden', v_hide);
END
$$;
REVOKE ALL ON FUNCTION public.inbox_rules_engine(UUID, UUID) FROM PUBLIC, anon, authenticated;

-- ---- 4. The person's guard, as sort_inbound_email's (returns the company)
CREATE OR REPLACE FUNCTION public.inbox_person_guard()
RETURNS UUID
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org UUID := public.current_user_organization_id();
BEGIN
  PERFORM public.assert_privileged_aal();
  IF v_org IS NULL OR auth.uid() IS NULL OR NOT public.has_org_role(ARRAY['admin', 'office']) OR NOT public.section_allowed('rfq') THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  IF coalesce((SELECT s.is_support FROM public._session_membership() s LIMIT 1), FALSE) THEN
    RAISE EXCEPTION 'Support access can''t change e-mails.' USING ERRCODE = '42501', HINT = 'support_refused';
  END IF;
  IF NOT public.inbox_flow_on(v_org) THEN
    RAISE EXCEPTION 'The inbox flow is switched off for this company' USING ERRCODE = '42501', HINT = 'switch_off';
  END IF;
  RETURN v_org;
END
$$;
REVOKE ALL ON FUNCTION public.inbox_person_guard() FROM PUBLIC, anon, authenticated;

-- ---- 5. Hide / Restore (Tolra only: nothing in the mailbox changes)
CREATE OR REPLACE FUNCTION public.hide_inbound_email(p_email UUID)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org UUID := public.inbox_person_guard();
  v_mail public.inbound_emails%ROWTYPE;
BEGIN
  IF p_email IS NULL THEN
    RAISE EXCEPTION 'An e-mail is required' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_mail FROM public.inbound_emails e WHERE e.id = p_email AND e.organization_id = v_org FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'E-mail not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_mail.hidden_state = 'hidden' AND v_mail.hidden_reason = 'manual' THEN
    RETURN jsonb_build_object('inbound_email_id', p_email, 'hidden_state', 'hidden', 'changed', FALSE);
  END IF;
  UPDATE public.inbound_emails SET hidden_state = 'hidden', hidden_reason = 'manual', hidden_by = auth.uid(), hidden_at = now(), hidden_rule_id = NULL WHERE id = p_email;
  PERFORM security_audit.log_named_event(v_org, 'HIDE_INBOUND_EMAIL', 'inbound_emails', p_email::TEXT,
                                         jsonb_build_object('previous', v_mail.hidden_state, 'previous_reason', v_mail.hidden_reason));
  RETURN jsonb_build_object('inbound_email_id', p_email, 'hidden_state', 'hidden', 'changed', TRUE);
END
$$;
REVOKE ALL ON FUNCTION public.hide_inbound_email(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hide_inbound_email(UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.restore_inbound_email(p_email UUID)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org UUID := public.inbox_person_guard();
  v_mail public.inbound_emails%ROWTYPE;
BEGIN
  IF p_email IS NULL THEN
    RAISE EXCEPTION 'An e-mail is required' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_mail FROM public.inbound_emails e WHERE e.id = p_email AND e.organization_id = v_org FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'E-mail not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_mail.hidden_state = 'shown' THEN
    RETURN jsonb_build_object('inbound_email_id', p_email, 'hidden_state', 'shown', 'changed', FALSE);
  END IF;
  -- 'shown' is sticky: no rule ever hides this message again.
  UPDATE public.inbound_emails SET hidden_state = 'shown', hidden_reason = 'manual', hidden_by = auth.uid(), hidden_at = now(), hidden_rule_id = NULL WHERE id = p_email;
  PERFORM security_audit.log_named_event(v_org, 'RESTORE_INBOUND_EMAIL', 'inbound_emails', p_email::TEXT,
                                         jsonb_build_object('previous', v_mail.hidden_state, 'previous_reason', v_mail.hidden_reason));
  RETURN jsonb_build_object('inbound_email_id', p_email, 'hidden_state', 'shown', 'changed', TRUE);
END
$$;
REVOKE ALL ON FUNCTION public.restore_inbound_email(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.restore_inbound_email(UUID) TO authenticated;

-- ---- 6. Reclassify (the classifier's kind is kept in kind_auto)
CREATE OR REPLACE FUNCTION public.set_inbound_email_kind(p_email UUID, p_kind TEXT)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org UUID := public.inbox_person_guard();
  v_mail public.inbound_emails%ROWTYPE;
  v_unhide BOOLEAN;
BEGIN
  IF p_email IS NULL OR p_kind IS NULL OR NOT public.inbox_kind_valid(p_kind) THEN
    RAISE EXCEPTION 'Invalid kind' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_mail FROM public.inbound_emails e WHERE e.id = p_email AND e.organization_id = v_org FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'E-mail not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_mail.kind IS NOT DISTINCT FROM p_kind THEN
    RETURN jsonb_build_object('inbound_email_id', p_email, 'kind', p_kind, 'kind_auto', coalesce(v_mail.kind_auto, v_mail.kind), 'changed', FALSE);
  END IF;
  -- Becoming unsure, a bounce or a supplier kind while a RULE hid it: it is visible again (a rule never hides those). A person's own hide stays.
  v_unhide := p_kind IN ('unsure', 'bounce', 'supplier_quote', 'supplier_invoice', 'supplier_delivery_note', 'material_cert', 'supplier') AND v_mail.hidden_state = 'hidden' AND v_mail.hidden_reason = 'rule';
  UPDATE public.inbound_emails SET kind_auto = coalesce(kind_auto, kind), kind = p_kind, kind_set_by = auth.uid(), kind_set_at = now(), kind_rule_id = NULL,
         hidden_state = CASE WHEN v_unhide THEN NULL ELSE hidden_state END, hidden_reason = CASE WHEN v_unhide THEN NULL ELSE hidden_reason END,
         hidden_by = CASE WHEN v_unhide THEN NULL ELSE hidden_by END, hidden_at = CASE WHEN v_unhide THEN NULL ELSE hidden_at END,
         hidden_rule_id = CASE WHEN v_unhide THEN NULL ELSE hidden_rule_id END
   WHERE id = p_email;
  PERFORM security_audit.log_named_event(v_org, 'SET_INBOUND_EMAIL_KIND', 'inbound_emails', p_email::TEXT,
                                         jsonb_build_object('previous', v_mail.kind, 'kind', p_kind, 'kind_auto', coalesce(v_mail.kind_auto, v_mail.kind)));
  RETURN jsonb_build_object('inbound_email_id', p_email, 'kind', p_kind, 'kind_auto', coalesce(v_mail.kind_auto, v_mail.kind), 'changed', TRUE);
END
$$;
REVOKE ALL ON FUNCTION public.set_inbound_email_kind(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_inbound_email_kind(UUID, TEXT) TO authenticated;

-- ---- 7. Rules: add, delete, apply
CREATE OR REPLACE FUNCTION public.add_inbox_rule(p_match_type TEXT, p_match_value TEXT, p_action TEXT, p_kind TEXT DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org UUID := public.inbox_person_guard();
  v_value TEXT := lower(btrim(coalesce(p_match_value, '')));
  v_id UUID;
BEGIN
  IF p_match_type IS NULL OR p_match_type NOT IN ('sender', 'domain', 'sender_pattern', 'subject_contains') OR p_action IS NULL OR p_action NOT IN ('hide', 'set_kind') THEN
    RAISE EXCEPTION 'Invalid rule' USING ERRCODE = '22023';
  END IF;
  IF p_match_type = 'domain' THEN v_value := regexp_replace(v_value, '^@', ''); END IF;
  IF char_length(v_value) < 1 OR char_length(v_value) > 200 OR v_value ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION 'Invalid rule' USING ERRCODE = '22023';
  END IF;
  IF (p_match_type = 'sender' AND v_value !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$') OR (p_match_type = 'domain' AND v_value !~ '^[^@\s]+\.[^@\s]+$')
     OR (p_match_type = 'sender_pattern' AND (v_value ~ '[@\s]' OR char_length(v_value) < 3)) OR (p_match_type = 'subject_contains' AND char_length(v_value) < 3) THEN
    RAISE EXCEPTION 'Invalid rule' USING ERRCODE = '22023';
  END IF;
  IF (p_action = 'hide' AND p_kind IS NOT NULL) OR (p_action = 'set_kind' AND (p_kind IS NULL OR NOT public.inbox_kind_valid(p_kind))) THEN
    RAISE EXCEPTION 'Invalid rule' USING ERRCODE = '22023';
  END IF;
  IF (SELECT count(*) FROM public.inbox_rules r WHERE r.organization_id = v_org) >= 200 THEN
    RAISE EXCEPTION 'Too many rules' USING ERRCODE = '54000';
  END IF;
  INSERT INTO public.inbox_rules (organization_id, match_type, match_value, action, kind, created_by)
  VALUES (v_org, p_match_type, v_value, p_action, p_kind, auth.uid())
  ON CONFLICT (organization_id, match_type, match_value, action, (coalesce(kind, ''))) DO NOTHING
  RETURNING id INTO v_id;
  IF v_id IS NULL THEN
    SELECT r.id INTO v_id FROM public.inbox_rules r WHERE r.organization_id = v_org AND r.match_type = p_match_type AND r.match_value = v_value
       AND r.action = p_action AND coalesce(r.kind, '') = coalesce(p_kind, '');
    RETURN jsonb_build_object('rule_id', v_id, 'created', FALSE);
  END IF;
  PERFORM security_audit.log_named_event(v_org, 'ADD_INBOX_RULE', 'inbox_rules', v_id::TEXT,
                                         jsonb_build_object('match_type', p_match_type, 'match_value', v_value, 'action', p_action, 'kind', p_kind));
  RETURN jsonb_build_object('rule_id', v_id, 'created', TRUE);
END
$$;
REVOKE ALL ON FUNCTION public.add_inbox_rule(TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.add_inbox_rule(TEXT, TEXT, TEXT, TEXT) TO authenticated;

-- Deleting a rule deletes only the rule: what it already hid or reclassified keeps that decision.
CREATE OR REPLACE FUNCTION public.delete_inbox_rule(p_rule UUID)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org UUID := public.inbox_person_guard();
  v_row public.inbox_rules%ROWTYPE;
BEGIN
  IF p_rule IS NULL THEN
    RAISE EXCEPTION 'A rule is required' USING ERRCODE = '22023';
  END IF;
  DELETE FROM public.inbox_rules r WHERE r.id = p_rule AND r.organization_id = v_org RETURNING * INTO v_row;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Rule not found' USING ERRCODE = 'P0002';
  END IF;
  PERFORM security_audit.log_named_event(v_org, 'DELETE_INBOX_RULE', 'inbox_rules', p_rule::TEXT,
                                         jsonb_build_object('match_type', v_row.match_type, 'match_value', v_row.match_value, 'action', v_row.action, 'kind', v_row.kind));
  RETURN jsonb_build_object('rule_id', p_rule, 'deleted', TRUE);
END
$$;
REVOKE ALL ON FUNCTION public.delete_inbox_rule(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.delete_inbox_rule(UUID) TO authenticated;

-- The person's "apply to existing": p_email NULL = every stored e-mail of the company.
CREATE OR REPLACE FUNCTION public.apply_inbox_rules(p_email UUID DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org UUID := public.inbox_person_guard();
  v_out JSONB;
BEGIN
  v_out := public.inbox_rules_engine(v_org, p_email);
  PERFORM security_audit.log_named_event(v_org, 'APPLY_INBOX_RULES', 'inbound_emails', coalesce(p_email::TEXT, 'all'), v_out);
  RETURN v_out;
END
$$;
REVOKE ALL ON FUNCTION public.apply_inbox_rules(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.apply_inbox_rules(UUID) TO authenticated;

-- The poll's step after it stores a message (service role; that company's switch must be on).
CREATE OR REPLACE FUNCTION public.apply_inbox_rules_server(p_org UUID, p_email UUID DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF p_org IS NULL OR NOT public.inbox_flow_on(p_org) THEN
    RETURN jsonb_build_object('kind_set', 0, 'hidden', 0);
  END IF;
  RETURN public.inbox_rules_engine(p_org, p_email);
END
$$;
REVOKE ALL ON FUNCTION public.apply_inbox_rules_server(UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_inbox_rules_server(UUID, UUID) TO service_role;

-- ---- 8. Self-check
DO $check$
BEGIN
  IF to_regprocedure('public.hide_inbound_email(uuid)') IS NULL OR to_regprocedure('public.restore_inbound_email(uuid)') IS NULL
     OR to_regprocedure('public.set_inbound_email_kind(uuid,text)') IS NULL OR to_regprocedure('public.add_inbox_rule(text,text,text,text)') IS NULL
     OR to_regprocedure('public.delete_inbox_rule(uuid)') IS NULL OR to_regprocedure('public.apply_inbox_rules(uuid)') IS NULL
     OR to_regprocedure('public.apply_inbox_rules_server(uuid,uuid)') IS NULL OR to_regprocedure('public.inbox_rules_engine(uuid,uuid)') IS NULL THEN
    RAISE EXCEPTION 'p200 self-check: a function is missing';
  END IF;
  IF has_function_privilege('anon', 'public.hide_inbound_email(uuid)', 'EXECUTE') OR has_function_privilege('anon', 'public.add_inbox_rule(text,text,text,text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.apply_inbox_rules_server(uuid,uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.inbox_rules_engine(uuid,uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.inbox_person_guard()', 'EXECUTE') THEN
    RAISE EXCEPTION 'p200 self-check: a browser role can run a server-only function';
  END IF;
  IF has_table_privilege('authenticated', 'public.inbox_rules', 'INSERT') OR has_table_privilege('authenticated', 'public.inbox_rules', 'UPDATE')
     OR has_table_privilege('authenticated', 'public.inbox_rules', 'DELETE') OR NOT has_table_privilege('authenticated', 'public.inbox_rules', 'SELECT') THEN
    RAISE EXCEPTION 'p200 self-check: inbox_rules grants are wrong';
  END IF;
  IF (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'inbound_emails'
        AND column_name IN ('hidden_state', 'hidden_reason', 'hidden_by', 'hidden_at', 'hidden_rule_id', 'kind_auto', 'kind_set_by', 'kind_set_at', 'kind_rule_id')) <> 9 THEN
    RAISE EXCEPTION 'p200 self-check: a column is missing';
  END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.inbox_rules'::regclass) THEN
    RAISE EXCEPTION 'p200 self-check: row level security is off on inbox_rules';
  END IF;
END
$check$;

COMMIT;

-- Step 2 (post-COMMIT): validate the CHECKs and build the indexes (same reasoning as p184: no CONCURRENTLY, so the DB test can run this whole file in one
-- transaction block). Safe to run twice.
SET lock_timeout = '5s';
ALTER TABLE public.inbound_emails VALIDATE CONSTRAINT inbound_emails_hidden_check;
ALTER TABLE public.inbound_emails VALIDATE CONSTRAINT inbound_emails_kind_auto_check;
ALTER TABLE public.inbox_rules VALIDATE CONSTRAINT inbox_rules_shape_check;
CREATE INDEX IF NOT EXISTS idx_inbound_emails_hidden ON public.inbound_emails (organization_id, received_at DESC) WHERE hidden_state IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_inbound_emails_customer ON public.inbound_emails (organization_id, matched_customer_id, received_at DESC) WHERE matched_customer_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_inbound_emails_kind ON public.inbound_emails (organization_id, kind, received_at DESC);
CREATE INDEX IF NOT EXISTS idx_inbox_rules_org ON public.inbox_rules (organization_id, created_at);
RESET lock_timeout;
