-- p201: quote follow-up (PROPOSAL ONLY: not applied anywhere; needs ChatGPT's review and Rhys's yes, scratch first). Revision 2 (ChatGPT 09:55).
-- Adds the "quote_followup" e-mail schedule (Settings > Email schedules): off by default, a number of days (default 7), DRAFTS into the
-- Approval Queue only, never sent automatically, one follow-up per quote. The app does nothing and the card says "not available" until this
-- is applied; nothing else in the app depends on it.
--   0. Prerequisite guard: refuses, changing nothing, unless 106, 108, 138, p184 and p186 are already applied.
--   1. email_schedules: kind also allows 'quote_followup'; new column after_days (1 to 60; NULL = 7).
--   2. email_templates: key also allows 'quote_followup' (the existing list is read from the database and one key added).
--   3. quote_followup_sends: which quote was followed up and its draft (UNIQUE per quote). Readable by admin and office of the company only
--      (the invoice chase policy); no direct writes by anyone.
--   4. quote_followup_create_draft(...): the ONLY way a follow-up draft is made (service role only). It reads the company's SAVED schedule
--      (must exist and be switched on; its days and time zone are the ones used, not the caller's) and re-checks the quote in the database:
--      stored status sent; not expired; not accepted/rejected/superseded; old enough in the schedule's time zone; its latest sending
--      e-mail not marked not_delivered and no bounce linked to it; no GENUINE e-mail from the customer linked to it since it was sent
--      (linked by quote id on the e-mail, or by a manual p186 record link; automatic replies, bounces and system mail do not count); no
--      earlier follow-up. Writes the email_history draft and the tracking row together and audits it.
--   5. Self check: raises (and the whole file rolls back) unless everything above is in place and locked down.
-- Rollback: p201_quote_followup.rollback.sql (retires outstanding follow-up drafts, keeps anything sent, refuses while a send is unresolved).
-- Safe to run twice.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- 0. Prerequisites.
DO $needs$
BEGIN
  IF to_regclass('public.email_schedules') IS NULL OR to_regclass('public.email_schedule_runs') IS NULL THEN RAISE EXCEPTION 'p201 needs 108 applied first; nothing was changed'; END IF;
  IF to_regclass('public.email_templates') IS NULL THEN RAISE EXCEPTION 'p201 needs 106 applied first; nothing was changed'; END IF;
  IF to_regclass('public.chase_steps') IS NULL OR to_regclass('public.chase_sends') IS NULL OR to_regprocedure('public.chase_create_draft(uuid,uuid,uuid,text,text,text,text,uuid)') IS NULL THEN RAISE EXCEPTION 'p201 needs 138 applied first; nothing was changed'; END IF;
  IF to_regclass('public.inbound_emails') IS NULL OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'inbound_emails' AND column_name = 'kind') THEN RAISE EXCEPTION 'p201 needs p184 (inbound_emails.kind) applied first; nothing was changed'; END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'email_history' AND column_name = 'delivery_status') THEN RAISE EXCEPTION 'p201 needs p184 (email_history.delivery_status) applied first; nothing was changed'; END IF;
  IF to_regclass('public.inbound_email_record_links') IS NULL THEN RAISE EXCEPTION 'p201 needs p186 (inbound_email_record_links) applied first; nothing was changed'; END IF;
  IF to_regprocedure('public.has_org_role(text[])') IS NULL OR to_regprocedure('public.current_user_organization_id()') IS NULL THEN RAISE EXCEPTION 'p201 needs the 031/036 helpers; nothing was changed'; END IF;
  IF to_regclass('security_audit.audit_log') IS NULL THEN RAISE EXCEPTION 'p201 needs the audit log; nothing was changed'; END IF;
END
$needs$;

