-- Rollback of p199: drops record_company_email_provenance and the two columns (the recorded provider/sender values are lost; no other row changes).
-- Idempotent; one transaction.
BEGIN;
DROP FUNCTION IF EXISTS public.record_company_email_provenance(UUID, UUID, UUID, TEXT, TEXT);
ALTER TABLE public.email_history DROP CONSTRAINT IF EXISTS email_history_sent_via_check;
ALTER TABLE public.email_history DROP CONSTRAINT IF EXISTS email_history_sent_from_check;
ALTER TABLE public.email_history DROP COLUMN IF EXISTS sent_via;
ALTER TABLE public.email_history DROP COLUMN IF EXISTS sent_from;
COMMIT;
