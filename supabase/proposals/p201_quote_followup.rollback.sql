-- Rolls back p201 (proposal). ONLY with Rhys's approval, after a backup. Order matters:
--   1. refuses (changing nothing) while any follow-up draft is mid-send or its outcome unknown ('sending' / 'unknown'): settle it in Email history first;
--   2. RETIRES outstanding follow-up drafts (status 'drafted': never sent, so nothing of value is lost) so none can be approved once the tracking is gone;
--   3. KEEPS everything that was sent, copied, marked sent or failed in email_history (history is never deleted);
--   4. then drops the function and tracking table, the quote_followup schedules and templates, the after_days column, and puts the two CHECKs back.
-- If it stops, inspect first; do not run another file to get past it.
BEGIN;
SET LOCAL lock_timeout = '5s';
DO $r$
DECLARE v_open INTEGER;
BEGIN
  IF to_regclass('public.quote_followup_sends') IS NOT NULL THEN
    SELECT count(*) INTO v_open FROM public.quote_followup_sends s JOIN public.email_history h ON h.id = s.draft_history_id WHERE h.status IN ('sending', 'unknown');
    IF v_open > 0 THEN RAISE EXCEPTION 'p201 rollback: % follow-up e-mail(s) are mid-send or have an unknown outcome; settle them in Email history first; nothing was changed', v_open; END IF;
    DELETE FROM public.email_history h USING public.quote_followup_sends s WHERE h.id = s.draft_history_id AND h.status = 'drafted';
  END IF;
END
$r$;
DROP FUNCTION IF EXISTS public.quote_followup_create_draft(UUID, UUID, TEXT, TEXT, TEXT, TEXT, UUID);
DROP TABLE IF EXISTS public.quote_followup_sends;
DELETE FROM public.email_schedules WHERE kind = 'quote_followup';
DELETE FROM public.email_templates WHERE key = 'quote_followup';
ALTER TABLE public.email_schedules DROP CONSTRAINT IF EXISTS email_schedules_after_days;
ALTER TABLE public.email_schedules DROP COLUMN IF EXISTS after_days;
DO $k$
DECLARE c RECORD;
BEGIN
  FOR c IN SELECT conname FROM pg_constraint WHERE conrelid = 'public.email_schedules'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%quote_followup%' LOOP
    EXECUTE format('ALTER TABLE public.email_schedules DROP CONSTRAINT %I', c.conname);
  END LOOP;
  ALTER TABLE public.email_schedules DROP CONSTRAINT IF EXISTS email_schedules_kind_check;
  ALTER TABLE public.email_schedules ADD CONSTRAINT email_schedules_kind_check CHECK (kind IN ('invoice_reminder', 'timesheet'));
END
$k$;
DO $t$
DECLARE v_def TEXT; v_keys TEXT[];
BEGIN
  SELECT pg_get_constraintdef(oid) INTO v_def FROM pg_constraint WHERE conrelid = 'public.email_templates'::regclass AND conname = 'email_templates_key';
  IF v_def IS NULL THEN RAISE EXCEPTION 'p201 rollback: email_templates_key is missing; stop and compare'; END IF;
  SELECT array_agg(m[1]) INTO v_keys FROM regexp_matches(v_def, '''([a-z_]+)''', 'g') AS m WHERE m[1] <> 'quote_followup';
  ALTER TABLE public.email_templates DROP CONSTRAINT email_templates_key;
  EXECUTE format('ALTER TABLE public.email_templates ADD CONSTRAINT email_templates_key CHECK (key IN (%s))', (SELECT string_agg(quote_literal(k), ', ') FROM unnest(v_keys) AS k));
END
$t$;
COMMIT;