-- 1. email_schedules.
DO $k$
DECLARE c RECORD;
BEGIN
  FOR c IN SELECT conname FROM pg_constraint
           WHERE conrelid = 'public.email_schedules'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) ~ '\mkind\M' AND pg_get_constraintdef(oid) LIKE '%invoice_reminder%' AND pg_get_constraintdef(oid) NOT LIKE '%quote_followup%'
  LOOP
    EXECUTE format('ALTER TABLE public.email_schedules DROP CONSTRAINT %I', c.conname);
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.email_schedules'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%quote_followup%') THEN
    ALTER TABLE public.email_schedules ADD CONSTRAINT email_schedules_kind_check CHECK (kind IN ('invoice_reminder', 'timesheet', 'quote_followup'));
  END IF;
END
$k$;
ALTER TABLE public.email_schedules ADD COLUMN IF NOT EXISTS after_days INTEGER;
DO $d$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.email_schedules'::regclass AND conname = 'email_schedules_after_days') THEN
    ALTER TABLE public.email_schedules ADD CONSTRAINT email_schedules_after_days CHECK (after_days IS NULL OR after_days BETWEEN 1 AND 60);
  END IF;
END $d$;

-- 2. email_templates: keep the list as it is in the database, add the one key.
DO $t$
DECLARE c RECORD; v_def TEXT; v_keys TEXT[];
BEGIN
  SELECT conname, pg_get_constraintdef(oid) AS def INTO c FROM pg_constraint WHERE conrelid = 'public.email_templates'::regclass AND conname = 'email_templates_key';
  IF c.conname IS NULL THEN RAISE EXCEPTION 'p201: email_templates_key is missing; stop and compare it with 106 and 138'; END IF;
  IF c.def LIKE '%quote_followup%' THEN RETURN; END IF;
  SELECT array_agg(m[1]) INTO v_keys FROM regexp_matches(c.def, '''([a-z_]+)''', 'g') AS m;
  IF v_keys IS NULL OR NOT ('quote' = ANY (v_keys)) OR NOT ('invoice_reminder' = ANY (v_keys)) THEN RAISE EXCEPTION 'p201: email_templates_key is not the expected list (%); stop and compare it', c.def; END IF;
  ALTER TABLE public.email_templates DROP CONSTRAINT email_templates_key;
  EXECUTE format('ALTER TABLE public.email_templates ADD CONSTRAINT email_templates_key CHECK (key IN (%s))', (SELECT string_agg(quote_literal(k), ', ') FROM unnest(array_append(v_keys, 'quote_followup')) AS k));
END
$t$;

-- 3. Tracking table: admin and office of the company can read it (as chase_sends); nobody writes it directly.
CREATE TABLE IF NOT EXISTS public.quote_followup_sends (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id  UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  quote_id         UUID NOT NULL REFERENCES public.quotes(id) ON DELETE CASCADE,
  draft_history_id UUID REFERENCES public.email_history(id) ON DELETE SET NULL,
  after_days       INTEGER NOT NULL CHECK (after_days BETWEEN 1 AND 60),
  drafted_by       UUID,
  drafted_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT quote_followup_one_per_quote UNIQUE (quote_id)
);
CREATE INDEX IF NOT EXISTS quote_followup_sends_org ON public.quote_followup_sends (organization_id);
CREATE INDEX IF NOT EXISTS quote_followup_sends_draft ON public.quote_followup_sends (draft_history_id);
ALTER TABLE public.quote_followup_sends ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS quote_followup_sends_read ON public.quote_followup_sends;
DROP POLICY IF EXISTS "quote_followup_sends office select" ON public.quote_followup_sends;
CREATE POLICY "quote_followup_sends office select" ON public.quote_followup_sends FOR SELECT TO authenticated
  USING (organization_id = (SELECT public.current_user_organization_id()) AND (SELECT public.has_org_role(ARRAY['admin', 'office'])));
REVOKE ALL ON public.quote_followup_sends FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.quote_followup_sends TO authenticated;

