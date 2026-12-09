-- p201: quote follow-up (PROPOSAL ONLY: not applied anywhere; needs ChatGPT's review and Rhys's yes, scratch first).
-- Adds the "quote_followup" e-mail schedule (Settings > Email schedules): off by default, a number of days (default 7), DRAFTS into the
-- Approval Queue only, never sent automatically, one follow-up per quote. The app does nothing and the card says "not available" until this
-- is applied; nothing else in the app depends on it.
--   1. email_schedules: kind also allows 'quote_followup'; new column after_days (1 to 60; NULL = 7).
--   2. email_templates: key also allows 'quote_followup'.
--   3. quote_followup_sends: which quote was followed up, and its draft (UNIQUE per quote: no duplicates, whatever runs twice).
--   4. quote_followup_create_draft(...): the ONLY way a follow-up draft is made (service role only). Re-checks the quote in the database:
--      stored status sent, not expired, not accepted/rejected/superseded, sent long enough ago, its sending e-mail not marked
--      not_delivered, no e-mail linked to it from the customer since it was sent, no earlier follow-up. Writes the email_history draft
--      and the quote_followup_sends row together, and audits it.
-- Rollback: p201_quote_followup.rollback.sql. Safe to run twice.
BEGIN;

-- 1.
DO $$
DECLARE c RECORD;
BEGIN
  FOR c IN SELECT conname FROM pg_constraint
           WHERE conrelid = 'public.email_schedules'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%invoice_reminder%' AND pg_get_constraintdef(oid) LIKE '%timesheet%' AND pg_get_constraintdef(oid) NOT LIKE '%quote_followup%'
  LOOP
    EXECUTE format('ALTER TABLE public.email_schedules DROP CONSTRAINT %I', c.conname);
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.email_schedules'::regclass AND conname = 'email_schedules_kind_check') THEN
    ALTER TABLE public.email_schedules ADD CONSTRAINT email_schedules_kind_check CHECK (kind IN ('invoice_reminder', 'timesheet', 'quote_followup'));
  END IF;
END $$;
ALTER TABLE public.email_schedules ADD COLUMN IF NOT EXISTS after_days INTEGER;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.email_schedules'::regclass AND conname = 'email_schedules_after_days') THEN
    ALTER TABLE public.email_schedules ADD CONSTRAINT email_schedules_after_days CHECK (after_days IS NULL OR after_days BETWEEN 1 AND 60);
  END IF;
END $$;

-- 2.
ALTER TABLE public.email_templates DROP CONSTRAINT IF EXISTS email_templates_key;
ALTER TABLE public.email_templates ADD CONSTRAINT email_templates_key CHECK (key IN ('quote', 'invoice', 'purchase_order', 'delivery_note',
  'invoice_reminder', 'timesheet', 'job_to_workshop', 'rfq_clarify', 'quote_followup',
  -- keep whatever 138 added for the chase tones
  'chase_before_due', 'chase_firm', 'chase_final'));

-- 3.
CREATE TABLE IF NOT EXISTS public.quote_followup_sends (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id  UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  quote_id         UUID NOT NULL REFERENCES public.quotes(id) ON DELETE CASCADE,
  draft_history_id UUID REFERENCES public.email_history(id) ON DELETE SET NULL,
  after_days       INTEGER NOT NULL,
  drafted_by       UUID,
  drafted_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT quote_followup_one_per_quote UNIQUE (quote_id)
);
CREATE INDEX IF NOT EXISTS quote_followup_sends_org ON public.quote_followup_sends (organization_id);
ALTER TABLE public.quote_followup_sends ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS quote_followup_sends_read ON public.quote_followup_sends;
CREATE POLICY quote_followup_sends_read ON public.quote_followup_sends FOR SELECT TO authenticated USING (organization_id = public.current_user_organization_id());
REVOKE ALL ON public.quote_followup_sends FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.quote_followup_sends TO authenticated;

-- 4.
CREATE OR REPLACE FUNCTION public.quote_followup_create_draft(p_org UUID, p_quote UUID, p_days INTEGER, p_to TEXT, p_to_name TEXT, p_subject TEXT, p_body TEXT, p_user UUID)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_q       public.quotes%ROWTYPE;
  v_today   DATE;
  v_sent    DATE;
  v_reason  TEXT;
  v_history UUID;
  v_row     UUID;
