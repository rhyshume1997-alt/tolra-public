-- READ ONLY. Which of the release candidate's SQL proposals (p167 to p201) are ALREADY installed. One SELECT, no writes, no settings changed:
-- safe in the Supabase SQL editor on production. Run it AFTER release_preflight.sql (which accounts for numbered migrations and proposal
-- files); this one answers the question the preflight does not: "is proposal pNNN's own objects present?". It checks the objects each
-- proposal creates (tables, columns, functions, triggers), not file names, so a proposal applied by hand is still recognised.
-- Result per proposal: installed (all objects present), absent (none), PARTIAL (stop and inspect: do not run it again until explained).
-- The production SQL list is decided FROM this output plus the feature-to-file mapping (docs/release/PRODUCTION_SQL_MAPPING.md); nothing here applies SQL.
-- p188 is read by EXACT body hash with CR characters removed, so the original bodies stored with LF or with CRLF line endings both read absent (production's are CRLF,
-- proven by md5 match 2026-12-09); a body that is neither original nor p188 reads PARTIAL. Original bodies: reserve 6c4aea98..., complete ac5327cf... (LF).
WITH t AS (SELECT c.relname FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')),
col AS (SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public'),
f AS (SELECT p.proname, p.prosrc FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace),
trg AS (SELECT tg.tgname FROM pg_trigger tg WHERE NOT tg.tgisinternal),
c(proposal, item, ok) AS (VALUES
  ('p167', 'table platform_roadmap_items',           EXISTS (SELECT 1 FROM t WHERE relname = 'platform_roadmap_items')),
  ('p167', 'table platform_rollout_log',             EXISTS (SELECT 1 FROM t WHERE relname = 'platform_rollout_log')),
  ('p167', 'function platform_rollout_apply',        EXISTS (SELECT 1 FROM f WHERE proname = 'platform_rollout_apply')),
  ('p167', 'function platform_roadmap_list',         EXISTS (SELECT 1 FROM f WHERE proname = 'platform_roadmap_list')),
  ('p183', 'rollout overview knows ui-v2:all',       EXISTS (SELECT 1 FROM f WHERE proname = 'platform_rollout_overview' AND prosrc ILIKE '%ui-v2:all%')),
  ('p184', 'email_history.delivery_status',          EXISTS (SELECT 1 FROM col WHERE table_name = 'email_history' AND column_name = 'delivery_status')),
  ('p184', 'email_history.conversation_id',          EXISTS (SELECT 1 FROM col WHERE table_name = 'email_history' AND column_name = 'conversation_id')),
  ('p184', 'inbound_emails.kind',                    EXISTS (SELECT 1 FROM col WHERE table_name = 'inbound_emails' AND column_name = 'kind')),
  ('p184', 'inbound_emails.conversation_id',         EXISTS (SELECT 1 FROM col WHERE table_name = 'inbound_emails' AND column_name = 'conversation_id')),
  ('p184', 'inbound_emails.reference_ids',           EXISTS (SELECT 1 FROM col WHERE table_name = 'inbound_emails' AND column_name = 'reference_ids')),
  ('p186', 'table inbound_email_record_links',       EXISTS (SELECT 1 FROM t WHERE relname = 'inbound_email_record_links')),
  ('p186', 'function link_inbound_email_record',     EXISTS (SELECT 1 FROM f WHERE proname = 'link_inbound_email_record')),
  ('p186', 'function suggest_inbound_email_record',  EXISTS (SELECT 1 FROM f WHERE proname = 'suggest_inbound_email_record')),
  ('p187', 'table inbound_email_attachments',        EXISTS (SELECT 1 FROM t WHERE relname = 'inbound_email_attachments')),
  ('p188', 'reserve_mail_send body is the p188 body (LF or CRLF)',  EXISTS (SELECT 1 FROM f WHERE proname = 'reserve_mail_send'  AND md5(replace(prosrc, E'\r', '')) = '0617d663987c521a4ed53f946c8d96dd')),
  ('p188', 'complete_mail_send body is the p188 body (LF or CRLF)', EXISTS (SELECT 1 FROM f WHERE proname = 'complete_mail_send' AND md5(replace(prosrc, E'\r', '')) = '23971db8ac4f648150cebf3849e90f28')),
  ('p191', 'table goods_receipts',                   EXISTS (SELECT 1 FROM t WHERE relname = 'goods_receipts')),
  ('p191', 'table goods_receipt_lines',              EXISTS (SELECT 1 FROM t WHERE relname = 'goods_receipt_lines')),
  ('p191', 'function goods_in_receive',              EXISTS (SELECT 1 FROM f WHERE proname = 'goods_in_receive')),
  ('p191', 'function void_goods_receipt',            EXISTS (SELECT 1 FROM f WHERE proname = 'void_goods_receipt')),
  ('p192', 'table material_certs',                   EXISTS (SELECT 1 FROM t WHERE relname = 'material_certs')),
  ('p192', 'function record_material_cert',          EXISTS (SELECT 1 FROM f WHERE proname = 'record_material_cert')),
  ('p193', 'function enter_supplier_bill',           EXISTS (SELECT 1 FROM f WHERE proname = 'enter_supplier_bill')),
  ('p193', 'function approve_supplier_bill',         EXISTS (SELECT 1 FROM f WHERE proname = 'approve_supplier_bill')),
  ('p193', 'function void_supplier_bill_with_credits', EXISTS (SELECT 1 FROM f WHERE proname = 'void_supplier_bill_with_credits')),
  ('p194', 'table supplier_quote_lines',             EXISTS (SELECT 1 FROM t WHERE relname = 'supplier_quote_lines')),
  ('p194', 'function record_supplier_quote',         EXISTS (SELECT 1 FROM f WHERE proname = 'record_supplier_quote')),
  ('p196', 'table filed_documents',                  EXISTS (SELECT 1 FROM t WHERE relname = 'filed_documents')),
  ('p196', 'function filed_documents_kind_allowed',  EXISTS (SELECT 1 FROM f WHERE proname = 'filed_documents_kind_allowed')),
  ('p197', 'quote_line_items.setup_hours',           EXISTS (SELECT 1 FROM col WHERE table_name = 'quote_line_items' AND column_name = 'setup_hours')),
  ('p197', 'quote_line_items.cycle_hours',           EXISTS (SELECT 1 FROM col WHERE table_name = 'quote_line_items' AND column_name = 'cycle_hours')),
  ('p198', 'function create_complaint',              EXISTS (SELECT 1 FROM f WHERE proname = 'create_complaint')),
  ('p198', 'function close_complaint',               EXISTS (SELECT 1 FROM f WHERE proname = 'close_complaint')),
  ('p199', 'email_history.sent_via',                 EXISTS (SELECT 1 FROM col WHERE table_name = 'email_history' AND column_name = 'sent_via')),
  ('p199', 'email_history.sent_from',                EXISTS (SELECT 1 FROM col WHERE table_name = 'email_history' AND column_name = 'sent_from')),
  ('p199', 'function record_company_email_provenance', EXISTS (SELECT 1 FROM f WHERE proname = 'record_company_email_provenance')),
  ('p200', 'inbound_emails.hidden_state',            EXISTS (SELECT 1 FROM col WHERE table_name = 'inbound_emails' AND column_name = 'hidden_state')),
  ('p200', 'inbound_emails.kind_auto',               EXISTS (SELECT 1 FROM col WHERE table_name = 'inbound_emails' AND column_name = 'kind_auto')),
  ('p200', 'function add_inbox_rule',                EXISTS (SELECT 1 FROM f WHERE proname = 'add_inbox_rule')),
  ('p201', 'table quote_followup_sends',             EXISTS (SELECT 1 FROM t WHERE relname = 'quote_followup_sends')),
  ('p201', 'email_schedules.after_days',             EXISTS (SELECT 1 FROM col WHERE table_name = 'email_schedules' AND column_name = 'after_days')),
  ('p201', 'function quote_followup_create_draft',   EXISTS (SELECT 1 FROM f WHERE proname = 'quote_followup_create_draft')),
  ('p201', 'email_schedules kind allows quote_followup', EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conrelid = to_regclass('public.email_schedules') AND k.contype = 'c' AND pg_get_constraintdef(k.oid) LIKE '%quote_followup%'))
)
SELECT proposal,
       CASE WHEN bool_and(ok) THEN 'installed' WHEN NOT bool_or(ok) THEN 'absent' ELSE 'PARTIAL: stop and inspect' END AS state,
       count(*) FILTER (WHERE ok) || ' of ' || count(*) AS objects_present,
       coalesce(string_agg(item, '; ' ORDER BY item) FILTER (WHERE NOT ok), '') AS missing
FROM c GROUP BY proposal ORDER BY proposal;
