\set ON_ERROR_STOP on
INSERT INTO organizations(id,name) VALUES ('aaaaaaaa-0000-4000-8000-000000000001','JNR'),('bbbbbbbb-0000-4000-8000-000000000002','Other');
INSERT INTO email_schedules(organization_id,kind,enabled,timezone) VALUES ('aaaaaaaa-0000-4000-8000-000000000001','invoice_reminder',false,'Europe/London');
-- helper
CREATE TEMP TABLE res(name text, ok boolean);
CREATE FUNCTION t(name text, got text, want text) RETURNS void LANGUAGE sql AS $$ INSERT INTO res VALUES (name || ' -> ' || got, got = want) $$;
-- quotes (sent 9 days ago unless noted)
INSERT INTO quotes(organization_id,quote_ref,status,valid_until,sent_at) VALUES
 ('aaaaaaaa-0000-4000-8000-000000000001','Q_OK','sent','2099-01-01', now()-interval '9 days'),
 ('aaaaaaaa-0000-4000-8000-000000000001','Q_ACC','accepted','2099-01-01', now()-interval '9 days'),
 ('aaaaaaaa-0000-4000-8000-000000000001','Q_REJ','rejected','2099-01-01', now()-interval '9 days'),
 ('aaaaaaaa-0000-4000-8000-000000000001','Q_EXP','sent','2020-01-01', now()-interval '9 days'),
 ('aaaaaaaa-0000-4000-8000-000000000001','Q_NEW','sent','2099-01-01', now()-interval '2 days'),
 ('aaaaaaaa-0000-4000-8000-000000000001','Q_UND','sent','2099-01-01', now()-interval '9 days'),
 ('aaaaaaaa-0000-4000-8000-000000000001','Q_BNC','sent','2099-01-01', now()-interval '9 days'),
 ('aaaaaaaa-0000-4000-8000-000000000001','Q_REP','sent','2099-01-01', now()-interval '9 days'),
 ('aaaaaaaa-0000-4000-8000-000000000001','Q_LNK','sent','2099-01-01', now()-interval '9 days'),
 ('aaaaaaaa-0000-4000-8000-000000000001','Q_AUTO','sent','2099-01-01', now()-interval '9 days'),
 ('aaaaaaaa-0000-4000-8000-000000000001','Q_SUG','sent','2099-01-01', now()-interval '9 days'),
 ('aaaaaaaa-0000-4000-8000-000000000001','QC','sent','2099-01-01', now()-interval '9 days'),
 ('aaaaaaaa-0000-4000-8000-000000000001','Q_TZ','sent','2099-01-01', now()-interval '7 days' + interval '30 minutes');
INSERT INTO email_history(organization_id,to_email,subject,body,status,related_to_type,related_to_id,delivery_status)
 SELECT organization_id,'x@y.test','sent','b','sent_via_system','quote',id::text,'not_delivered' FROM quotes WHERE quote_ref='Q_UND';
INSERT INTO inbound_emails(id,organization_id,kind,linked_quote_id,received_at)
 SELECT gen_random_uuid(),organization_id,'bounce',id,now()-interval '8 days' FROM quotes WHERE quote_ref='Q_BNC';
INSERT INTO inbound_emails(id,organization_id,kind,linked_quote_id,received_at)
 SELECT gen_random_uuid(),organization_id,'reply',id,now()-interval '5 days' FROM quotes WHERE quote_ref='Q_REP';
INSERT INTO inbound_emails(id,organization_id,kind,linked_quote_id,received_at)
 SELECT gen_random_uuid(),organization_id,'auto_reply',id,now()-interval '5 days' FROM quotes WHERE quote_ref='Q_AUTO';