-- 4. The one way a follow-up draft is made.
CREATE OR REPLACE FUNCTION public.quote_followup_create_draft(p_org UUID, p_quote UUID, p_to TEXT, p_to_name TEXT, p_subject TEXT, p_body TEXT, p_user UUID)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_q       public.quotes%ROWTYPE;
  v_sch     public.email_schedules%ROWTYPE;
  v_zone    TEXT;
  v_days    INTEGER;
  v_today   DATE;
  v_sent    DATE;
  v_reason  TEXT;
  v_history UUID;
  v_row     UUID;
BEGIN
  IF p_org IS NULL OR p_quote IS NULL OR nullif(btrim(coalesce(p_to, '')), '') IS NULL OR length(p_to) > 2000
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
  -- The company's SAVED schedule decides: it must exist and be on; its days and time zone are used.
  SELECT * INTO v_sch FROM public.email_schedules e WHERE e.organization_id = p_org AND e.kind = 'quote_followup';
  IF NOT FOUND OR NOT v_sch.enabled THEN RETURN jsonb_build_object('created', FALSE, 'reason', 'schedule_off'); END IF;
  v_zone := coalesce(nullif(v_sch.timezone, ''), 'Europe/London');
  v_days := coalesce(v_sch.after_days, 7);
  v_today := (now() AT TIME ZONE v_zone)::DATE;
  v_sent := (v_q.sent_at AT TIME ZONE v_zone)::DATE;

  v_reason := CASE
    WHEN coalesce(lower(v_q.status), 'draft') IN ('accepted', 'rejected', 'superseded') THEN 'decided'
    WHEN coalesce(lower(v_q.status), 'draft') <> 'sent' OR v_q.sent_at IS NULL THEN 'not_sent'
    WHEN v_q.valid_until IS NOT NULL AND v_q.valid_until < v_today THEN 'expired'
    WHEN v_today - v_sent < v_days THEN 'not_due'
    WHEN EXISTS (SELECT 1 FROM public.quote_followup_sends s WHERE s.quote_id = p_quote) THEN 'already_drafted'
    WHEN (SELECT h.delivery_status FROM public.email_history h WHERE h.organization_id = p_org AND h.related_to_type = 'quote' AND h.related_to_id = p_quote::TEXT AND h.status = 'sent_via_system'
          ORDER BY h.drafted_at DESC LIMIT 1) = 'not_delivered' THEN 'undelivered'
    WHEN EXISTS (SELECT 1 FROM public.inbound_emails i WHERE i.organization_id = p_org AND i.kind = 'bounce'
                   AND (i.linked_quote_id = p_quote OR EXISTS (SELECT 1 FROM public.inbound_email_record_links l WHERE l.inbound_email_id = i.id AND l.organization_id = p_org AND l.record_type = 'quote' AND l.record_id = p_quote AND l.link_status = 'manual'))) THEN 'undelivered'
    -- A genuine e-mail linked to the quote since it was sent (by the e-mail's own quote link, or a manual p186 link) is a reply. Automatic
    -- replies, bounces and system mail are not; anything else, including an unclassified e-mail, counts (when in doubt, do not chase).
    WHEN EXISTS (SELECT 1 FROM public.inbound_emails i WHERE i.organization_id = p_org AND i.received_at > v_q.sent_at AND coalesce(i.kind, '') NOT IN ('auto_reply', 'system', 'bounce')
                   AND (i.linked_quote_id = p_quote OR EXISTS (SELECT 1 FROM public.inbound_email_record_links l WHERE l.inbound_email_id = i.id AND l.organization_id = p_org AND l.record_type = 'quote' AND l.record_id = p_quote AND l.link_status = 'manual'))) THEN 'replied'
  END;
  IF v_reason IS NOT NULL THEN RETURN jsonb_build_object('created', FALSE, 'reason', v_reason); END IF;

  BEGIN
    INSERT INTO public.email_history (organization_id, to_email, to_name, subject, body, status, related_to_type, related_to_id, drafted_by)
    VALUES (p_org, btrim(p_to), nullif(btrim(coalesce(p_to_name, '')), ''), p_subject, p_body, 'drafted', 'quote', p_quote::TEXT, p_user)
    RETURNING id INTO v_history;
    INSERT INTO public.quote_followup_sends (organization_id, quote_id, draft_history_id, after_days, drafted_by)
    VALUES (p_org, p_quote, v_history, v_days, p_user) RETURNING id INTO v_row;
  EXCEPTION WHEN unique_violation THEN
    RETURN jsonb_build_object('created', FALSE, 'reason', 'already_drafted');
  END;
  INSERT INTO security_audit.audit_log (organization_id, actor_user_id, actor_email, action, entity_table, entity_id, metadata)
  VALUES (p_org, p_user, (SELECT u.email FROM public.user_profiles u WHERE u.id = p_user), 'quote_followup_drafted', 'quotes', p_quote::TEXT,
          jsonb_build_object('source', 'p201', 'history_id', v_history, 'after_days', v_days, 'by', CASE WHEN p_user IS NULL THEN 'schedule' ELSE 'person' END));
  RETURN jsonb_build_object('created', TRUE, 'history_id', v_history, 'followup_id', v_row, 'after_days', v_days);
END
$$;
REVOKE ALL ON FUNCTION public.quote_followup_create_draft(UUID, UUID, TEXT, TEXT, TEXT, TEXT, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.quote_followup_create_draft(UUID, UUID, TEXT, TEXT, TEXT, TEXT, UUID) TO service_role;

-- 5. Self check: any FALSE rolls the whole file back.
DO $check$
DECLARE v_bad TEXT[] := ARRAY[]::TEXT[];
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.email_schedules'::regclass AND pg_get_constraintdef(oid) LIKE '%quote_followup%') THEN v_bad := v_bad || 'schedule kind'; END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'email_schedules' AND column_name = 'after_days') THEN v_bad := v_bad || 'after_days'; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.email_templates'::regclass AND conname = 'email_templates_key' AND pg_get_constraintdef(oid) LIKE '%quote_followup%' AND pg_get_constraintdef(oid) LIKE '%chase_firm%') THEN v_bad := v_bad || 'template key (and 138 keys kept)'; END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.quote_followup_sends'::regclass) THEN v_bad := v_bad || 'RLS'; END IF;
  IF (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'quote_followup_sends') <> 1
     OR NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'quote_followup_sends' AND cmd = 'SELECT' AND qual LIKE '%has_org_role%') THEN v_bad := v_bad || 'one admin/office select policy'; END IF;
  IF has_table_privilege('authenticated', 'public.quote_followup_sends', 'INSERT') OR has_table_privilege('authenticated', 'public.quote_followup_sends', 'UPDATE') OR has_table_privilege('authenticated', 'public.quote_followup_sends', 'DELETE') OR has_table_privilege('anon', 'public.quote_followup_sends', 'SELECT') THEN v_bad := v_bad || 'table grants'; END IF;
  IF has_function_privilege('authenticated', 'public.quote_followup_create_draft(uuid,uuid,text,text,text,text,uuid)', 'EXECUTE') OR has_function_privilege('anon', 'public.quote_followup_create_draft(uuid,uuid,text,text,text,text,uuid)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.quote_followup_create_draft(uuid,uuid,text,text,text,text,uuid)', 'EXECUTE') THEN v_bad := v_bad || 'function grants'; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.quote_followup_sends'::regclass AND conname = 'quote_followup_one_per_quote') THEN v_bad := v_bad || 'one per quote'; END IF;
  IF array_length(v_bad, 1) IS NOT NULL THEN RAISE EXCEPTION 'p201 self check failed: %; nothing was applied', array_to_string(v_bad, ', '); END IF;
END
$check$;

COMMIT;