BEGIN
  IF p_org IS NULL OR p_quote IS NULL OR p_days IS NULL OR p_days < 1 OR p_days > 60 OR nullif(btrim(coalesce(p_to, '')), '') IS NULL OR length(p_to) > 2000
     OR nullif(btrim(coalesce(p_subject, '')), '') IS NULL OR length(p_subject) > 200 OR p_subject ~ '[\r\n]'
     OR nullif(btrim(coalesce(p_body, '')), '') IS NULL OR length(p_body) > 100000 THEN
    RAISE EXCEPTION 'Invalid quote follow-up draft' USING ERRCODE = '22023';
  END IF;
  IF p_user IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.organization_members m WHERE m.user_id = p_user AND m.organization_id = p_org AND m.active AND m.role IN ('admin', 'office')) THEN
    RAISE EXCEPTION 'Only office and admin users of this company can follow up its quotes.' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('quote_followup:' || p_quote::TEXT, 0));
  SELECT * INTO v_q FROM public.quotes q WHERE q.id = p_quote AND q.organization_id = p_org;
  IF NOT FOUND THEN RAISE EXCEPTION 'Quote not found' USING ERRCODE = 'P0002'; END IF;

  v_today := (now() AT TIME ZONE coalesce((SELECT e.timezone FROM public.email_schedules e WHERE e.organization_id = p_org AND e.kind = 'quote_followup'), 'Europe/London'))::DATE;
  v_sent := (v_q.sent_at AT TIME ZONE 'Europe/London')::DATE;
  v_reason := CASE
    WHEN coalesce(lower(v_q.status), 'draft') IN ('accepted', 'rejected', 'superseded') THEN 'decided'
    WHEN coalesce(lower(v_q.status), 'draft') <> 'sent' OR v_q.sent_at IS NULL THEN 'not_sent'
    WHEN v_q.valid_until IS NOT NULL AND v_q.valid_until < v_today THEN 'expired'
    WHEN v_today - v_sent < p_days THEN 'not_due'
    WHEN EXISTS (SELECT 1 FROM public.quote_followup_sends s WHERE s.quote_id = p_quote) THEN 'already_drafted'
    WHEN (SELECT h.delivery_status FROM public.email_history h WHERE h.organization_id = p_org AND h.related_to_type = 'quote' AND h.related_to_id = p_quote::TEXT AND h.status = 'sent_via_system'
          ORDER BY h.drafted_at DESC LIMIT 1) = 'not_delivered' THEN 'undelivered'
    WHEN EXISTS (SELECT 1 FROM public.inbound_emails i WHERE i.organization_id = p_org AND i.linked_quote_id = p_quote AND i.kind = 'bounce') THEN 'undelivered'
    WHEN EXISTS (SELECT 1 FROM public.inbound_emails i WHERE i.organization_id = p_org AND i.linked_quote_id = p_quote AND i.received_at > v_q.sent_at) THEN 'replied'
  END;
  IF v_reason IS NOT NULL THEN RETURN jsonb_build_object('created', FALSE, 'reason', v_reason); END IF;

  INSERT INTO public.email_history (organization_id, to_email, to_name, subject, body, status, related_to_type, related_to_id, drafted_by)
  VALUES (p_org, btrim(p_to), nullif(btrim(coalesce(p_to_name, '')), ''), p_subject, p_body, 'drafted', 'quote', p_quote::TEXT, p_user)
  RETURNING id INTO v_history;
  INSERT INTO public.quote_followup_sends (organization_id, quote_id, draft_history_id, after_days, drafted_by)
  VALUES (p_org, p_quote, v_history, p_days, p_user) RETURNING id INTO v_row;
  INSERT INTO security_audit.audit_log (organization_id, actor_user_id, actor_email, action, entity_table, entity_id, metadata)
  VALUES (p_org, p_user, (SELECT u.email FROM public.user_profiles u WHERE u.id = p_user), 'quote_followup_drafted', 'quotes', p_quote::TEXT,
          jsonb_build_object('source', 'p201', 'history_id', v_history, 'after_days', p_days, 'by', CASE WHEN p_user IS NULL THEN 'schedule' ELSE 'person' END));
  RETURN jsonb_build_object('created', TRUE, 'history_id', v_history, 'followup_id', v_row);
END
$$;
REVOKE ALL ON FUNCTION public.quote_followup_create_draft(UUID, UUID, INTEGER, TEXT, TEXT, TEXT, TEXT, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.quote_followup_create_draft(UUID, UUID, INTEGER, TEXT, TEXT, TEXT, TEXT, UUID) TO service_role;

COMMIT;
