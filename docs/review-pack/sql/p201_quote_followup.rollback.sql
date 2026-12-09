-- Rolls back p201 (proposal). Removes quote follow-up schedules, templates and drafts' tracking rows; the drafts themselves stay in email_history.
BEGIN;
DROP FUNCTION IF EXISTS public.quote_followup_create_draft(UUID, UUID, INTEGER, TEXT, TEXT, TEXT, TEXT, UUID);
DROP TABLE IF EXISTS public.quote_followup_sends;
DELETE FROM public.email_schedules WHERE kind = 'quote_followup';
DELETE FROM public.email_templates WHERE key = 'quote_followup';
ALTER TABLE public.email_schedules DROP CONSTRAINT IF EXISTS email_schedules_after_days;
ALTER TABLE public.email_schedules DROP COLUMN IF EXISTS after_days;
ALTER TABLE public.email_schedules DROP CONSTRAINT IF EXISTS email_schedules_kind_check;
ALTER TABLE public.email_schedules ADD CONSTRAINT email_schedules_kind_check CHECK (kind IN ('invoice_reminder', 'timesheet'));
ALTER TABLE public.email_templates DROP CONSTRAINT IF EXISTS email_templates_key;
ALTER TABLE public.email_templates ADD CONSTRAINT email_templates_key CHECK (key IN ('quote', 'invoice', 'purchase_order', 'delivery_note',
  'invoice_reminder', 'timesheet', 'job_to_workshop', 'rfq_clarify', 'chase_before_due', 'chase_firm', 'chase_final'));
COMMIT;
