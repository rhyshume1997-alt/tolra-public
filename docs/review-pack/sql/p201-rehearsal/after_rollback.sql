\pset tuples_only on
SELECT 'objects gone: ' || (to_regclass('public.quote_followup_sends') IS NULL AND to_regprocedure('public.quote_followup_create_draft(uuid,uuid,text,text,text,text,uuid)') IS NULL AND NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='email_schedules' AND column_name='after_days'));
SELECT 'kind check back to two kinds: ' || (SELECT bool_and(pg_get_constraintdef(oid) NOT LIKE '%quote_followup%') FROM pg_constraint WHERE conrelid='email_schedules'::regclass AND contype='c');
SELECT 'template key list restored (138 keys kept): ' || (SELECT pg_get_constraintdef(oid) NOT LIKE '%quote_followup%' AND pg_get_constraintdef(oid) LIKE '%chase_final%' FROM pg_constraint WHERE conname='email_templates_key');
SELECT 'outstanding follow-up drafts retired (none left drafted for quotes): ' || (SELECT count(*)=0 FROM email_history WHERE related_to_type='quote' AND status='drafted');
SELECT 'sent history kept: ' || (SELECT count(*) FROM email_history WHERE related_to_type='quote' AND status='sent_via_system') || ' row(s); unknown/other kept: ' || (SELECT count(*) FROM email_history WHERE status IN ('unknown','failed','copied'));
