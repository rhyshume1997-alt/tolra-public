-- ROLLBACK for p200 (Business Inbox). Only with Rhys's approval. Never forward release input. Safe to run twice.
-- Removes what p200 added and nothing else: the eight functions, inbox_rules (every company rule), the indexes, constraints and the nine
-- inbound_emails columns. LOST on rollback: every hide / restore / reclassify decision, the classifier's original kind (kind_auto) and every rule.
-- A message a person reclassified KEEPS its changed kind (kind is p184's own column); a message that was hidden shows again in the Inbox (the app
-- then computes Business inbox from kind and sort status only). p184 is untouched. No e-mail is sent, nothing in a mailbox changes.
BEGIN;
SET LOCAL lock_timeout = '5s';

DROP FUNCTION IF EXISTS public.apply_inbox_rules_server(UUID, UUID);
DROP FUNCTION IF EXISTS public.apply_inbox_rules(UUID);
DROP FUNCTION IF EXISTS public.delete_inbox_rule(UUID);
DROP FUNCTION IF EXISTS public.add_inbox_rule(TEXT, TEXT, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.set_inbound_email_kind(UUID, TEXT);
DROP FUNCTION IF EXISTS public.restore_inbound_email(UUID);
DROP FUNCTION IF EXISTS public.hide_inbound_email(UUID);
DROP FUNCTION IF EXISTS public.inbox_rules_engine(UUID, UUID);
DROP FUNCTION IF EXISTS public.inbox_person_guard();

DROP INDEX IF EXISTS public.idx_inbound_emails_hidden;
DROP INDEX IF EXISTS public.idx_inbound_emails_customer;
DROP INDEX IF EXISTS public.idx_inbound_emails_kind;

DROP TABLE IF EXISTS public.inbox_rules;

ALTER TABLE public.inbound_emails DROP CONSTRAINT IF EXISTS inbound_emails_hidden_check;
ALTER TABLE public.inbound_emails DROP CONSTRAINT IF EXISTS inbound_emails_kind_auto_check;
DROP FUNCTION IF EXISTS public.inbox_kind_valid(TEXT);

ALTER TABLE public.inbound_emails DROP COLUMN IF EXISTS kind_rule_id;
ALTER TABLE public.inbound_emails DROP COLUMN IF EXISTS kind_set_at;
ALTER TABLE public.inbound_emails DROP COLUMN IF EXISTS kind_set_by;
ALTER TABLE public.inbound_emails DROP COLUMN IF EXISTS kind_auto;
ALTER TABLE public.inbound_emails DROP COLUMN IF EXISTS hidden_rule_id;
ALTER TABLE public.inbound_emails DROP COLUMN IF EXISTS hidden_at;
ALTER TABLE public.inbound_emails DROP COLUMN IF EXISTS hidden_by;
ALTER TABLE public.inbound_emails DROP COLUMN IF EXISTS hidden_reason;
ALTER TABLE public.inbound_emails DROP COLUMN IF EXISTS hidden_state;

COMMIT;