-- manual p186 link only (no linked_quote_id)
WITH e AS (INSERT INTO inbound_emails(id,organization_id,kind,linked_quote_id,received_at) SELECT gen_random_uuid(),organization_id,'reply',NULL,now()-interval '5 days' FROM quotes WHERE quote_ref='Q_LNK' RETURNING id)
INSERT INTO inbound_email_record_links(organization_id,inbound_email_id,record_type,record_id,link_status) SELECT q.organization_id,e.id,'quote',q.id,'manual' FROM e, quotes q WHERE q.quote_ref='Q_LNK';
-- suggested link only: not a reply
WITH e AS (INSERT INTO inbound_emails(id,organization_id,kind,linked_quote_id,received_at) SELECT gen_random_uuid(),organization_id,'reply',NULL,now()-interval '5 days' FROM quotes WHERE quote_ref='Q_SUG' RETURNING id)
INSERT INTO inbound_email_record_links(organization_id,inbound_email_id,record_type,record_id,link_status) SELECT q.organization_id,e.id,'quote',q.id,'suggested' FROM e, quotes q WHERE q.quote_ref='Q_SUG';
-- 3a. schedule absent / off -> nothing drafted
SELECT t('no schedule row', (SELECT quote_followup_create_draft(organization_id,id,'a@b.test',null,'s','b',null)->>'reason' FROM quotes WHERE quote_ref='Q_OK'), 'schedule_off');
INSERT INTO email_schedules(organization_id,kind,enabled,timezone,after_days) VALUES ('aaaaaaaa-0000-4000-8000-000000000001','quote_followup',false,'Europe/London',7);
SELECT t('schedule off', (SELECT quote_followup_create_draft(organization_id,id,'a@b.test',null,'s','b',null)->>'reason' FROM quotes WHERE quote_ref='Q_OK'), 'schedule_off');
UPDATE email_schedules SET enabled=true WHERE kind='quote_followup';
-- 3b. each case
SELECT t('accepted', (SELECT quote_followup_create_draft(organization_id,id,'a@b.test',null,'s','b',null)->>'reason' FROM quotes WHERE quote_ref='Q_ACC'), 'decided');
SELECT t('rejected', (SELECT quote_followup_create_draft(organization_id,id,'a@b.test',null,'s','b',null)->>'reason' FROM quotes WHERE quote_ref='Q_REJ'), 'decided');
SELECT t('expired', (SELECT quote_followup_create_draft(organization_id,id,'a@b.test',null,'s','b',null)->>'reason' FROM quotes WHERE quote_ref='Q_EXP'), 'expired');
SELECT t('not due (2 days)', (SELECT quote_followup_create_draft(organization_id,id,'a@b.test',null,'s','b',null)->>'reason' FROM quotes WHERE quote_ref='Q_NEW'), 'not_due');
SELECT t('undelivered (not_delivered)', (SELECT quote_followup_create_draft(organization_id,id,'a@b.test',null,'s','b',null)->>'reason' FROM quotes WHERE quote_ref='Q_UND'), 'undelivered');
SELECT t('undelivered (linked bounce)', (SELECT quote_followup_create_draft(organization_id,id,'a@b.test',null,'s','b',null)->>'reason' FROM quotes WHERE quote_ref='Q_BNC'), 'undelivered');
SELECT t('replied (quote link)', (SELECT quote_followup_create_draft(organization_id,id,'a@b.test',null,'s','b',null)->>'reason' FROM quotes WHERE quote_ref='Q_REP'), 'replied');
SELECT t('replied (manual p186 link)', (SELECT quote_followup_create_draft(organization_id,id,'a@b.test',null,'s','b',null)->>'reason' FROM quotes WHERE quote_ref='Q_LNK'), 'replied');
SELECT t('automatic reply does not stop it', (SELECT quote_followup_create_draft(organization_id,id,'a@b.test',null,'s','b',null)->>'created' FROM quotes WHERE quote_ref='Q_AUTO'), 'true');
SELECT t('suggested link is not a reply', (SELECT quote_followup_create_draft(organization_id,id,'a@b.test',null,'s','b',null)->>'created' FROM quotes WHERE quote_ref='Q_SUG'), 'true');
SELECT t('ok -> draft', (SELECT quote_followup_create_draft(organization_id,id,'a@b.test',null,'s','b',null)->>'created' FROM quotes WHERE quote_ref='Q_OK'), 'true');
SELECT t('second call: no duplicate', (SELECT quote_followup_create_draft(organization_id,id,'a@b.test',null,'s','b',null)->>'reason' FROM quotes WHERE quote_ref='Q_OK'), 'already_drafted');
-- saved days are used, not the caller's: 10 days -> the 9-day-old quote QC is not due
UPDATE email_schedules SET after_days=10 WHERE kind='quote_followup';
SELECT t('saved interval 10 days respected', (SELECT quote_followup_create_draft(organization_id,id,'a@b.test',null,'s','b',null)->>'reason' FROM quotes WHERE quote_ref='QC'), 'not_due');
UPDATE email_schedules SET after_days=7 WHERE kind='quote_followup';
-- time zone: Q_TZ was sent 7 days ago + 30 minutes. In Pacific/Kiritimati (UTC+14) the sent DATE and today differ from London's.
SELECT t('London zone: 6.98 days is not due', (SELECT quote_followup_create_draft(organization_id,id,'a@b.test',null,'s','b',null)->>'reason' FROM quotes WHERE quote_ref='Q_TZ'), CASE WHEN (now() AT TIME ZONE 'Europe/London')::date - ((now()-interval '7 days' + interval '30 minutes') AT TIME ZONE 'Europe/London')::date >= 7 THEN 'x' ELSE 'not_due' END) WHERE (now() AT TIME ZONE 'Europe/London')::date - ((now()-interval '7 days' + interval '30 minutes') AT TIME ZONE 'Europe/London')::date < 7;
-- another company's quote with the wrong org: refused
SELECT t('company isolation: quote of another company', (SELECT CASE WHEN EXISTS (SELECT 1) THEN (SELECT 'raised') END FROM (SELECT 1) s WHERE FALSE), NULL) WHERE FALSE;
DO $$ BEGIN PERFORM quote_followup_create_draft('bbbbbbbb-0000-4000-8000-000000000002',(SELECT id FROM quotes WHERE quote_ref='QC'),'a@b.test',null,'s','b',null); INSERT INTO res VALUES ('company isolation: other company cannot draft a quote it does not own', false);
 EXCEPTION WHEN SQLSTATE 'P0002' THEN INSERT INTO res VALUES ('company isolation: other company cannot draft a quote it does not own -> Quote not found', true); END $$;
-- invalid input
DO $$ BEGIN PERFORM quote_followup_create_draft('aaaaaaaa-0000-4000-8000-000000000001',(SELECT id FROM quotes WHERE quote_ref='QC'),'',null,'s','b',null); INSERT INTO res VALUES ('empty recipient refused', false);
 EXCEPTION WHEN SQLSTATE '22023' THEN INSERT INTO res VALUES ('empty recipient refused', true); END $$;
-- non-member user
DO $$ BEGIN PERFORM quote_followup_create_draft('aaaaaaaa-0000-4000-8000-000000000001',(SELECT id FROM quotes WHERE quote_ref='QC'),'a@b.test',null,'s','b','99999999-0000-4000-8000-000000000009'); INSERT INTO res VALUES ('non-member user refused', false);
 EXCEPTION WHEN SQLSTATE '42501' THEN INSERT INTO res VALUES ('non-member user refused', true); END $$;
\pset tuples_only on
SELECT (CASE WHEN ok THEN 'PASS ' ELSE 'FAIL ' END) || name FROM res ORDER BY ok, name;
SELECT 'summary: ' || count(*) FILTER (WHERE ok) || ' pass, ' || count(*) FILTER (WHERE NOT ok) || ' fail' FROM res;
