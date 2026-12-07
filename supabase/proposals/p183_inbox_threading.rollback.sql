-- ROLLBACK for p183 (inbox threading and triage). Only with Rhys's approval. Never forward release input. Safe to run twice.
-- Removes what p183 added and nothing else: the five functions, the email_history guard trigger, the new triggers, indexes, constraints and
-- columns. LOST on rollback: every message's kind, sort status and thread ids, the matched customer, the invoice links and "answers" links,
-- every sent e-mail's ids and every "Not delivered" mark. RFQs p183 made stay (they are ordinary RFQs). 127's mailbox_record_inbound, 125's
-- links (quote and order) and audit rows are untouched; the app falls back to 127 by itself (it treats a missing v2 as "not applied").
BEGIN;

DROP FUNCTION IF EXISTS public.sort_inbound_email(UUID, TEXT);
DROP FUNCTION IF EXISTS public.record_sent_ids(UUID, UUID, TEXT, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.mailbox_record_inbound_v2(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT[], BOOLEAN, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.inbox_flow_on(UUID);

DROP TRIGGER IF EXISTS zz_email_history_thread_guard ON public.email_history;
DROP FUNCTION IF EXISTS public.email_history_thread_guard();
DROP TRIGGER IF EXISTS zz_same_org_matched_customer_id ON public.inbound_emails;
DROP TRIGGER IF EXISTS zz_same_org_answers_history_id ON public.inbound_emails;
DROP TRIGGER IF EXISTS zz_same_org_linked_invoice_id ON public.inbound_emails;

DROP INDEX IF EXISTS public.idx_inbound_emails_conversation;
DROP INDEX IF EXISTS public.idx_inbound_emails_to_sort;
DROP INDEX IF EXISTS public.idx_inbound_emails_linked_invoice;
DROP INDEX IF EXISTS public.idx_inbound_emails_answers;
DROP INDEX IF EXISTS public.idx_email_history_internet_id;
DROP INDEX IF EXISTS public.idx_email_history_conversation;

ALTER TABLE public.inbound_emails DROP CONSTRAINT IF EXISTS inbound_emails_kind_check;
ALTER TABLE public.inbound_emails DROP CONSTRAINT IF EXISTS inbound_emails_sort_status_check;
ALTER TABLE public.inbound_emails DROP CONSTRAINT IF EXISTS inbound_emails_thread_ids_check;
ALTER TABLE public.inbound_emails DROP CONSTRAINT IF EXISTS inbound_emails_invoice_link_check;
ALTER TABLE public.email_history DROP CONSTRAINT IF EXISTS email_history_delivery_check;

-- email_history first: its bounce_email_id points at inbound_emails.
ALTER TABLE public.email_history DROP COLUMN IF EXISTS bounce_email_id;
ALTER TABLE public.email_history DROP COLUMN IF EXISTS delivery_reason;
ALTER TABLE public.email_history DROP COLUMN IF EXISTS delivery_status;
ALTER TABLE public.email_history DROP COLUMN IF EXISTS sent_message_id;
ALTER TABLE public.email_history DROP COLUMN IF EXISTS conversation_id;
ALTER TABLE public.email_history DROP COLUMN IF EXISTS internet_message_id;

-- An invoice link alone would break 125's "linked by" rule once the column is gone: those rows go back to no link.
-- (Only while the column is there, so a second run changes nothing.)
DO $undo$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'inbound_emails' AND column_name = 'linked_invoice_id') THEN
    EXECUTE 'UPDATE public.inbound_emails SET link_status = NULL WHERE linked_invoice_id IS NOT NULL AND linked_quote_id IS NULL '
            'AND linked_purchase_order_id IS NULL AND link_status = ''auto''';
  END IF;
END
$undo$;
ALTER TABLE public.inbound_emails DROP COLUMN IF EXISTS linked_invoice_id;
ALTER TABLE public.inbound_emails DROP COLUMN IF EXISTS answers_history_id;
ALTER TABLE public.inbound_emails DROP COLUMN IF EXISTS matched_customer_id;
ALTER TABLE public.inbound_emails DROP COLUMN IF EXISTS has_attachments;
ALTER TABLE public.inbound_emails DROP COLUMN IF EXISTS reference_ids;
ALTER TABLE public.inbound_emails DROP COLUMN IF EXISTS in_reply_to;
ALTER TABLE public.inbound_emails DROP COLUMN IF EXISTS conversation_id;
ALTER TABLE public.inbound_emails DROP COLUMN IF EXISTS sort_status;
ALTER TABLE public.inbound_emails DROP COLUMN IF EXISTS kind;

COMMIT;
