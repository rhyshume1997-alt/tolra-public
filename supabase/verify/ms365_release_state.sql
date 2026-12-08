-- READ ONLY. Which Microsoft-365 database changes are already in this database? One result table, so it works in the Supabase SQL editor.
-- Changes nothing. Run it on the acceptance database first (expect every row up to the last applied step to say yes), then, only when Rhys says so, on production to learn its true state.
-- Each row = one proposal's own marker object (the thing its self-check relies on). A 'no' means that proposal is NOT applied.
WITH checks(step, ord, what, ok) AS (VALUES
  ('base 031', 1, 'inbound_emails table', to_regclass('public.inbound_emails') IS NOT NULL),
  ('base 031', 2, 'mail send ledger', to_regclass('security_audit.mail_send_ledger') IS NOT NULL),
  ('base 125', 3, 'inbound_emails.link_status', EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='inbound_emails' AND column_name='link_status')),
  ('base 127', 4, 'mailbox_record_inbound()', to_regprocedure('public.mailbox_record_inbound(uuid,text,text,text,text,text,text,timestamptz,text,boolean)') IS NOT NULL
        OR EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname='mailbox_record_inbound')),
  ('base 033', 5, 'assert_privileged_aal()', to_regprocedure('public.assert_privileged_aal()') IS NOT NULL),
  ('p184 threading', 6, 'inbox_flow_on()', to_regprocedure('public.inbox_flow_on(uuid)') IS NOT NULL),
  ('p184 threading', 7, 'inbound_emails.kind + sort_status', (SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND table_name='inbound_emails' AND column_name IN ('kind','sort_status'))=2),
  ('p184 threading', 8, 'sort_inbound_email()', to_regprocedure('public.sort_inbound_email(uuid,text)') IS NOT NULL),
  ('p184 threading', 9, 'mailbox_record_inbound_v2 exists', EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname='mailbox_record_inbound_v2')),
  ('p184 threading', 10, 'email_history.delivery_status', EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='email_history' AND column_name='delivery_status')),
  ('p186 record links', 11, 'inbound_email_record_links table', to_regclass('public.inbound_email_record_links') IS NOT NULL),
  ('p187 attachments', 12, 'inbound_email_attachments table', to_regclass('public.inbound_email_attachments') IS NOT NULL),
  ('p188 office reply', 13, 'reserve_mail_send allows office', EXISTS (SELECT 1 FROM pg_proc p WHERE p.proname='reserve_mail_send' AND pg_get_functiondef(p.oid) LIKE '%inbox_flow_on%')),
  ('p200 business inbox', 14, 'inbound_emails.hidden_state', EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='inbound_emails' AND column_name='hidden_state')),
  ('p200 business inbox', 15, 'inbox_rules table', to_regclass('public.inbox_rules') IS NOT NULL),
  ('p199 send provenance', 16, 'email_history.sent_via', EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='email_history' AND column_name='sent_via'))
)
SELECT step, what, CASE WHEN ok THEN 'yes' ELSE 'NO' END AS present FROM checks ORDER BY ord;
