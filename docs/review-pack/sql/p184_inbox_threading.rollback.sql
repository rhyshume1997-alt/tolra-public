-- ROLLBACK for p184 (inbox threading and triage). Only with Rhys's approval. Never forward release input. Safe to run twice.
-- ORDER: roll back p188 and p186 FIRST (either order), then this. Both call p184's inbox_flow_on (p186 in its record-link functions, p188 in
-- reserve_mail_send's office branch) and would fail with 42883 once it is gone. This file refuses, changing nothing, while either is applied.
-- Removes what p184 added and nothing else: the seven functions, the email_history guard trigger, the new triggers, indexes, constraints and
-- columns. LOST on rollback: every message's kind, sort status and thread ids, the matched customer, the invoice links and "answers" links,
-- every sent e-mail's ids and every "Not delivered" mark. RFQs p184 made stay (they are ordinary RFQs), and so does the RFQ a reply was filed
-- under (rfq_id: 031's own column, a valid record of the thread). p184's AUTOMATIC links (link_status 'auto': a reply in Tolra's own thread
-- linked to its quote, order or invoice) go back to no link, because the record of why they were made (the thread ids) goes with this
-- rollback; 125's links made by a person ('manual') or suggested ('suggested') are untouched. 127's mailbox_record_inbound and audit rows are
-- untouched; the app falls back to 127 by itself (it treats a missing v2 as "not applied").
BEGIN;
SET LOCAL lock_timeout = '5s';

-- Refuse while p186 or p188 (which need inbox_flow_on) are applied.
DO $order$
BEGIN
  IF to_regclass('public.inbound_email_record_links') IS NOT NULL THEN
    RAISE EXCEPTION 'p184 rollback: p186 is applied (public.inbound_email_record_links exists); roll back p186 first. Nothing was changed.';
  END IF;
  -- Nested, not AND: the cast to regprocedure raises when the function is missing, and AND does not promise to skip it.
  IF to_regprocedure('public.reserve_mail_send(text,text,text[],text,text,uuid)') IS NOT NULL THEN
    IF position('inbox_flow_on' IN pg_get_functiondef(to_regprocedure('public.reserve_mail_send(text,text,text[],text,text,uuid)'))) > 0 THEN
      RAISE EXCEPTION 'p184 rollback: p188 is applied (reserve_mail_send calls inbox_flow_on); roll back p188 first. Nothing was changed.';
    END IF;
  END IF;
END
$order$;

-- p184's automatic links go back to no link (only while p184's column is there, so a second run changes nothing).
DO $undo$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'inbound_emails' AND column_name = 'linked_invoice_id') THEN
    EXECUTE 'UPDATE public.inbound_emails SET linked_quote_id = NULL, linked_purchase_order_id = NULL, linked_invoice_id = NULL, link_status = NULL '
            'WHERE link_status = ''auto''';
  END IF;
END
$undo$;

DROP FUNCTION IF EXISTS public.clear_not_delivered(UUID);
DROP FUNCTION IF EXISTS public.sort_inbound_email(UUID, TEXT);
DROP FUNCTION IF EXISTS public.record_sent_ids(UUID, UUID, TEXT, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.mailbox_record_inbound_v2(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT[], BOOLEAN, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.mailbox_record_inbound_v2(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT[], BOOLEAN, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.inbox_flow_on(UUID);

DROP TRIGGER IF EXISTS zz_email_history_thread_guard ON public.email_history;
DROP FUNCTION IF EXISTS public.email_history_thread_guard();
DROP TRIGGER IF EXISTS zz_same_org_bounce_email_id ON public.email_history;
DROP TRIGGER IF EXISTS zz_same_org_matched_customer_id ON public.inbound_emails;
DROP TRIGGER IF EXISTS zz_same_org_answers_history_id ON public.inbound_emails;
DROP TRIGGER IF EXISTS zz_same_org_linked_invoice_id ON public.inbound_emails;
DROP TRIGGER IF EXISTS zy_inbound_email_link_replaces_invoice ON public.inbound_emails;
DROP FUNCTION IF EXISTS public.inbound_email_link_replaces_invoice();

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

-- (A person's invoice link would be 'manual' with no quote or order: it goes back to no link too, or 125's "linked by" rule would fail.)
DO $undo_manual$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'inbound_emails' AND column_name = 'linked_invoice_id') THEN
    EXECUTE 'UPDATE public.inbound_emails SET link_status = NULL WHERE linked_invoice_id IS NOT NULL AND linked_quote_id IS NULL '
            'AND linked_purchase_order_id IS NULL';
  END IF;
END
$undo_manual$;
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
