-- Post-144 phase markers are separate from baseline markers: 145 then 146 then 147 then 148 then 149 then 150 then 151 then 152 then 153 then 154 (153 and 154: before customer portal activation only) then 156 (155 reserved, not in this candidate; 156 before the JNR SliQ import) then 157 (jobs integrity guard, with start_machine_run's first-start marker) then 158 (machine run integrity: the server's time when another operator has an open run or job time) then 159 (after 158 in the plan; nobody can replace an object in the job-drawings bucket from the browser) then 160 (after 159 in the plan; reopen_job closed to the browser; needs 113) then 163 (after 160 in the plan; the chase steps save in one call; needs 138 only) then 164 (after 163 in the plan; the platform owner's Companies screen: counts, Close and Reopen a company; needs 036 only) then 165 (after 164 in the plan; Raise an issue and the owner issues inbox; needs the platform and session helpers only) then 167 (after 165 in the plan; owner-only Roadmap and Rollouts tables and functions; needs 036 only) then 170 (after 167 in the plan; the worksheet builder's per-job custom fields: jobs.worksheet_custom and its sign-off guard; needs 045 only). Numbered cutover markers: 138, 140, 141, 143, 144.
-- Legacy AI body checks inspect preserved own-key functions after 146; the 146 marker pins every live wrapper.
-- READ ONLY. Release preflight (docs/RELEASE-CHECKLIST.md, step 2). One query, one result table of check / value /
-- expected, so it works in the Supabase SQL editor (which shows only the last statement's result). Nothing is
-- written, no setting is changed. Run it on the test project first, then on production.
WITH me AS (
  SELECT r.rolname, r.rolsuper, r.rolcreaterole FROM pg_roles r WHERE r.rolname = current_user
),
hooks AS (
  SELECT string_agg(
           CASE WHEN s.setrole = 0 THEN 'database-wide' ELSE 'role ' || s.setrole::regrole::TEXT END
           || CASE WHEN s.setdatabase = 0 THEN '' ELSE ' in ' || (SELECT datname FROM pg_database WHERE oid = s.setdatabase) END
           || ': ' || split_part(cfg, '=', 2), '; ' ORDER BY cfg) AS v
  FROM pg_db_role_setting s CROSS JOIN LATERAL unnest(s.setconfig) AS cfg
  WHERE cfg LIKE 'pgrst.db_pre_request=%'
),
pgrst_settings AS (
  SELECT string_agg(cfg, '; ' ORDER BY cfg) AS v
  FROM pg_db_role_setting s CROSS JOIN LATERAL unnest(s.setconfig) AS cfg
  WHERE cfg LIKE 'pgrst.%'
),
fn AS (
  SELECT p.proname, n.nspname, p.prosrc FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname IN ('public', 'security_audit')
),
col AS (
  SELECT table_name, column_name FROM information_schema.columns WHERE table_schema IN ('public', 'security_audit')
),
markers(migration, present) AS (
  VALUES
    ('013 activity trail',                 EXISTS (SELECT 1 FROM fn WHERE proname = 'org_activity')),
    ('014 password set-up gate',           EXISTS (SELECT 1 FROM fn WHERE proname = 'current_user_organization_id' AND (prosrc ILIKE '%must_change_password%' OR prosrc ILIKE '%_session_membership%'))),
    ('015 same-company link triggers',     EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'zz_same_org_rfq_id')),
    ('016 document line checks',           EXISTS (SELECT 1 FROM fn WHERE proname IN ('create_with_lines', 'check_priced_line') AND prosrc ILIKE '%decimal%')),
    ('017 session check + deferred links', EXISTS (SELECT 1 FROM fn WHERE proname = 'check_request_session')),
    ('018 atomic order conversion',        EXISTS (SELECT 1 FROM fn WHERE proname = 'convert_sales_order')),
    ('019 issued document history',        EXISTS (SELECT 1 FROM col WHERE table_name = 'invoices' AND column_name = 'issuer_snapshot')),
    ('020 quote lifecycle',                EXISTS (SELECT 1 FROM col WHERE table_name = 'quotes' AND column_name = 'accepted_at')),
    ('021 draft quote correction',         EXISTS (SELECT 1 FROM fn WHERE proname = 'replace_draft_quote')),
    ('022 worksheet safety',               EXISTS (SELECT 1 FROM col WHERE table_name = 'jobs' AND column_name = 'worksheet_version')),
    ('023 audit event rules',              EXISTS (SELECT 1 FROM fn WHERE proname = 'audit_event_allowed')),
    ('024 activity money redaction',       EXISTS (SELECT 1 FROM fn WHERE proname = 'redact_money')),
    ('025 job e-mail quota',               EXISTS (SELECT 1 FROM col WHERE table_name = 'email_send_ledger')),
    ('026 delivery note e-mail record',    EXISTS (SELECT 1 FROM fn WHERE proname = 'log_delivery_note_email')),
    ('027 drafts, issue, delivery',        EXISTS (SELECT 1 FROM fn WHERE proname = 'issue_invoice')),
    ('028 archive (never delete)',         EXISTS (SELECT 1 FROM fn WHERE proname = 'set_archive_state')),
    ('029 job inspection step',            EXISTS (SELECT 1 FROM col WHERE table_name = 'jobs' AND column_name = 'inspected_at')),
    ('030 totals follow VAT registration', EXISTS (SELECT 1 FROM fn WHERE proname = 'org_vat_registered')),
    ('031 inbound mail',                   EXISTS (SELECT 1 FROM fn WHERE proname = 'record_inbound_email')),
    ('032 invoice part payments',          EXISTS (SELECT 1 FROM fn WHERE proname = 'record_invoice_payment')),
    ('033 pre-launch hardening',           EXISTS (SELECT 1 FROM fn WHERE proname = 'resolve_job_email')),
    ('034 workflow day-one gaps',          EXISTS (SELECT 1 FROM fn WHERE proname = 'audit_event_allowed' AND prosrc LIKE '%''invoices'' THEN ARRAY[''admin'', ''office'']%')),
    ('035 who did what',                   EXISTS (SELECT 1 FROM fn WHERE proname = 'company_people')),
    ('036 two-level access',               EXISTS (SELECT 1 FROM fn WHERE proname = 'platform_enter_organization')),
    ('037 failed inspection and rework',   EXISTS (SELECT 1 FROM fn WHERE proname = 'open_replacement_rework')),
    ('038 booking day plan',               EXISTS (SELECT 1 FROM col WHERE table_name = 'machine_bookings' AND column_name = 'day_plan')),
    ('039 platform new company audited',   EXISTS (SELECT 1 FROM fn WHERE proname = 'platform_create_organization')),
    ('040 job photos',                     EXISTS (SELECT 1 FROM fn WHERE proname = 'finalise_job_photo')),
    ('042 internal jobs and machines',     EXISTS (SELECT 1 FROM fn WHERE proname = 'create_job')),
    ('043 sales order machines',           EXISTS (SELECT 1 FROM fn WHERE proname = 'set_job_machines')),
    ('044 machine runs',                   EXISTS (SELECT 1 FROM fn WHERE proname = 'start_machine_run')),
    ('045 job sign-off',                   EXISTS (SELECT 1 FROM fn WHERE proname = 'sign_off_job')),
    ('046 bench pause',                    EXISTS (SELECT 1 FROM fn WHERE proname = 'bench_runs_state')),
    ('049 paused-machine acknowledgement', EXISTS (SELECT 1 FROM fn WHERE proname = 'acknowledge_paused_machine')),
    ('050 attendance',                     EXISTS (SELECT 1 FROM fn WHERE proname = 'record_attendance_event') AND EXISTS (SELECT 1 FROM col WHERE table_name = 'time_settings' AND column_name = 'breaks_paid')),
    ('051 job labour',                     EXISTS (SELECT 1 FROM fn WHERE proname = 'record_labour_event') AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'zz_machine_runs_labour')),
    ('052 weekly review and approval',     EXISTS (SELECT 1 FROM fn WHERE proname = 'approve_time_week') AND EXISTS (SELECT 1 FROM fn WHERE proname = 'time_week_locked' AND prosrc LIKE '%time_week_approvals%')),
    ('058 quote to job',                   EXISTS (SELECT 1 FROM fn WHERE proname = 'accept_quote')),
    ('059 delivery note auto invoice',     EXISTS (SELECT 1 FROM fn WHERE proname = 'uninvoiced_delivery_notes')),
    ('061 auto book next free slot',       EXISTS (SELECT 1 FROM fn WHERE proname = 'machine_next_free_start')),
    ('064 booking run identity',           EXISTS (SELECT 1 FROM fn WHERE proname = 'guard_booking_run_identity') AND EXISTS (SELECT 1 FROM fn WHERE proname = 'guard_run_booking_identity')),
    ('065 admin MFA onboarding',           EXISTS (SELECT 1 FROM fn WHERE proname = 'organizations_require_admin_mfa_guard') AND EXISTS (SELECT 1 FROM col WHERE table_name = 'organization_members' AND column_name = 'mfa_enrolment_required')),
    ('066 company access',                 EXISTS (SELECT 1 FROM fn WHERE proname = 'admin_set_company_access') AND EXISTS (SELECT 1 FROM fn WHERE proname = 'my_admin_companies') AND EXISTS (SELECT 1 FROM fn WHERE proname = 'set_member_access' AND prosrc LIKE '%''last_company''%')),
    ('067 document attachments',           EXISTS (SELECT 1 FROM fn WHERE proname = 'replace_draft_invoice') AND EXISTS (SELECT 1 FROM col WHERE table_name = 'document_attachments' AND column_name = 'storage_path')),
    ('068 quote versions',                 EXISTS (SELECT 1 FROM fn WHERE proname = 'revise_quote') AND EXISTS (SELECT 1 FROM col WHERE table_name = 'quote_line_items' AND column_name = 'declined')),
    ('072 customer sign-off',              EXISTS (SELECT 1 FROM fn WHERE proname = 'sign_off_job_customer') AND EXISTS (SELECT 1 FROM col WHERE table_name = 'organization_settings' AND column_name = 'customer_signoff_enabled')),
    ('073 invoice screen',                 EXISTS (SELECT 1 FROM fn WHERE proname = 'void_invoice') AND EXISTS (SELECT 1 FROM col WHERE table_name = 'invoices' AND column_name = 'invoice_note')),
    ('074 day flags on the job sheet',     EXISTS (SELECT 1 FROM fn WHERE proname = 'set_time_day_flags') AND EXISTS (SELECT 1 FROM fn WHERE proname = 'time_week_revision' AND prosrc LIKE '%time_day_flags%')),
    ('075 site network, refused sync',     EXISTS (SELECT 1 FROM fn WHERE proname = 'report_time_sync_rejection') AND EXISTS (SELECT 1 FROM fn WHERE proname = 'add_site_network') AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'zz_attendance_events_network')),
    ('076 data import',                    EXISTS (SELECT 1 FROM fn WHERE proname = 'import_company_data') AND EXISTS (SELECT 1 FROM fn WHERE proname = 'import_undo') AND to_regclass('public.import_runs') IS NOT NULL AND EXISTS (SELECT 1 FROM fn WHERE proname = 'invoice_issue_lock' AND prosrc LIKE '%quoteflow.data_import_undo%')),
    ('077 audit hash index lookup',        EXISTS (SELECT 1 FROM fn WHERE nspname = 'security_audit' AND proname = 'set_audit_hash' AND md5(regexp_replace(prosrc, '\s', '', 'g')) = '5f4b0bcedcdf8a8c044e2e78a88a7221')),
    ('078 ip retention, CRD numbers',     EXISTS (SELECT 1 FROM fn WHERE proname = 'purge_site_network_ips') AND EXISTS (SELECT 1 FROM fn WHERE proname = 'next_doc_number' AND prosrc LIKE '%''CRD''%') AND to_regclass('public.attendance_event_network_ips') IS NOT NULL),
    -- 085 keeps 079's WHERE TRUE in the body it extends: either body means 079 is applied.,
    ('079 import under pg-safeupdate',    EXISTS (SELECT 1 FROM fn WHERE proname = 'import_company_data_run' AND md5(regexp_replace(prosrc, '\s', '', 'g')) IN ('f7c672e961be898619c046d76458680e', '0a2fec5746b0b1262cb2af6fe792bd7c'))),
    ('080 activity labels, job work',     EXISTS (SELECT 1 FROM fn WHERE proname = 'convert_sales_order' AND md5(regexp_replace(prosrc, '\s', '', 'g')) IN ('dc8165549871bd15047765ac4fba811e', '9bde44b5ddf519640f1053bcf747c26d'))
                                          AND EXISTS (SELECT 1 FROM fn WHERE nspname = 'security_audit' AND proname = 'activity_label' AND prosrc LIKE '%credit_ref%')),
    ('081 job flow and release',          EXISTS (SELECT 1 FROM fn WHERE nspname = 'public' AND proname = 'inspect_job')
                                          AND EXISTS (SELECT 1 FROM fn WHERE nspname = 'public' AND proname = 'job_release_state' AND prosrc LIKE '%job_early_release_active%')),
    ('082 traceability, records, suppliers', EXISTS (SELECT 1 FROM fn WHERE proname = 'purchase_orders_supplier_status') AND EXISTS (SELECT 1 FROM fn WHERE proname = 'job_inspections_traceability')
                                          AND EXISTS (SELECT 1 FROM col WHERE table_name = 'suppliers' AND column_name = 'supplier_status') AND EXISTS (SELECT 1 FROM col WHERE table_name = 'jobs' AND column_name = 'traceable')),
    ('083 authorised inspectors',         EXISTS (SELECT 1 FROM fn WHERE nspname = 'public' AND proname = 'set_authorised_inspector') AND to_regclass('public.inspector_authorisations') IS NOT NULL
                                          AND EXISTS (SELECT 1 FROM fn WHERE nspname = 'public' AND proname = 'inspection_pass_authorised')),
    ('084 integrations (Xero)',           EXISTS (SELECT 1 FROM fn WHERE nspname = 'public' AND proname = 'integration_claim_next') AND to_regclass('public.integration_sends') IS NOT NULL
                                          AND to_regclass('public.integration_secrets') IS NOT NULL AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'zz_integration_enqueue')),
    ('085 import: credit and delivery notes', EXISTS (SELECT 1 FROM fn WHERE nspname = 'public' AND proname = 'import_people_guard')
                                          AND EXISTS (SELECT 1 FROM col WHERE table_name = 'invoices' AND column_name = 'sent_by_name')
                                          AND EXISTS (SELECT 1 FROM fn WHERE nspname = 'public' AND proname = 'import_company_data_run' AND md5(regexp_replace(prosrc, '\s', '', 'g')) = '0a2fec5746b0b1262cb2af6fe792bd7c')),
    ('088 converted sales order guard',  EXISTS (SELECT 1 FROM fn WHERE nspname = 'public' AND proname = 'sales_orders_converted_money_guard')
                                          AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'zz_converted_order_money' AND tgrelid = 'public.sales_orders'::regclass)
                                          AND EXISTS (SELECT 1 FROM fn WHERE nspname = 'public' AND proname = 'jobs_converted_order_link_guard')
                                          AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'zz_converted_order_link' AND tgrelid = 'public.jobs'::regclass)),
    ('089 invoice receipt guard',         EXISTS (SELECT 1 FROM fn WHERE nspname = 'public' AND proname = 'invoice_receipts_guard')
                                          AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'zz_invoice_receipts' AND tgrelid = 'public.invoices'::regclass)),
    ('090 clock action in its own company', EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public.record_attendance_event_in_company(uuid,text,timestamp with time zone,text,uuid)')
                                          AND md5(regexp_replace(p.prosrc, '\s', '', 'g')) = 'b27723bfaaf334678d8d23bb1c1f0756')),
    ('091 invoice issue guard',           EXISTS (SELECT 1 FROM fn WHERE nspname = 'public' AND proname = 'invoice_issue_guard')
                                          AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'zz_invoice_via_issue' AND tgrelid = 'public.invoices'::regclass)),
    ('092 release ends job time',         EXISTS (SELECT 1 FROM col WHERE table_name = 'operator_sessions' AND column_name = 'end_reason')
                                          AND EXISTS (SELECT 1 FROM fn WHERE nspname = 'public' AND proname = 'machine_runs_labour' AND md5(regexp_replace(prosrc, '\s', '', 'g')) = '48f0b169d1beb1de9976f542ac182b3e')),
    ('093 platform owner login protected', EXISTS (SELECT 1 FROM fn WHERE nspname = 'public' AND proname = 'admin_login_is_protected')
                                          AND EXISTS (SELECT 1 FROM fn WHERE nspname = 'public' AND proname = 'admin_set_company_access' AND md5(regexp_replace(prosrc, '\s', '', 'g')) = '378818d240f26ff55595ff4168f7a40e')
                                          AND EXISTS (SELECT 1 FROM fn WHERE nspname = 'public' AND proname = 'set_member_access' AND md5(regexp_replace(prosrc, '\s', '', 'g')) = '2fc2a6a96b80cc9f7a7f8baf9b67df04')),
    ('094 activity one row per change',   EXISTS (SELECT 1 FROM fn WHERE nspname = 'public' AND proname = 'org_activity' AND md5(regexp_replace(prosrc, '\s', '', 'g')) = 'a29b5655c21474b4b40d54760de5a9c4')),
    ('095 finance check audit events',    EXISTS (SELECT 1 FROM fn WHERE nspname = 'public' AND proname = 'audit_event_allowed' AND md5(regexp_replace(prosrc, '\s', '', 'g')) = '7e8d396511ddb056daa61953bfccd12b')
                                          AND EXISTS (SELECT 1 FROM fn WHERE nspname = 'public' AND proname = 'write_audit' AND md5(regexp_replace(prosrc, '\s', '', 'g')) = 'a6531bb5559ae9936387729bb91071a0')),
    ('099 part despatch invoice quantity', EXISTS (SELECT 1 FROM col WHERE table_name = 'invoice_line_items' AND column_name = 'sales_order_line_id')
                                          AND EXISTS (SELECT 1 FROM fn WHERE nspname = 'public' AND proname = 'job_finish_draft_invoice' AND md5(regexp_replace(prosrc, '\s', '', 'g')) = '47652936f36f4372a9056b9829887bc9')
                                          AND EXISTS (SELECT 1 FROM fn WHERE nspname = 'public' AND proname = 'replace_draft_invoice' AND md5(regexp_replace(prosrc, '\s', '', 'g')) = '8e8e4cc70d1cd7ad4c3268c49e52f305')),
    ('100 customer archive',              EXISTS (SELECT 1 FROM fn WHERE nspname = 'public' AND proname = 'set_archive_state' AND md5(regexp_replace(prosrc, '\s', '', 'g')) = '0b3bc80a57f0e0e16e4f0d7f42c5eccf')),
    ('101 ai helper',                     to_regclass('public.ai_helper_requests') IS NOT NULL AND to_regclass('public.ai_helper_secrets') IS NOT NULL
                                          AND EXISTS (SELECT 1 FROM fn WHERE nspname = 'public' AND proname = 'ai_helper_reserve')),
    ('102 security guards',               EXISTS (SELECT 1 FROM fn WHERE nspname = 'public' AND proname = 'admin_may_edit_profile')
                                          AND EXISTS (SELECT 1 FROM fn WHERE nspname = 'public' AND proname = 'organization_settings_guard_nav' AND md5(regexp_replace(prosrc, '\s', '', 'g')) = '99579bb09f2fcf9458103b3128af20c8')),
    ('103 ai helper service role',        EXISTS (SELECT 1 FROM fn WHERE nspname = 'public' AND proname = 'ai_helper_settle' AND md5(regexp_replace(prosrc, '\s', '', 'g')) IN ('ca5166191666584107491f95ccce4702', '7e04d0ab645ec24dc0f0acb78c222702'))),
    ('105 invoice write-off',             EXISTS (SELECT 1 FROM fn WHERE nspname = 'public' AND proname = 'write_off_invoice' AND md5(regexp_replace(prosrc, '\s', '', 'g')) = 'c7449f4564711533d43a1aa252eddfdf')
                                          AND EXISTS (SELECT 1 FROM fn WHERE nspname = 'public' AND proname = 'reverse_write_off' AND md5(regexp_replace(prosrc, '\s', '', 'g')) = '4750ac042335694164b634edca559f23')
                                          AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'invoices_write_off_guard' AND tgrelid = 'public.invoices'::regclass)),
    ('106 email templates',               to_regclass('public.email_templates') IS NOT NULL
                                          AND EXISTS (SELECT 1 FROM col WHERE table_name = 'ai_helper_settings' AND column_name = 'finance_check_enabled')
                                          AND EXISTS (SELECT 1 FROM fn WHERE nspname = 'public' AND proname = 'ai_helper_set_finance_check')
                                          AND EXISTS (SELECT 1 FROM fn WHERE nspname = 'public' AND proname = 'reserve_company_email')),
    ('107 integrations connect',          to_regclass('public.integration_app_credentials') IS NOT NULL AND to_regclass('public.integration_connect_invites') IS NOT NULL
                                          -- 107's token functions in place and none of the functions only 151 has, OR (after 151) 107's token functions gone and all eleven functions of 151 present
                                          -- (the marker's final column below also requires marker 151 for that second case). Both families, a part of 151, or neither: not applied.
                                          AND EXISTS (SELECT 1 FROM (SELECT count(*) FILTER (WHERE t.new_only) AS n_new, count(*) AS n_all
                                                FROM (VALUES ('public.integration_invite_create(text,text,text)', TRUE), ('public.integration_invite_code_issue(text,text)', TRUE),
                                                      ('public.integration_invite_code_verify(text,text,text,text)', TRUE), ('public.integration_invite_refusal_log(text,text,text,uuid)', TRUE),
                                                      ('security_audit.integration_invite_refuse(text,text,text,uuid,uuid)', TRUE),
                                                      ('public.integration_invite_store_connection(text,uuid,uuid,text,text,text,text,text,text,timestamptz,integer)', TRUE),
                                                      ('public.integration_xero_picker_claim(text,text,integer,integer)', TRUE), ('public.integration_invite_peek(text)', FALSE),
                                                      ('public.integration_invites_open(text)', FALSE), ('public.integration_invite_revoke(uuid)', FALSE),
                                                      ('public.integration_oauth_consume_invite(text,text)', FALSE)) AS t(sig, new_only)
                                                WHERE to_regprocedure(t.sig) IS NOT NULL) c
                                                WHERE (to_regprocedure('public.integration_invite_create(text,text)') IS NOT NULL AND to_regprocedure('public.integration_invite_redeem(text,text,text)') IS NOT NULL AND c.n_new = 0)
                                                   OR (to_regprocedure('public.integration_invite_create(text,text)') IS NULL AND to_regprocedure('public.integration_invite_redeem(text,text,text)') IS NULL AND c.n_new = 7 AND c.n_all = 11))),
    ('108 email schedules',               to_regclass('public.email_schedules') IS NOT NULL AND to_regclass('public.email_schedule_runs') IS NOT NULL
                                          AND to_regclass('public.invoice_reminder_sends') IS NOT NULL AND to_regclass('public.timesheet_sends') IS NOT NULL),
    ('109 user date format',              to_regclass('public.user_preferences') IS NOT NULL
                                          AND EXISTS (SELECT 1 FROM col WHERE table_name = 'user_preferences' AND column_name = 'date_format')),
    ('110 rfq clarification in one step',  EXISTS (SELECT 1 FROM fn WHERE nspname = 'public' AND proname = 'log_rfq_clarification')),
    ('113 reopen sign-off',               to_regclass('public.reopen_requests') IS NOT NULL
                                          AND EXISTS (SELECT 1 FROM fn WHERE nspname = 'public' AND proname = 'reopen_record')
                                          AND EXISTS (SELECT 1 FROM fn WHERE nspname = 'public' AND proname = 'decide_reopen_request')),
    ('114 clock-in network lock',         to_regclass('public.clock_in_network_locks') IS NOT NULL AND to_regclass('public.clock_in_network_unverified') IS NOT NULL
                                          AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'clock_in_network_lock' AND tgrelid = to_regclass('public.attendance_events'))),
    ('115 browser error alert budget',    to_regclass('security_audit.browser_error_alerts') IS NOT NULL
                                          AND EXISTS (SELECT 1 FROM fn WHERE nspname = 'public' AND proname = 'claim_browser_error_alert')),
    ('116 overview owed snapshots',       to_regclass('public.overview_owed_snapshots') IS NOT NULL
                                          AND EXISTS (SELECT 1 FROM fn WHERE nspname = 'public' AND proname = 'capture_overview_owed')),
    ('117 job problems',                  to_regclass('public.job_problems') IS NOT NULL
                                          AND EXISTS (SELECT 1 FROM fn WHERE nspname = 'public' AND proname = 'report_job_problem')
                                          AND EXISTS (SELECT 1 FROM fn WHERE nspname = 'public' AND proname = 'resolve_job_problem')),
    ('118 job part logs',                 to_regclass('public.job_part_logs') IS NOT NULL
                                          AND EXISTS (SELECT 1 FROM fn WHERE nspname = 'public' AND proname = 'log_job_parts')
                                          AND EXISTS (SELECT 1 FROM fn WHERE nspname = 'public' AND proname = 'job_parts_done')),
    ('119 ban ends session',              EXISTS (SELECT 1 FROM fn WHERE nspname = 'public' AND proname = 'session_is_active' AND md5(regexp_replace(prosrc, '\s', '', 'g')) = 'af6457cae4d8b89cd34b5963574fbe58')
                                          AND EXISTS (SELECT 1 FROM fn WHERE nspname = 'public' AND proname = '_session_membership' AND md5(regexp_replace(prosrc, '\s', '', 'g')) IN ('dd70574344856582b9819431b45e6c5c', '4fa415c7b3222def6c37e93353e804c2'))),
    ('120 email history drafted_by lock', EXISTS (SELECT 1 FROM fn WHERE nspname = 'public' AND proname = 'email_history_drafted_by_lock' AND md5(regexp_replace(prosrc, '\s', '', 'g')) = '14f7b3e1e4488d7df58a5e72568d2e91')
                                          AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'email_history_drafted_by_lock' AND tgrelid = 'public.email_history'::regclass)),
    ('121 rls helper speed',              EXISTS (SELECT 1 FROM fn WHERE nspname = 'public' AND proname = '_session_membership' AND md5(regexp_replace(prosrc, '\s', '', 'g')) = '4fa415c7b3222def6c37e93353e804c2')),
    ('122 ai helper cap default',         EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = coalesce(to_regprocedure('public._ai_helper_status_own_key()'), to_regprocedure('public.ai_helper_status()')) AND md5(regexp_replace(p.prosrc, '\s', '', 'g')) IN ('3ef44c838451b46ea14030164d9b1384', 'a144add4b49efdc0b08fb9a3ad4657d9'))),
    ('123 quote customer po',             EXISTS (SELECT 1 FROM col WHERE table_name = 'quotes' AND column_name = 'customer_po')
                                          AND EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public.set_quote_customer_po(uuid, text)') AND md5(regexp_replace(p.prosrc, '\s', '', 'g')) = '00f8488bd689f3e473209d520218d402')),
    ('124 purchase order link',           to_regclass('public.purchase_orders') IS NOT NULL
                                          AND EXISTS (SELECT 1 FROM col WHERE table_name = 'purchase_orders' AND column_name = 'quote_id')
                                          AND EXISTS (SELECT 1 FROM col WHERE table_name = 'purchase_orders' AND column_name = 'job_id')
                                          AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'zz_same_org_job_id' AND tgrelid = to_regclass('public.purchase_orders'))
                                          AND EXISTS (SELECT 1 FROM fn WHERE nspname = 'public' AND proname = 'purchase_order_issue_lock' AND md5(regexp_replace(prosrc, '\s', '', 'g')) = '9f903e888bca6d55322cc877488c1019')),
    ('125 inbound email links',           EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public.link_inbound_email(uuid, text, uuid, text, text)') AND md5(regexp_replace(p.prosrc, '\s', '', 'g')) = '2f7a1169a7087cf17a3f872a8f08a088')
                                          AND EXISTS (SELECT 1 FROM col WHERE table_name = 'inbound_emails' AND column_name = 'link_suggestions')),
    ('126 booking time zero quote guards', EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public.delete_machine_booking(uuid)') AND md5(regexp_replace(p.prosrc, '\s', '', 'g')) = '1fee96ce68caa2bcbf89f416587e75ba')
                                          AND EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public.accept_quote(uuid, text, date, uuid[])') AND md5(regexp_replace(p.prosrc, '\s', '', 'g')) = '4f354d3878197aabe53db19807f99305')),
    ('127 mailbox read',                  EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public.mailbox_record_inbound(uuid,text,text,text,text,text,timestamp with time zone,text,text)') AND md5(regexp_replace(p.prosrc, '\s', '', 'g')) = '4a7ede00d54804941fc17a291bde6b4c')
                                          AND to_regclass('public.integration_mailbox_sync') IS NOT NULL
                                          AND EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public.mailbox_sync_claim(uuid,integer)') AND md5(regexp_replace(p.prosrc, '\s', '', 'g')) = 'a9985b00301c4579f1f6797205c21834')),
    ('128 workshop network',              to_regclass('public.clock_in_network_refusals') IS NOT NULL AND to_regprocedure('public.rename_site_network(uuid,uuid,text)') IS NOT NULL
                                           AND EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public.site_network_ip_purge(uuid,integer)') AND md5(regexp_replace(p.prosrc, '\s', '', 'g')) = '53348dc930741ac3eae1ec3258337871')),
    ('129 accountant invite',             EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'organization_invites' AND column_name = 'token_hash')
                                          AND EXISTS (SELECT 1 FROM fn WHERE nspname = 'public' AND proname = 'create_accountant_invite')
                                          AND EXISTS (SELECT 1 FROM fn WHERE nspname = 'public' AND proname = 'redeem_accountant_invite')
                                          AND EXISTS (SELECT 1 FROM fn WHERE nspname = 'public' AND proname = 'handle_new_auth_user' AND position('ACCOUNTANT_INVITE_USED' IN prosrc) > 0)),
    ('131 rls select wrap',               EXISTS (SELECT 1 FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = 'invoices' AND p.policyname = 'invoices rbac select'
                                                 AND md5(coalesce(p.qual, '') || '|' || coalesce(p.with_check, '')) = '6a18e9fed9ee8dd956c314df2b296562')),
    ('132 dashboard tile figures',        (SELECT count(*) = 6 FROM fn WHERE nspname = 'public' AND (proname, md5(regexp_replace(prosrc, '\s', '', 'g'))) IN (
                                            ('dashboard_open_quotes', 'd2c5bd23f4c46c421b989012e74c2e80'), ('dashboard_quotes_sent', '308be040514eab13aca8cf86dd7f2c63'),
                                            ('dashboard_quotes_won', 'd2ca2c957383ede97833c95b84b0f8fa'), ('dashboard_quote_outcomes', '774a67cfe0e7fd2f013f7fd3abcc7dad'),
                                            ('dashboard_rfqs_to_quote', 'feb2db260235700a2166bb4c1a550467'), ('dashboard_money_owed', '214295752bb751f03a74c767b090e8c0')))),
    ('133 ai helper pre enable',          EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = coalesce(to_regprocedure('public._ai_helper_reserve_own_key(text,integer,text,integer)'), to_regprocedure('public.ai_helper_reserve(text,integer,text,integer)')) AND md5(regexp_replace(p.prosrc, '\s', '', 'g')) = '972540e833a42bbb35ac5b670c56daa8')
                                          AND EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public.ai_helper_settle(uuid,text,text,integer,text,jsonb)') AND md5(regexp_replace(p.prosrc, '\s', '', 'g')) = '7e04d0ab645ec24dc0f0acb78c222702')
                                          AND EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public.ai_helper_purge_requests(integer)') AND md5(regexp_replace(p.prosrc, '\s', '', 'g')) = 'c4b0d7f39cec1f23c6bd1d5e31e59fa9')),
    ('134 ai assistant',                  EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = coalesce(to_regprocedure('public._ai_helper_reserve_assistant_own_key(integer,text,integer)'), to_regprocedure('public.ai_helper_reserve_assistant(integer,text,integer)')) AND md5(regexp_replace(p.prosrc, '\s', '', 'g')) = 'f3e880f36702f8a1d358a4da194f7b5a')
                                          AND EXISTS (SELECT 1 FROM col WHERE table_name = 'ai_helper_settings' AND column_name = 'assistant_enabled')
                                          AND to_regprocedure('public.ai_helper_set_assistant(boolean)') IS NOT NULL),
    ('135 job spec customer po',         EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public.convert_sales_order(uuid)') AND md5(regexp_replace(p.prosrc, '\s', '', 'g')) = '9bde44b5ddf519640f1053bcf747c26d')),
    ('136 recent second step',            EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public.organization_members_recent_second_step()') AND md5(regexp_replace(p.prosrc, '\s', '', 'g')) = '2af8bea37c6c34ccaffb8188a199054c')
                                          AND EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = 'public.organization_members'::regclass AND t.tgname = 'organization_members_recent_second_step' AND t.tgenabled = 'O')),
    ('137 password change ticket',        EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public.auth_users_password_change_ticket()') AND md5(regexp_replace(p.prosrc, '\s', '', 'g')) = '5fa1d17f4950cdf4e41c8a6fea67b2c5')
                                          AND EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public.issue_password_change_ticket(uuid,text)') AND md5(regexp_replace(p.prosrc, '\s', '', 'g')) = 'a2936196b138dd7dee76db6be3b8ed82')
                                          AND EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public.revoke_password_change_ticket(uuid)') AND md5(regexp_replace(p.prosrc, '\s', '', 'g')) = '42f77209ec079fa354f54ef78784a4b4')
                                          AND EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = 'auth.users'::regclass AND t.tgname = 'password_change_ticket' AND t.tgenabled = 'O'
                                                      AND t.tgfoid = to_regprocedure('public.auth_users_password_change_ticket()') AND t.tgtype = 19)),
    ('138 chase steps',                  to_regclass('public.chase_steps') IS NOT NULL AND to_regclass('public.chase_pauses') IS NOT NULL AND to_regclass('public.chase_sends') IS NOT NULL
                                          AND EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public.chase_create_draft(uuid,uuid,uuid,text,text,text,text,uuid)') AND md5(regexp_replace(p.prosrc, '\s', '', 'g')) = '5452f25d1f364e3915e01db2cfed2fee')
                                          AND EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public.chase_record_sent(uuid,uuid,uuid,uuid)') AND md5(regexp_replace(p.prosrc, '\s', '', 'g')) = '213c534d5aeb25f0d14f9070396faf76')
                                          AND EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public.mark_payment_claimed(uuid,text,text,text)') AND md5(regexp_replace(p.prosrc, '\s', '', 'g')) = '1ee5cb529645fd03263bd9e481864b1d')
                                          AND EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public.resolve_payment_claim(uuid,text)') AND md5(regexp_replace(p.prosrc, '\s', '', 'g')) = 'd3cbee1ab48f8e29d20fe23f8d8603fd')
                                          AND EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public.invoice_issue_lock()') AND md5(regexp_replace(p.prosrc, '\s', '', 'g')) = 'aa8c9f3ae3035d0ed566723a28edd827')),
    ('140 import source ref',            (SELECT count(*) FROM col WHERE table_name IN ('invoices', 'quotes', 'purchase_orders', 'jobs', 'sales_orders') AND column_name = 'source_ref') = 5
                                          AND EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public.source_ref_import_only()') AND md5(regexp_replace(p.prosrc, '\s', '', 'g')) = '169cd2798340f7ba1d43b8b85e3be923')),
    ('141 opening wip',                   to_regclass('public.opening_wip') IS NOT NULL
                                          AND EXISTS (SELECT 1 FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = 'opening_wip' AND p.policyname = 'opening_wip rbac select'
                                                 AND md5(coalesce(p.qual, '') || '|' || coalesce(p.with_check, '')) = '6a18e9fed9ee8dd956c314df2b296562')),
    ('143 costing rates',                 to_regclass('public.costing_materials') IS NOT NULL AND to_regclass('public.costing_machines') IS NOT NULL
                                          AND to_regclass('public.costing_defaults') IS NOT NULL
                                          AND EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public.costing_rates_stamp()') AND md5(regexp_replace(p.prosrc, '\s', '', 'g')) = '7e262df9f33ad0ece30d5ac7122995f3')
                                          AND EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public.save_costing_settings_atomic(uuid,jsonb,jsonb)') AND md5(regexp_replace(p.prosrc, '\s', '', 'g')) = '2c779bca11212d8bf660c4526719c919')),
    ('144 accounting connections', to_regprocedure('public.accounting_cloud_connections_ready()') IS NOT NULL)
),
proposal_files(file, disposition) AS (
  VALUES
    ('supabase/proposals/n5_company_setup.sql', 'post-144 release 145; apply only after 144'),
    ('supabase/proposals/n2_tolra_provided_ai.sql', 'post-144 release 146; apply only after 145'),
    ('supabase/proposals/c17_job_delivery_note.sql', 'post-144 release 147; apply only after 146'),
    ('supabase/proposals/p148_job_profitability_actuals.sql', 'post-144 release 148; apply only after 147 (reads only 143''s rates)'),
    ('supabase/proposals/x149_xero_launch_hold.sql', 'post-144 release 149; apply only after 147'),
    ('supabase/proposals/a150_ai_cap_key_off.sql', 'post-144 release 150; apply only after 149'),
    ('supabase/proposals/p151_xero_invite_hardening.sql', 'post-144 release 151; apply only after 150 (replaces 107''s token invite functions; no 107 token link survives)'),
    ('supabase/proposals/p152_sliq_import_route.sql', 'post-144 release 152; apply only after 151 (SliQ go-live import route over 076/085; an addition to 138..151)'),
    ('supabase/proposals/p153_document_customer_link.sql', 'post-144 release 153; apply only after 152; required before customer portal activation, not for JNR core go-live (jobs and quotes linked to the customer by ID in a side table; backfill unverified; portal switch off; no issued-document guard changed)'),
    ('supabase/proposals/p154_customer_portal_signin.sql', 'post-144 release 154; apply only after 153; required before customer portal activation, not for JNR core go-live (customer portal sign-in: e-mailed link and code, sessions, read-only verified quotes and jobs; portal OFF refuses every customer call)'),
    ('supabase/proposals/p156_invoice_ref_case.sql', 'post-144 release 156; after 154 in the plan (its guard needs 152 and 078); apply before the JNR SliQ import (one invoice number per company whatever its capital letters; refuses while case-variant invoice numbers exist: row 59)'),
    ('supabase/proposals/p157_jobs_integrity_guard.sql', 'post-144 release 157; after 156 in the plan (its guard needs the job locks of 022, 034, 035, 037, 044/061, 081, 083 and 113 only); a recorded job start is kept and the first start is set only by Play, the bench Start or Finish (start_machine_run re-created, 049''s body plus two statements), a job cannot be created with a start or finish time, a finish is set only by Finish, a workshop-only user cannot change a job''s customer or number or withdraw a passed inspection (row 60)'),
    ('supabase/proposals/p158_machine_run_integrity.sql', 'post-144 release 158; after 157 in the plan (its guard needs 044, 051 and 061); replaces pause_machine_run and finish_job so another operator''s open run or job time makes the effective time the server''s (row 61)'),
    ('supabase/proposals/p159_drawings_update_roles.sql', 'post-144 release 159; after 158 in the plan (its guard needs release 131''s text of one storage policy, not 156, 157 or 158); refuses every browser role the update of an object in job-drawings (audit finding ST1); apply with the JNR go-live releases; row 62'),
    ('supabase/proposals/p160_legacy_reopen_revoke.sql', 'post-144 release 160; after 159 in the plan (its guard needs 113 and 081''s reopen_job body, not 156, 157, 158 or 159); revokes browser EXECUTE on public.reopen_job(uuid,text) so a Complete job can only be reopened through 113''s request and sign-off (defect J1); service_role and every other grant unchanged; row 63'),
    ('supabase/proposals/p163_chase_steps_atomic.sql', 'post-144 release 163; after 160 in the plan (its guard needs release 138 and the access helpers only, nothing from 162); adds public.save_chase_steps_atomic, which the chase steps screen already calls; invoker, admin and office of own company only'),
    ('supabase/proposals/p164_platform_companies.sql', 'post-144 release 164; after 163 in the plan (its guard needs release 036 only, nothing from 156 to 163); adds public.platform_company_overview and public.platform_set_organization_status for the platform owner''s Companies screen: counts per company, and Close or Reopen a company; nothing is deleted'),
    ('supabase/proposals/p165_owner_issues.sql', 'post-144 release 165; after 164 in the plan; adds public.issues, public.issue_owner_notes, raise_issue, platform_list_issues and platform_update_issue; off by default (company marker issues:on for raising, server flag OWNER_ISSUES_ENABLED for the owner inbox); row 66'),
    ('supabase/proposals/p167_roadmap_rollouts.sql', 'post-144 release 167; after 165 in the plan (its guard needs the platform owner helpers of migration 036 only); adds two tables and seven functions for the owner-only Roadmap and Rollouts screens; nothing is switched on and no company setting or row is touched'),
    ('supabase/proposals/p171_drawing_registration.sql', 'CR-002 proposed release 171, after 170; verified quoteflow-prod pre-upload cutover 2026-10-14T11:19:53Z recorded; see drawing_registration_171.sql for the installed policy and cutoff'),
    ('supabase/proposals/p170_worksheet_custom.sql', 'post-144 release 170; after 167 in the plan (its guard needs migration 045''s job_signoffs and jobs.worksheet_version only); adds jobs.worksheet_custom (jsonb, default {}) and a guard that refuses a browser session changing it once the job''s current revision is signed off; no existing column or row is touched'),
    ('supabase/proposals/builder2_chase_settings_atomic.sql', 'reviewed original of the function released as numbered phase 163 (canonical source now supabase/proposals/p163_chase_steps_atomic.sql, same function text); not applied directly on production; this file stays and its own test reads it'),
    ('supabase/proposals/p162_ai_allowance.sql', 'number 162 allocated, not yet a numbered phase; requires 150; release 161 belongs to PR #536; needs Rhys''s order decision before any apply'),
    ('supabase/proposals/ai_helper_reserve_local.sql', 'Optional local AI proposal. Requires migration 134. Releases 146 and 162 are optional. Reserves zero pence and preserves company feature switches, request limits and auditing. Excluded from automatic deployment.'),
    ('supabase/proposals/builder2_costing_settings_atomic.sql', 'superseded: the hardened function ships inside numbered release 143 (after 141, before 144); this original proposal is never applied'),
    ('supabase/proposals/p172_pricing_costing_settings.sql', 'proposed release 172 (Pricing and profit stage A1, Costing settings for one designated admin); not yet a numbered phase; scratch-rehearsed only; not applied anywhere hosted'),
    ('supabase/proposals/p172_pricing_costing_settings.rollback.sql', 'rollback only for p172; never forward release input'),
    ('supabase/proposals/p176_pricing_supplier_customer_rates.sql', 'proposed release 176 (Pricing and profit stage A2, supplier bought-in and customer markup rates for the one designated viewer); requires p172; not yet a numbered phase; scratch-rehearsed only; not applied anywhere hosted'),
    ('supabase/proposals/p176_pricing_supplier_customer_rates.rollback.sql', 'rollback only for p176; never forward release input'),
    ('supabase/proposals/builder2_atomic_settings.rollback.sql', 'rollback only; never forward release input'),
    ('supabase/proposals/p175_iso_editable_documents.sql', 'proposed release 175 (editable ISO documents, module 9); not yet a numbered phase; scratch-rehearsed only; not applied anywhere hosted'),
    ('supabase/proposals/p175_iso_editable_documents.rollback.sql', 'rollback only for p175; never forward release input'),
    ('supabase/proposals/p177_outsourced_jobs.sql', 'proposed release 177 (outsourced jobs, module 2); not yet a numbered phase; scratch-rehearsed only; not applied anywhere hosted'),
    ('supabase/proposals/p177_outsourced_jobs.rollback.sql', 'rollback only for p177; never forward release input'),
    ('supabase/proposals/p178_pricing_costs_support_read_fix.sql', 'proposed release 178 (p172 select policy gains the NOT-support condition); not yet a numbered phase; scratch-rehearsed only; not applied anywhere hosted'),
    ('supabase/proposals/p178_pricing_costs_support_read_fix.rollback.sql', 'rollback only for p178; never forward release input'),
    ('supabase/proposals/p183_rollouts_new_design.sql', 'proposed release 183 (Rollouts: New design (all screens) switch ui-v2:all manages ui-v2:off opt-out for default-ON UI v2; two 167 function bodies); requires 167; not yet a numbered phase; not applied anywhere hosted'),
    ('supabase/proposals/p183_rollouts_new_design.rollback.sql', 'rollback only for p183; never forward release input'),
    ('supabase/proposals/p182_iso_documents_switch_in_sql.sql', 'proposed release 182 (iso-templates:on switch enforced in iso_document_caller); not yet a numbered phase; scratch-rehearsed only; not applied anywhere hosted'),
    ('supabase/proposals/p182_iso_documents_switch_in_sql.rollback.sql', 'rollback only for p182; never forward release input'),
    ('supabase/proposals/p197_quote_line_costing_hours.sql', 'proposed release 197 (costing hours on quote lines; book-from-costing:on switch in the app); requires 068 and 123; not yet a numbered phase; not yet rehearsed; not applied anywhere hosted'),
    ('supabase/proposals/p197_quote_line_costing_hours.rollback.sql', 'rollback only for p197; never forward release input'),
    ('supabase/proposals/p180_outsourced_jobs_switch_in_sql.sql', 'proposed release 180 (outsourced jobs company switch enforced in SQL; receive_back_job stays ungated); requires p177; not yet a numbered phase; scratch-rehearsed only; not applied anywhere hosted'),
    ('supabase/proposals/p180_outsourced_jobs_switch_in_sql.rollback.sql', 'rollback only for p180; never forward release input'),
    ('supabase/proposals/p187_inbound_email_attachments.sql', 'proposed release 187 (inbound e-mail attachments kept in Tolra; no company switch); requires 015 and 031 (independent of p184); not yet a numbered phase; not yet rehearsed; not applied anywhere hosted'),
    ('supabase/proposals/p187_inbound_email_attachments.rollback.sql', 'rollback only for p187; never forward release input'),
    ('supabase/proposals/p179_pricing_costs_switch_in_sql.sql', 'proposed release 179 (pricing-costs:on switch enforced in the two caller functions); not yet a numbered phase; scratch-rehearsed only; not applied anywhere hosted'),
    ('supabase/proposals/p179_pricing_costs_switch_in_sql.rollback.sql', 'rollback only for p179; never forward release input'),
    ('supabase/proposals/p188_office_mail_reply.sql', 'proposed release 188 (office may reply to and forward a stored inbox e-mail; new e-mails stay admin only; office only with inbox-flow:on); requires 031, 033 and p184 (p184 first; p188 does not need p183); not yet a numbered phase; not yet rehearsed; not applied anywhere hosted'),
    ('supabase/proposals/p188_office_mail_reply.rollback.sql', 'rollback only for p188; never forward release input'),
    ('supabase/proposals/p181_iso_documents_support_read_fix.sql', 'proposed release 181 (p175 select policy gains the NOT-support condition); not yet a numbered phase; scratch-rehearsed only; not applied anywhere hosted'),
    ('supabase/proposals/p181_iso_documents_support_read_fix.rollback.sql', 'rollback only for p181; never forward release input'),
    ('supabase/proposals/p184_inbox_threading.sql', 'proposed release 184 (inbox threading and triage, inbox-flow:on); requires 031, 106, 125 and 127, plus the 033/035/036 helpers and 084/107 its guard checks (apply before p186 and p188); not yet a numbered phase; not yet rehearsed; not applied anywhere hosted'),
    ('supabase/proposals/p184_inbox_threading.rollback.sql', 'rollback only for p184; never forward release input; refuses while p186 or p188 is installed'),
    ('supabase/proposals/p186_inbound_email_record_links.sql', 'proposed release 186 (an inbound e-mail linked to any record, inbox-flow:on); requires 031, 125 and p184; not yet a numbered phase; not yet rehearsed; not applied anywhere hosted'),
    ('supabase/proposals/p186_inbound_email_record_links.rollback.sql', 'rollback only for p186; never forward release input'),
    ('supabase/proposals/p198_complaints.sql', 'proposed release 198 (customer complaints and returns, complaints:on); requires 031, 033/035/036 helpers, 034, 067 and 117 (not p196); not yet a numbered phase; not yet rehearsed; not applied anywhere hosted'),
    ('supabase/proposals/p198_complaints.rollback.sql', 'rollback only for p198; never forward release input'),
    ('supabase/proposals/p199_email_send_provenance.sql', 'proposed release 199 (e-mail send provenance: sent_via and sent_from on email_history); requires 106; not applied anywhere hosted'),
    ('supabase/proposals/p199_email_send_provenance.rollback.sql', 'rollback only for p199; never forward release input'),
    ('supabase/proposals/p200_business_inbox.sql', 'proposed release 200 (Business Inbox: hide, restore, reclassify and company rules, Tolra-side only); requires p184; not applied anywhere hosted'),
    ('supabase/proposals/p200_business_inbox.rollback.sql', 'rollback only for p200; never forward release input'),
    ('supabase/proposals/p201_quote_followup.sql', 'proposed release 201 (quote follow-up schedule, drafts only); requires 106, 108 and 138; not applied anywhere hosted'),
    ('supabase/proposals/p201_quote_followup.rollback.sql', 'rollback only for p201; never forward release input'),
    ('supabase/proposals/p202_join_duplicate_customer.sql', 'proposed release 202 (join two saved customers of the same name; one line added to customers_in_use_guard); requires 033/035/036, 073, 082, 100 and 138; not yet a numbered phase; not yet rehearsed; not applied anywhere hosted'),
    ('supabase/proposals/p202_join_duplicate_customer.rollback.sql', 'rollback only for p202; never forward release input'),
    ('supabase/proposals/p203_unlink_inbound_email.sql', 'proposed release 203 (unlink an inbox e-mail from a quote or purchase order); requires 125; not yet a numbered phase; not yet rehearsed; not applied anywhere hosted'),
    ('supabase/proposals/p203_unlink_inbound_email.rollback.sql', 'rollback only for p203; never forward release input'),
    ('supabase/proposals/p207_invoice_overpayment.sql', 'proposed release 207 (a payment above what an invoice owes, the extra kept as customer credit); requires 032, 034 and 089; not a numbered phase; not applied anywhere hosted'),
    ('supabase/proposals/p207_invoice_overpayment.rollback.sql', 'rollback only for p207; never forward release input'),
    ('supabase/proposals/p191_goods_in.sql', 'proposed release 191 (Track F goods in); requires 033/035/036/067 and purchase_order_lines (apply before p193); not yet a numbered phase; not yet rehearsed; not applied anywhere hosted'),
    ('supabase/proposals/p191_goods_in.rollback.sql', 'rollback only for p191; never forward release input; refuses while p193 is installed or any goods receipt exists'),
    ('supabase/proposals/p196_filed_documents.sql', 'proposed release 196 (Track F filed documents); requires 033/035/036 helpers and purchase_orders/suppliers (apply before p193 and p194); not yet a numbered phase; not yet rehearsed; not applied anywhere hosted'),
    ('supabase/proposals/p196_filed_documents.rollback.sql', 'rollback only for p196; never forward release input; refuses while p193 or p194 references filed_documents'),
    ('supabase/proposals/p192_material_certs.sql', 'proposed release 192 (Track F material certs); requires 033/035/036/067 and purchase_order_lines (independent of p191/p196); not yet a numbered phase; not yet rehearsed; not applied anywhere hosted'),
    ('supabase/proposals/p192_material_certs.rollback.sql', 'rollback only for p192; never forward release input'),
    ('supabase/proposals/p193_supplier_bills.sql', 'proposed release 193 (Track F supplier bills); requires p191 and p196; not yet a numbered phase; not yet rehearsed; not applied anywhere hosted'),
    ('supabase/proposals/p193_supplier_bills.rollback.sql', 'rollback only for p193; never forward release input'),
    ('supabase/proposals/p194_supplier_quotes.sql', 'proposed release 194 (Track F supplier quotes); requires p196; not yet a numbered phase; not yet rehearsed; not applied anywhere hosted'),
    ('supabase/proposals/p194_supplier_quotes.rollback.sql', 'rollback only for p194; never forward release input'),
    ('supabase/proposals/p174_create_idempotency.sql', 'CR-010/011/012/013/020 proposed release 174 (renumbered from 173 to avoid collision with #667; forward-only creation idempotency for quotes, invoices, sales orders, purchase orders, and jobs); release/rollback/verify shipped; pending review before apply')
),
post_release_markers(label, present) AS (
  VALUES
    ('post-144 marker 145 company_setup', coalesce((to_regclass('public.company_setup_progress') IS NOT NULL
      AND EXISTS (SELECT 1 FROM pg_class WHERE oid = to_regclass('public.company_setup_progress') AND relrowsecurity)
      AND NOT has_table_privilege('anon', to_regclass('public.company_setup_progress'), 'SELECT')
      AND NOT has_table_privilege('authenticated', to_regclass('public.company_setup_progress'), 'DELETE')
      AND (SELECT count(*) = 3 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'company_setup_progress')
      AND NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'company_setup_progress'
        AND (roles <> ARRAY['authenticated']::name[] OR cmd NOT IN ('SELECT','INSERT','UPDATE')
          OR (cmd IN ('SELECT','UPDATE') AND (qual IS NULL OR qual NOT LIKE '%current_user_organization_id%' OR qual NOT LIKE '%has_org_role%' OR qual NOT LIKE '%my_session%' OR qual NOT LIKE '%support%' OR qual LIKE '%_session_membership%' OR qual ~ '\mOR\M'))
          OR (cmd IN ('INSERT','UPDATE') AND (with_check IS NULL OR with_check NOT LIKE '%current_user_organization_id%' OR with_check NOT LIKE '%has_org_role%' OR with_check NOT LIKE '%my_session%' OR with_check NOT LIKE '%support%' OR with_check LIKE '%_session_membership%' OR with_check ~ '\mOR\M'))))
      AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = to_regclass('public.company_setup_progress') AND tgname = 'support_read_only' AND tgenabled = 'O' AND tgfoid = to_regprocedure('public.support_readonly_guard()'))), FALSE)),
    ('post-144 marker 146 tolra_provided_ai', coalesce((to_regclass('public.ai_helper_tolra_control') IS NOT NULL AND to_regclass('public.ai_helper_tolra_companies') IS NOT NULL
      AND (SELECT count(*) = 2 AND bool_and(relrowsecurity) FROM pg_class WHERE oid IN (to_regclass('public.ai_helper_tolra_control'),to_regclass('public.ai_helper_tolra_companies')))
      AND NOT has_table_privilege('authenticated', to_regclass('public.ai_helper_tolra_control'), 'SELECT,INSERT,UPDATE,DELETE')
      AND NOT has_table_privilege('authenticated', to_regclass('public.ai_helper_tolra_companies'), 'SELECT,INSERT,UPDATE,DELETE')
      AND NOT EXISTS (SELECT 1 FROM (VALUES
        ('public._ai_helper_reserve_tolra(text,integer,text,integer)','e42be8232233f31b44d901786f4c5df9',true),
        ('public.ai_helper_reserve(text,integer,text,integer)','9c5edca01d9bed8602b6186dfffa278b',true),
        ('public.ai_helper_reserve_assistant(integer,text,integer)','9d2ef791742a5b67a02277ea04bb08e3',true),
        ('public.ai_helper_status()','f80ce4b2f7b6f5ea0d2ad319babb3763',true),
        ('public.ai_helper_set_tolra_mode(boolean)','68b7b123410985eff9a27da9859e13f6',true),
        ('public.ai_helper_tolra_key(uuid,uuid)','bbc46281879b7774a75965e1e63a9791',true),
        ('public.ai_helper_tolra_owner_status()','92b836d4d9b1b129654284a6c586859b',true),
        ('public.ai_helper_tolra_configure(boolean,text,uuid)','a100254532a8b9635e0b2b0952801b60',true),
        ('public.ai_helper_tolra_caps()','9739a998b7ff205d129ff5a309ddda18',true),
        ('public.ai_helper_tolra_set_cap(uuid,integer,uuid)','d3aa64310bd74d79e6bf85317f663710',true)
      ) expected(signature, body, definer)
        LEFT JOIN pg_proc p ON p.oid = to_regprocedure(expected.signature)
        WHERE p.oid IS NULL OR (md5(regexp_replace(p.prosrc, '\s', '', 'g')) <> expected.body AND NOT ((expected.signature, md5(regexp_replace(p.prosrc, '\s', '', 'g'))) IN (('public.ai_helper_tolra_configure(boolean,text,uuid)', '9bdcf4abcf7549ff2e0240f7609502cd'), ('public.ai_helper_reserve(text,integer,text,integer)', '48b3f8302686bc6310402b117ea09ad5'), ('public.ai_helper_reserve_assistant(integer,text,integer)', '3c415227fefdeda349442ff870a88e64')))) OR p.prosecdef <> expected.definer OR p.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog, public'])
      AND EXISTS (SELECT 1 FROM pg_proc WHERE oid = to_regprocedure('public._ai_helper_reserve_own_key(text,integer,text,integer)') AND md5(regexp_replace(prosrc,'\s','','g')) = '972540e833a42bbb35ac5b670c56daa8')
      AND EXISTS (SELECT 1 FROM pg_proc WHERE oid = to_regprocedure('public._ai_helper_reserve_assistant_own_key(integer,text,integer)') AND md5(regexp_replace(prosrc,'\s','','g')) = 'f3e880f36702f8a1d358a4da194f7b5a')
      AND EXISTS (SELECT 1 FROM pg_proc WHERE oid = to_regprocedure('public._ai_helper_status_own_key()') AND md5(regexp_replace(prosrc,'\s','','g')) IN ('3ef44c838451b46ea14030164d9b1384', 'a144add4b49efdc0b08fb9a3ad4657d9'))
      AND NOT has_function_privilege('authenticated', to_regprocedure('public.ai_helper_tolra_set_cap(uuid,integer,uuid)'), 'EXECUTE')
      AND has_function_privilege('service_role', to_regprocedure('public.ai_helper_tolra_set_cap(uuid,integer,uuid)'), 'EXECUTE')), FALSE)),
    ('post-144 marker 147 job_delivery_note', coalesce((EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'delivery_notes' AND column_name = 'request_id')
      AND EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'delivery_notes_org_request_uniq')
      AND EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public.create_job_delivery_note(uuid,uuid,uuid,date,date,text,text,jsonb)')
                  AND md5(regexp_replace(p.prosrc, '\s', '', 'g')) = '0eff98a39b4b111651ca81b1876ae21f' AND p.prosecdef AND p.proconfig = ARRAY['search_path=pg_catalog, public'])
      AND EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public.delivery_notes_request_guard()') AND md5(regexp_replace(p.prosrc, '\s', '', 'g')) = '3f0446deb43e1e7eb177aceef58c69e0')
      AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.delivery_notes'::regclass AND tgname = 'delivery_notes_request_guard' AND tgenabled = 'O')
      AND EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public.delivery_notes_numbering_guard()') AND md5(regexp_replace(p.prosrc, '\s', '', 'g')) = '61619d558fad51f5689048011f90dd19' AND p.prosecdef)
      AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.delivery_notes'::regclass AND tgname = 'delivery_notes_numbering_guard' AND tgenabled = 'O')
      AND coalesce((SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.dln_numbering_pending')), FALSE)
      AND NOT has_table_privilege('authenticated', to_regclass('public.dln_numbering_pending'), 'SELECT,INSERT,UPDATE,DELETE')
      AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.delivery_notes'::regclass AND tgname = 'delivery_notes_release_gate' AND tgenabled = 'O')
      AND NOT has_function_privilege('anon', to_regprocedure('public.create_job_delivery_note(uuid,uuid,uuid,date,date,text,text,jsonb)'), 'EXECUTE')), FALSE)),
    ('post-144 marker 148 job_profitability_actuals', coalesce(((SELECT count(*) = 4 FROM pg_class WHERE relrowsecurity AND oid IN (to_regclass('public.job_costing_settings'),
             to_regclass('public.job_costing_machine_links'), to_regclass('public.job_cost_declarations'), to_regclass('public.job_cost_snapshots')))
      AND NOT has_table_privilege('authenticated', to_regclass('public.job_cost_snapshots'), 'INSERT,UPDATE,DELETE')
      AND to_regclass('public.job_machine_cost_rates') IS NULL AND to_regclass('public.job_costing_rate_history') IS NULL
      AND (SELECT count(*) = 6 FROM pg_proc p WHERE p.prosecdef AND p.proconfig = ARRAY['search_path=pg_catalog, public'] AND p.oid IN (to_regprocedure('public.job_cost_figures(uuid,uuid,jsonb)'),
             to_regprocedure('public.job_cost_rates(uuid)'), to_regprocedure('public.job_cost_take_snapshot(uuid,uuid,text)'), to_regprocedure('public.job_cost_snapshot_on_close()'),
             to_regprocedure('public.job_profitability_actual_inputs(uuid)'), to_regprocedure('public.set_job_costing_enabled(uuid,integer,boolean)'))
           AND md5(regexp_replace(p.prosrc, '\s', '', 'g')) IN ('c4e45bd28ccd5d5c9a9d691ec552fefc','c98f3e9d11e056a5bd83058f16fa36f4','4b00c032583a02d3c353561f03403ba3','bdeed22a214965caf88909bddbf31a42','8e5d7b65d788791ec9e6f298b084e595','3519a71abd8691238c3815d93e8c51bd'))
      AND (SELECT count(*) = 2 FROM pg_trigger WHERE tgname = 'zz_job_cost_snapshot' AND tgenabled = 'O' AND tginitdeferred AND tgrelid IN ('public.jobs'::regclass, 'public.invoices'::regclass))
      AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = to_regclass('public.job_cost_snapshots') AND tgname = 'job_cost_snapshot_frozen' AND tgenabled = 'O')), FALSE)),
    ('post-144 marker 149 xero_launch_hold', coalesce((coalesce((SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.xero_transfer_hold')), FALSE)
      AND NOT has_table_privilege('authenticated', to_regclass('public.xero_transfer_hold'), 'SELECT,INSERT,UPDATE,DELETE')
      AND NOT has_table_privilege('service_role', to_regclass('public.xero_transfer_hold'), 'SELECT,INSERT,UPDATE,DELETE')
      AND coalesce((SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.xero_send_release')), FALSE)
      AND NOT has_table_privilege('authenticated', to_regclass('public.xero_send_release'), 'SELECT,INSERT,UPDATE,DELETE')
      AND NOT has_table_privilege('service_role', to_regclass('public.xero_send_release'), 'SELECT,INSERT,UPDATE,DELETE')
      AND (SELECT count(*) = 11 FROM pg_proc p WHERE p.oid IN (to_regprocedure('public.integration_claim_next(uuid,text,integer,text,uuid)'), to_regprocedure('public.integration_retry_send(uuid)'), to_regprocedure('public.integration_xero_transfer_enabled(uuid)'), to_regprocedure('public.integration_xero_enabled_orgs()'), to_regprocedure('public.integration_xero_launch_status()'), to_regprocedure('public.integration_xero_set_transfers(boolean)'), to_regprocedure('public.integration_xero_connection_reset()'), to_regprocedure('public.integration_xero_held_sends()'), to_regprocedure('public.integration_xero_approve_held(uuid[])'), to_regprocedure('public.integration_xero_send_queued()'), to_regprocedure('public.integration_xero_send_released(uuid,uuid)'))
           AND md5(regexp_replace(p.prosrc, '\s', '', 'g')) IN ('0e9eff4841aae59b2fce206cf498030e','3c4665d7f33d8b2b9c946ab1ebab0958','5522484bf0b08beb6da75aade2083106','57e9d29bf39d82eb2138abf02da84290','c2739b09eb75c5afc20f4ba3db07c758','c3d2ca18c42fbc3ca1b287dca6816961','cb609c066e4341482dd9888579a3a93c','d8aa93c5072ad4b811bb397f11653b76','dd988ce9a311a5c8524de985311eb1a9','e46ac87c559077b16643f0287a0fc08a','ff1f8f33b7d4f7163c98557bb06f4a5b'))
      AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = to_regclass('public.integration_connections') AND tgname = 'xero_connection_reset' AND tgenabled = 'O')
      AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = to_regclass('public.integration_sends') AND tgname = 'xero_send_queued' AND tgenabled = 'O')), FALSE)),
    ('post-144 marker 150 ai_cap_key_off', coalesce((EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ai_helper_settings' AND column_name = 'monthly_cap_pence' AND column_default = '1000')
      AND EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public._ai_helper_status_own_key()') AND md5(regexp_replace(p.prosrc, '\s', '', 'g')) = 'a144add4b49efdc0b08fb9a3ad4657d9')
      AND EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public.ai_helper_set_key(text,text)') AND md5(regexp_replace(p.prosrc, '\s', '', 'g')) = '423fd435ce49775980461ee998cff63f' AND p.prosecdef)
      AND EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public._ai_helper_force_off(uuid,text)') AND md5(regexp_replace(p.prosrc, '\s', '', 'g')) = '81fb7034c4cddc39c8cba5d4f6822fbf' AND p.prosecdef)
      AND EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public.ai_helper_tolra_configure(boolean,text,uuid)') AND md5(regexp_replace(p.prosrc, '\s', '', 'g')) = '9bdcf4abcf7549ff2e0240f7609502cd' AND p.prosecdef)
      AND EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public.ai_helper_reserve(text,integer,text,integer)') AND md5(regexp_replace(p.prosrc, '\s', '', 'g')) = '48b3f8302686bc6310402b117ea09ad5' AND p.prosecdef)
      AND EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public.ai_helper_reserve_assistant(integer,text,integer)') AND md5(regexp_replace(p.prosrc, '\s', '', 'g')) = '3c415227fefdeda349442ff870a88e64' AND p.prosecdef)
      AND EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public.ai_helper_save_settings(boolean,boolean,integer)') AND md5(regexp_replace(p.prosrc, '\s', '', 'g')) = '2d9f74178c3527f28dab42e17dcc29b0' AND p.prosecdef)
      AND EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public.ai_helper_tolra_remove_key(uuid,text)') AND md5(regexp_replace(p.prosrc, '\s', '', 'g')) = '34d6fa1e5ea438941599bac8fa2df12c' AND p.prosecdef)
      AND NOT has_function_privilege('authenticated', to_regprocedure('public.ai_helper_tolra_remove_key(uuid,text)'), 'EXECUTE')
      AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ai_helper_tolra_control' AND column_name = 'key_removed' AND is_nullable = 'NO')
      AND EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = to_regclass('public.ai_helper_tolra_control') AND conname = 'ai_helper_tolra_control_removed_off')
      AND NOT has_function_privilege('authenticated', to_regprocedure('public._ai_helper_force_off(uuid,text)'), 'EXECUTE')), FALSE)),
    ('post-144 marker 152 sliq_import_route', coalesce((to_regclass('public.import_source_rows') IS NOT NULL AND to_regclass('public.import_source_batches') IS NOT NULL
      AND EXISTS (SELECT 1 FROM pg_class WHERE oid = to_regclass('public.import_source_rows') AND relrowsecurity)
      AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = to_regclass('public.import_source_rows') AND tgname = 'import_source_rows_guard')
      AND (SELECT count(*) = 2 FROM pg_proc p WHERE p.prosecdef AND p.proconfig IS NOT NULL
             AND p.oid IN (to_regprocedure('public.import_sliq_preflight(text,jsonb,jsonb,boolean)'), to_regprocedure('public.import_sliq_batch(text,jsonb,text,text,integer,jsonb,boolean,boolean)')))
      AND NOT has_function_privilege('authenticated', to_regprocedure('public.import_sliq_prepare(uuid,text,jsonb,text)'), 'EXECUTE')), FALSE)),
    ('post-144 marker 153 document_customer_link', coalesce((to_regclass('public.document_customer_links') IS NOT NULL AND to_regclass('public.customer_portal_switch') IS NOT NULL
      AND to_regclass('public.document_customer_links_verified') IS NOT NULL
      AND EXISTS (SELECT 1 FROM pg_class WHERE oid = to_regclass('public.document_customer_links') AND relrowsecurity)
      AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = to_regclass('public.document_customer_links') AND tgname = 'document_customer_links_guard')
      AND (SELECT count(*) = 3 FROM pg_proc p WHERE p.prosecdef AND p.proconfig IS NOT NULL
             AND p.oid IN (to_regprocedure('public.link_document_customer(text,uuid,uuid,text)'), to_regprocedure('public.verify_document_customer_links(uuid[],text)'),
                           to_regprocedure('public.retire_document_customer_links(text,uuid,text)')))
      AND NOT has_function_privilege('authenticated', to_regprocedure('public._document_customer_link_backfill(uuid)'), 'EXECUTE')), FALSE)),
    ('post-144 marker 154 customer_portal_signin', coalesce((to_regclass('public.customer_portal_contacts') IS NOT NULL AND to_regclass('public.customer_portal_sessions') IS NOT NULL
      AND to_regclass('public.customer_portal_signin_codes') IS NOT NULL AND to_regprocedure('public.portal_session_resolve(text)') IS NOT NULL
      AND (SELECT bool_and(c.relrowsecurity) AND count(*) = 3 FROM pg_class c WHERE c.oid IN (to_regclass('public.customer_portal_contacts'),
             to_regclass('public.customer_portal_sessions'), to_regclass('public.customer_portal_signin_codes')))
      AND NOT has_function_privilege('authenticated', to_regprocedure('public.portal_session_resolve(text)'), 'EXECUTE')
      AND NOT has_function_privilege('anon', to_regprocedure('public.portal_session_resolve(text)'), 'EXECUTE')), FALSE)),
    ('post-144 marker 156 invoice_ref_case', coalesce((EXISTS (SELECT 1 FROM pg_index i WHERE i.indexrelid = to_regclass('public.invoices_invoice_ref_ci_uniq') AND i.indisunique AND i.indisvalid AND i.indisready
             AND pg_get_indexdef(i.indexrelid) = 'CREATE UNIQUE INDEX invoices_invoice_ref_ci_uniq ON public.invoices USING btree (organization_id, lower(invoice_ref))')
      AND EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public.import_sliq_prepare(uuid,text,jsonb,text)') AND md5(regexp_replace(p.prosrc, '\s', '', 'g')) = 'a06f5525bb6770dde21c4f9453b96207')
      AND EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public.next_doc_number(text)') AND md5(regexp_replace(p.prosrc, '\s', '', 'g')) = '75dffec8a6b52c01267aa22a64802da0')
      AND EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public.import_sliq_reconcile_rows(uuid)') AND md5(regexp_replace(p.prosrc, '\s', '', 'g')) = '3288cdc2d98acba018c8e417bddd77bb')), FALSE)),
    ('post-144 marker 157 jobs_integrity_guard', coalesce((EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public.jobs_integrity_guard()') AND md5(regexp_replace(p.prosrc, '\s', '', 'g')) = '72b0718e820a59a960f01654b82c6d1d')
      AND EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = to_regclass('public.jobs') AND t.tgname = 'jobs_zzz_integrity_guard' AND NOT t.tgisinternal
                    AND t.tgfoid = to_regprocedure('public.jobs_integrity_guard()') AND t.tgtype = 23 AND t.tgattr::TEXT = '' AND t.tgnargs = 0 AND t.tgenabled = 'O' AND t.tgqual IS NULL)
      AND EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public.start_machine_run(uuid,uuid[],uuid,timestamptz,boolean,text,jsonb,boolean)') AND md5(regexp_replace(p.prosrc, '\s', '', 'g')) = 'e5a66b0a8b183e1f6a51927bca89953e')), FALSE)),
    ('post-144 marker 158 machine_run_integrity', coalesce((EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public.pause_machine_run(uuid,uuid[],uuid,timestamptz)') AND p.prosecdef AND p.proconfig IS NOT NULL
             AND md5(regexp_replace(p.prosrc, '\s', '', 'g')) = 'b00c08c8ee4934428f278fa6beadde1b')
      AND EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public.finish_job(uuid,uuid,timestamptz)') AND p.prosecdef AND p.proconfig IS NOT NULL
             AND md5(regexp_replace(p.prosrc, '\s', '', 'g')) = '154bb3fff8179ce2f26c1810f054e18f')), FALSE)),
    ('post-144 marker 159 drawings_update_roles', coalesce(((SELECT count(*) = 2 FROM pg_policies p
             WHERE p.schemaname = 'storage' AND p.tablename = 'objects' AND p.permissive = 'PERMISSIVE' AND p.roles::TEXT = '{authenticated}'
               AND ((p.policyname, p.cmd, md5(coalesce(p.qual, '') || '|' || coalesce(p.with_check, ''))) IN
                    (('job drawings org update', 'UPDATE', '18b6c82111707e214f8aaa30c5b6e717'), ('job drawings org delete', 'DELETE', 'a1f94f5b6390b515dc6714c2ca6f51b9'))))), FALSE)),
    ('post-144 marker 160 legacy_reopen_revoke', coalesce((EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public.reopen_job(uuid,text)') AND md5(regexp_replace(p.prosrc, '\s', '', 'g')) = '2fca7e7164a55f9f9e0744f8a0c6b50e'
             AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE') AND NOT has_function_privilege('anon', p.oid, 'EXECUTE') AND NOT has_function_privilege('public', p.oid, 'EXECUTE'))
      AND to_regprocedure('public.reopen_record(text,uuid,text,text)') IS NOT NULL), FALSE)),
    ('post-144 marker 163 chase_steps_atomic', coalesce(EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public.save_chase_steps_atomic(uuid,jsonb,jsonb)') AND NOT p.prosecdef
             AND p.proconfig = ARRAY['search_path=pg_catalog, public'] AND md5(regexp_replace(p.prosrc, '\s', '', 'g')) = '63145f3026fdc7db5dc1ba0a5928177a'
             AND has_function_privilege('authenticated', p.oid, 'EXECUTE') AND NOT has_function_privilege('anon', p.oid, 'EXECUTE') AND NOT has_function_privilege('public', p.oid, 'EXECUTE')), FALSE)),
    ('post-144 marker 164 platform_companies', coalesce((EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public.platform_company_overview()') AND p.prosecdef AND p.proconfig = ARRAY['search_path=pg_catalog, public']
             AND md5(regexp_replace(p.prosrc, '\s', '', 'g')) = 'ed9d541cde10b9a815eb8fce4eae238f' AND has_function_privilege('authenticated', p.oid, 'EXECUTE') AND NOT has_function_privilege('anon', p.oid, 'EXECUTE') AND NOT has_function_privilege('public', p.oid, 'EXECUTE'))
      AND EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public.platform_set_organization_status(uuid,text,text,text)') AND p.prosecdef AND p.proconfig = ARRAY['search_path=pg_catalog, public, security_audit']
             AND md5(regexp_replace(p.prosrc, '\s', '', 'g')) = '4e4c0d80bc2b93a1656da5aeaa8eab8e' AND has_function_privilege('authenticated', p.oid, 'EXECUTE') AND NOT has_function_privilege('anon', p.oid, 'EXECUTE') AND NOT has_function_privilege('public', p.oid, 'EXECUTE'))), FALSE)),
    ('post-144 marker 170 worksheet_custom', coalesce(EXISTS (SELECT 1 FROM information_schema.columns c WHERE c.table_schema = 'public' AND c.table_name = 'jobs' AND c.column_name = 'worksheet_custom' AND c.data_type = 'jsonb' AND c.is_nullable = 'NO' AND c.column_default = '''{}''::jsonb')
             AND EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conrelid = to_regclass('public.jobs') AND k.conname = 'jobs_worksheet_custom_shape' AND k.contype = 'c' AND k.convalidated)
             AND EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = to_regprocedure('public.jobs_worksheet_custom_lock()') AND p.prosecdef AND p.proconfig = ARRAY['search_path=pg_catalog, public'] AND md5(regexp_replace(p.prosrc, '\s', '', 'g')) = 'a7d2d5df942ae0fc369d15d7bd7ee21c'
                    AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE') AND NOT has_function_privilege('anon', p.oid, 'EXECUTE') AND NOT has_function_privilege('public', p.oid, 'EXECUTE'))
             AND EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = to_regclass('public.jobs') AND t.tgname = 'jobs_worksheet_custom_lock' AND t.tgenabled = 'O'), FALSE)),
    ('post-144 marker 167 roadmap_rollouts', coalesce((SELECT count(*) = 2 FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relname IN ('platform_roadmap_items', 'platform_rollout_log') AND c.relkind = 'r' AND c.relrowsecurity)
             AND (SELECT count(*) = 7 FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('platform_rollout_log_guard','_platform_owner_check','platform_roadmap_list','platform_roadmap_save','platform_roadmap_move','platform_rollout_overview','platform_rollout_apply'))
             AND coalesce((SELECT md5(string_agg(md5(regexp_replace(p.prosrc, '\s', '', 'g')), '' ORDER BY p.proname)) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('platform_rollout_log_guard','_platform_owner_check','platform_roadmap_list','platform_roadmap_save','platform_roadmap_move','platform_rollout_overview','platform_rollout_apply')) IN ('ec318b0a585fdf72cbbb60a0f49f70e6', '6da2d1bb8cd228ed9c43a3985e8a5ac2'), FALSE), FALSE)),
    ('post-144 marker 165 owner_issues', coalesce((to_regclass('public.issues') IS NOT NULL AND to_regclass('public.issue_owner_notes') IS NOT NULL
      AND (SELECT count(*) = 2 FROM pg_class c WHERE c.oid IN (to_regclass('public.issues'), to_regclass('public.issue_owner_notes')) AND c.relrowsecurity)
      AND (SELECT count(*) = 3 FROM pg_proc p WHERE p.prosecdef AND p.proconfig = ARRAY['search_path=pg_catalog, public']
             AND ((p.oid = to_regprocedure('public.raise_issue(text,text,boolean)') AND md5(regexp_replace(p.prosrc, '\s', '', 'g')) = '393e29b3c90ca0a4407ebe40a54b924f')
               OR (p.oid = to_regprocedure('public.platform_list_issues(uuid,text,boolean,integer)') AND md5(regexp_replace(p.prosrc, '\s', '', 'g')) = '98e13a0f91183696ec04341659749cfc')
               OR (p.oid = to_regprocedure('public.platform_update_issue(uuid,text,text,text)') AND md5(regexp_replace(p.prosrc, '\s', '', 'g')) = 'bca6425ea57393a49841fc343f0a435e'))
             AND has_function_privilege('authenticated', p.oid, 'EXECUTE') AND NOT has_function_privilege('anon', p.oid, 'EXECUTE') AND NOT has_function_privilege('public', p.oid, 'EXECUTE'))
      AND NOT has_table_privilege('authenticated', 'public.issue_owner_notes', 'SELECT') AND NOT has_table_privilege('authenticated', 'public.issues', 'INSERT')), FALSE)),
    ('post-144 marker 151 xero_invite_hardening', coalesce(((SELECT count(*) = 10 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'integration_connect_invites'
             AND column_name IN ('ref', 'recipient_email', 'code_hash', 'code_expires_at', 'code_sent_at', 'code_sent_count', 'code_attempts', 'locked_at', 'expired_logged_at', 'revoke_reason'))
      AND EXISTS (SELECT 1 FROM pg_constraint c WHERE c.conrelid = to_regclass('public.integration_connect_invites') AND c.conname IN ('integration_connect_invites_ref_key', 'integration_connect_invites_bound', 'integration_connect_invites_recipient') HAVING count(*) = 3)
      AND to_regprocedure('public.integration_invite_create(text,text)') IS NULL AND to_regprocedure('public.integration_invite_redeem(text,text,text)') IS NULL
      AND (SELECT count(*) = 11 FROM pg_proc p WHERE p.prosecdef AND p.proconfig IS NOT NULL AND p.oid IN (to_regprocedure('public.integration_invite_create(text,text,text)'),
             to_regprocedure('public.integration_invite_peek(text)'), to_regprocedure('public.integration_invite_code_issue(text,text)'), to_regprocedure('public.integration_invite_code_verify(text,text,text,text)'),
             to_regprocedure('public.integration_invites_open(text)'), to_regprocedure('public.integration_invite_revoke(uuid)'), to_regprocedure('public.integration_oauth_consume_invite(text,text)'),
             to_regprocedure('public.integration_invite_refusal_log(text,text,text,uuid)'), to_regprocedure('security_audit.integration_invite_refuse(text,text,text,uuid,uuid)'),
             to_regprocedure('public.integration_invite_store_connection(text,uuid,uuid,text,text,text,text,text,text,timestamptz,integer)'), to_regprocedure('public.integration_xero_picker_claim(text,text,integer,integer)'))
           AND md5(regexp_replace(p.prosrc, '\s', '', 'g')) IN ('b86e02fdfffbb57d36d71c9c1912502f','991b9f883be0e095a4da8dd710fa3f64','c22d01e73913b254944aab48e6f88327','92e5ead59bad8ed0525dbd94c42329da','93a964b68da646dde0df548e4b6b2ea2','a14c66849f79459dec243bc4b5db2d1d','6f077ddac2da68539201862fe157a191','78a1d8c5d33a8a19c0ed7f706ca297d9','e0038a10ab9f5c71acdd4858a4f9cdba','182c2422d44a6d8d7365166407657735','10b29a99950d6f41b36f8b45433ff80d'))
      AND NOT has_function_privilege('authenticated', to_regprocedure('public.integration_invite_code_verify(text,text,text,text)'), 'EXECUTE')
      AND NOT has_function_privilege('authenticated', to_regprocedure('public.integration_invite_store_connection(text,uuid,uuid,text,text,text,text,text,text,timestamptz,integer)'), 'EXECUTE')
      AND NOT has_function_privilege('authenticated', to_regprocedure('public.integration_xero_picker_claim(text,text,integer,integer)'), 'EXECUTE')
      AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'integration_oauth_states' AND column_name = 'invite_completed_at')
      AND has_function_privilege('authenticated', to_regprocedure('public.integration_invite_create(text,text,text)'), 'EXECUTE')
      AND coalesce((SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.integration_connect_invites')), FALSE)
      AND NOT has_table_privilege('authenticated', to_regclass('public.integration_connect_invites'), 'SELECT,INSERT,UPDATE,DELETE')
      AND coalesce((SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('security_audit.integration_invite_refusals')), FALSE)
      AND NOT has_table_privilege('service_role', to_regclass('security_audit.integration_invite_refusals'), 'SELECT,INSERT,UPDATE,DELETE')), FALSE))
),
checks(n, check_name, value, expected) AS (
  SELECT 1, 'postgres version', current_setting('server_version'), '17.x expected (local tests ran on 17.6); any other major: stop and report'
  UNION ALL SELECT 2, 'connected as', current_user || ' (superuser ' || (SELECT rolsuper FROM me)::TEXT || ', createrole ' || (SELECT rolcreaterole FROM me)::TEXT || ')', 'postgres; createrole true'
  UNION ALL SELECT 3, '017 needs: may change authenticator settings',
    (pg_has_role(current_user, 'authenticator', 'MEMBER WITH ADMIN OPTION') AND (SELECT rolcreaterole FROM me))::TEXT, 'true'
  UNION ALL SELECT 4, '017 needs: may read auth.sessions', has_table_privilege(current_user, 'auth.sessions', 'SELECT')::TEXT, 'true'
  UNION ALL SELECT 5, '017 needs: auth.sessions has id, user_id, not_after',
    (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'auth' AND table_name = 'sessions' AND column_name IN ('id', 'user_id', 'not_after'))::TEXT, '3'
  UNION ALL SELECT 6, 'existing PostgREST request hooks', coalesce((SELECT v FROM hooks), 'none'),
    'none (before 017) or only public.check_request_session (after). Anything else: stop, 017 will refuse until both checks are combined'
  UNION ALL SELECT 7, 'all pgrst.* settings in the database', coalesce((SELECT v FROM pgrst_settings), 'none'), 'record for the release notes'
  UNION ALL SELECT 8, 'migration history table',
    CASE WHEN to_regclass('supabase_migrations.schema_migrations') IS NULL THEN 'absent (migrations were applied by hand; use the markers below)'
         ELSE 'present (may not list hand-applied files; the markers below are authoritative)' END, 'informational'
  UNION ALL SELECT 9, '036 needs: may reference auth.sessions', has_table_privilege(current_user, 'auth.sessions', 'REFERENCES')::TEXT, 'true'
  UNION ALL SELECT 10, '040 needs: may read storage.objects past its row rules (finalise_job_photo checks the stored object)',
    (has_table_privilege(current_user, 'storage.objects', 'SELECT') AND (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user))::TEXT, 'true'
  UNION ALL SELECT 11, '065 needs: may read auth.mfa_factors (who has set up an authenticator app)',
    (to_regclass('auth.mfa_factors') IS NOT NULL AND has_table_privilege(current_user, 'auth.mfa_factors', 'SELECT'))::TEXT, 'true'
  UNION ALL SELECT 12, '077 needs: audit_log_org_created_idx is the valid (organization_id, created_at DESC) index',
    EXISTS (SELECT 1 FROM pg_index i WHERE i.indexrelid = to_regclass('security_audit.audit_log_org_created_idx') AND i.indisvalid AND i.indisready
            AND pg_get_indexdef(i.indexrelid) = 'CREATE INDEX audit_log_org_created_idx ON security_audit.audit_log USING btree (organization_id, created_at DESC)')::TEXT,
    'true (false: 077 would build it inside its transaction, holding audit writes for the build; RELEASE.md 077)'
  UNION ALL SELECT 13, '077 needs: security_audit.set_audit_hash is 006''s (or already 077''s)',
    coalesce((SELECT CASE md5(regexp_replace(prosrc, '\s', '', 'g')) WHEN 'f52ea7c6a9b6178d866b73e7a84d784e' THEN '006' WHEN '5f4b0bcedcdf8a8c044e2e78a88a7221' THEN '077' ELSE 'other' END
              FROM fn WHERE nspname = 'security_audit' AND proname = 'set_audit_hash'), 'missing'),
    '006 before 077, 077 after (other: stop, 077 refuses to replace it)'
  UNION ALL SELECT 14, '078: audit rows already holding a clock-in address (075 check rows audited before 078; never rewritten)',
    (SELECT count(*) FROM security_audit.audit_log a WHERE a.entity_table = 'attendance_event_networks'
       AND (a.new_data ->> 'ip' IS NOT NULL OR a.old_data ->> 'ip' IS NOT NULL))::TEXT,
    '0 (the check was never switched on). More than 0: those copies stay in the hash-chained log for good; RELEASE.md 078, tell Rhys'
  UNION ALL SELECT 15, '078: check rows holding an address (078 moves those under 30 days old and clears the rest)',
    CASE WHEN to_regclass('public.attendance_event_networks') IS NULL THEN 'n/a (075 not applied)'
         ELSE (xpath('/row/n/text()', query_to_xml('SELECT count(*) AS n FROM public.attendance_event_networks WHERE ip IS NOT NULL', FALSE, TRUE, '')))[1]::TEXT END,
    '0 before 078 normally (check off by default); 0 after 078 always'
  UNION ALL SELECT 16, '078: highest credit note number per company (the next CRD carries on above it)',
    -- credit_notes is 034's: read through query_to_xml so the preflight still runs on an older database (the rehearsal's 013 base).
    CASE WHEN to_regclass('public.credit_notes') IS NULL THEN 'n/a (034 not applied)'
         ELSE coalesce((xpath('/row/top/text()', query_to_xml($q$SELECT string_agg(o.slug || ' ' || x.top, '; ' ORDER BY o.slug) AS top
              FROM (SELECT cn.organization_id, max(substring(cn.credit_ref FROM '^(?:CRD|CN)-(\d{1,9})$')::INT)::TEXT AS top
                    FROM public.credit_notes cn WHERE cn.credit_ref ~ '^(CRD|CN)-\d{1,9}$' GROUP BY cn.organization_id) x
              JOIN public.organizations o ON o.id = x.organization_id$q$, FALSE, TRUE, '')))[1]::TEXT, 'none') END,
    'informational; JNR: after S-day seed_credit_note_number(org, ''CRD-2166'') unless SliQ''s credit notes are in Tolra'
  UNION ALL SELECT 17, '079 needs: public.import_company_data_run is 076''s (or already 079''s)',
    coalesce((SELECT CASE md5(regexp_replace(prosrc, '\s', '', 'g')) WHEN '648b7e0652cf46eacf73685343ef9572' THEN '076' WHEN 'f7c672e961be898619c046d76458680e' THEN '079'
                                                                 WHEN '0a2fec5746b0b1262cb2af6fe792bd7c' THEN '085 (079 kept in it)' ELSE 'other' END
              FROM fn WHERE nspname = 'public' AND proname = 'import_company_data_run'), 'missing'),
    '076 before 079, 079 after (085 after 085; other: stop, 079 refuses to replace it; missing: 076 not applied)'
  UNION ALL SELECT 18, '080 needs: public.org_activity is 035''s and public.convert_sales_order 068''s (or already 080''s)',
    coalesce((SELECT CASE md5(regexp_replace(prosrc, '\s', '', 'g')) WHEN '292d6e2612099e36dd107422bd50e1b5' THEN '035' WHEN 'ae7e2416ce0a54b0d8ccb721aeb2d245' THEN '080' WHEN 'a29b5655c21474b4b40d54760de5a9c4' THEN '094' ELSE 'other' END
              FROM fn WHERE nspname = 'public' AND proname = 'org_activity'), 'missing') || ' / ' ||
    coalesce((SELECT CASE md5(regexp_replace(prosrc, '\s', '', 'g')) WHEN '5555212a1d32070ce74209e718c3896d' THEN '068' WHEN 'dc8165549871bd15047765ac4fba811e' THEN '080' WHEN '9bde44b5ddf519640f1053bcf747c26d' THEN '135' ELSE 'other' END
              FROM fn WHERE nspname = 'public' AND proname = 'convert_sales_order'), 'missing'),
    '035 / 068 before 080, 080 / 080 after (094 / 080 after 094; 094 / 135 after 135; other: stop, 080 refuses to replace it)'
  UNION ALL SELECT 19, '080: jobs still described ''Converted from SO-...'' whose quote has ordered lines (080 describes them by that work)',
    -- quote_line_items.declined is 068's: read through query_to_xml so the preflight still runs on an older database (the rehearsal's 013 base).
    CASE WHEN NOT EXISTS (SELECT 1 FROM col WHERE table_name = 'quote_line_items' AND column_name = 'declined')
           OR NOT EXISTS (SELECT 1 FROM col WHERE table_name = 'jobs' AND column_name = 'converted_from_sales_order_id') THEN 'n/a (068 not applied)'
         ELSE coalesce((xpath('/row/n/text()', query_to_xml($q$SELECT count(DISTINCT j.id) || ' (' || coalesce(string_agg(DISTINCT j.job_no, ', '), '') || ')' AS n
              FROM public.jobs j
              JOIN public.sales_orders s ON s.organization_id = j.organization_id AND (s.id = j.converted_from_sales_order_id OR s.converted_to_job_id = j.id)
              WHERE s.quote_id IS NOT NULL AND j.description = 'Converted from ' || s.so_number
                AND EXISTS (SELECT 1 FROM public.quote_line_items l WHERE l.quote_id = s.quote_id AND l.organization_id = s.organization_id
                              AND NOT l.declined AND btrim(l.description) <> '')$q$, FALSE, TRUE, '')))[1]::TEXT, '0') END,
    'informational before 080 (JNR: at least J-0010; each gets its quote''s work and one more worksheet revision); 0 () after 080'
  UNION ALL SELECT 20, '081 needs: public.job_release_state is 037''s and public.delivery_note_try_draft 059''s (or already 081''s)',
    coalesce((SELECT CASE md5(regexp_replace(prosrc, '\s', '', 'g')) WHEN 'a7454c7da7ee23564436acfa6a330cd6' THEN '037' WHEN 'c16ea537b0b5706ab6db6e160214e17d' THEN '081' ELSE 'other' END
              FROM fn WHERE nspname = 'public' AND proname = 'job_release_state'), 'missing') || ' / ' ||
    coalesce((SELECT CASE md5(regexp_replace(prosrc, '\s', '', 'g')) WHEN 'ef7acce200b6f0349c84f076725d77c1' THEN '059' WHEN '52a9771fec832f0e20e9d780e7561caa' THEN '081' ELSE 'other' END
              FROM fn WHERE nspname = 'public' AND proname = 'delivery_note_try_draft'), 'missing'),
    '037 / 059 before 081, 081 / 081 after (other: stop, 081 refuses to replace it)'
  -- 081's rows below read tables of 029 to 059 through query_to_xml, so the preflight still runs on an older database (the rehearsal's 013 base).
  UNION ALL SELECT 21, '081: jobs by flow status (In progress, of them put back; Finished; Complete), worked out as 081''s flow_status(job) does',
    CASE WHEN NOT EXISTS (SELECT 1 FROM col WHERE table_name = 'jobs' AND column_name = 'inspected_at') THEN 'n/a (029 not applied)'
         ELSE coalesce((xpath('/row/n/text()', query_to_xml($q$SELECT 'in progress ' || count(*) FILTER (WHERE stage IS NOT DISTINCT FROM 'rework' OR (inspected_at IS NULL AND finished_at IS NULL))
              || ' (put back ' || count(*) FILTER (WHERE stage IS NOT DISTINCT FROM 'rework') || '), finished '
              || count(*) FILTER (WHERE stage IS DISTINCT FROM 'rework' AND inspected_at IS NULL AND finished_at IS NOT NULL)
              || ', complete ' || count(*) FILTER (WHERE stage IS DISTINCT FROM 'rework' AND inspected_at IS NOT NULL) AS n FROM public.jobs$q$, FALSE, TRUE, '')))[1]::TEXT, '') END,
    'informational: Done on the board is Complete, Awaiting inspection is Finished, Rework is In progress put back; the same counts after 081'
  UNION ALL SELECT 22, '081: draft invoices for a job that isn''t Complete (they can be issued once it passes, or an admin releases it early)',
    CASE WHEN NOT EXISTS (SELECT 1 FROM col WHERE table_name = 'jobs' AND column_name = 'inspected_at') THEN 'n/a (029 not applied)'
         ELSE coalesce((xpath('/row/n/text()', query_to_xml($q$SELECT count(*) || ' (' || coalesce(string_agg(j.job_no, ', ' ORDER BY j.job_no), '') || ')' AS n
              FROM public.invoices i JOIN public.jobs j ON j.id = i.job_id
              WHERE lower(coalesce(i.status, 'draft')) = 'draft' AND (j.inspected_at IS NULL OR j.stage IS NOT DISTINCT FROM 'rework')$q$, FALSE, TRUE, '')))[1]::TEXT, '0') END,
    'informational before 081 (each such draft waits for its job); the same after'
  UNION ALL SELECT 23, '081: delivery notes not sent out yet for a job that isn''t Complete (they can go out once it passes, or an admin releases it early)',
    CASE WHEN NOT EXISTS (SELECT 1 FROM col WHERE table_name = 'delivery_notes' AND column_name = 'job_id')
           OR NOT EXISTS (SELECT 1 FROM col WHERE table_name = 'jobs' AND column_name = 'is_internal')
           OR NOT EXISTS (SELECT 1 FROM col WHERE table_name = 'jobs' AND column_name = 'inspected_at') THEN 'n/a (029, 034 or 042 not applied)'
         ELSE coalesce((xpath('/row/n/text()', query_to_xml($q$SELECT count(*) || ' (' || coalesce(string_agg(d.dn_number || ' ' || j.job_no, ', ' ORDER BY d.dn_number), '') || ')' AS n
              FROM public.delivery_notes d JOIN public.jobs j ON j.organization_id = d.organization_id
                AND (j.id = d.job_id OR (d.job_id IS NULL AND j.job_no = nullif(btrim(d.job_ref), '')))
              WHERE coalesce(d.status, '') NOT IN ('despatched', 'delivered', 'signed') AND NOT coalesce(j.is_internal, FALSE)
                AND (j.inspected_at IS NULL OR j.stage IS NOT DISTINCT FROM 'rework')$q$, FALSE, TRUE, '')))[1]::TEXT, '0') END,
    'informational before 081 (JNR: check none is waiting to go today; a part-failed job''s rest now needs an admin''s early release); the same after'
  UNION ALL SELECT 24, '081: jobs with more than one live draft invoice (081 makes no second one; existing ones stay as they are)',
    CASE WHEN NOT EXISTS (SELECT 1 FROM col WHERE table_name = 'invoices' AND column_name = 'job_id') THEN 'n/a'
         ELSE coalesce((xpath('/row/n/text()', query_to_xml($q$SELECT count(*) || ' (' || coalesce(string_agg(x.job_no, ', ' ORDER BY x.job_no), '') || ')' AS n
              FROM (SELECT j.job_no FROM public.invoices i JOIN public.jobs j ON j.id = i.job_id
                    WHERE lower(coalesce(i.status, 'draft')) = 'draft' GROUP BY j.id, j.job_no HAVING count(*) > 1) x$q$, FALSE, TRUE, '')))[1]::TEXT, '0') END,
    'informational before and after 081'
  UNION ALL SELECT 25, '082: suppliers by status (before 082 every existing supplier starts approved)',
    -- supplier_status is 082's: read through query_to_xml so the preflight still runs before it (and on the rehearsal's 013 base).
    CASE WHEN NOT EXISTS (SELECT 1 FROM col WHERE table_name = 'suppliers' AND column_name = 'supplier_status')
         THEN coalesce((xpath('/row/n/text()', query_to_xml('SELECT count(*) || '' (no status yet)'' AS n FROM public.suppliers', FALSE, TRUE, '')))[1]::TEXT, '0')
         ELSE coalesce((xpath('/row/n/text()', query_to_xml($q$SELECT coalesce(string_agg(supplier_status || ' ' || n, ', ' ORDER BY supplier_status), 'none') AS n
              FROM (SELECT supplier_status, count(*) AS n FROM public.suppliers GROUP BY supplier_status) s$q$, FALSE, TRUE, '')))[1]::TEXT, 'none') END,
    'informational; after 082: approved N (every existing supplier), then as set on the Suppliers page'
  UNION ALL SELECT 30, '083: inspectors list: members ticked as inspectors / active admins not ticked (083 puts them on the list)',
    -- can_inspect (034) and support (036) read through query_to_xml so the preflight still runs on an older database (the rehearsal's 013 base).
    CASE WHEN NOT EXISTS (SELECT 1 FROM col WHERE table_name = 'organization_members' AND column_name = 'can_inspect')
           OR NOT EXISTS (SELECT 1 FROM col WHERE table_name = 'organization_members' AND column_name = 'support') THEN 'n/a (034 or 036 not applied)'
         ELSE coalesce((xpath('/row/n/text()', query_to_xml($q$SELECT count(*) FILTER (WHERE m.can_inspect) || ' / '
                || count(*) FILTER (WHERE m.active AND NOT m.support AND NOT m.can_inspect AND 'admin' IN (m.role, coalesce(m.secondary_role, ''))) AS n
              FROM public.organization_members m$q$, FALSE, TRUE, '')))[1]::TEXT, '0 / 0') END,
    'informational before 083 (after 083 every admin who could record a pass is on the list: the second number is 0); n / 0 after 083'
  UNION ALL SELECT 31, '084: companies connected to an accounting system (084 adds Admin > Integrations; every company starts not connected)',
    -- integration_connections is 084's: read through query_to_xml so the preflight still runs before it (and on the rehearsal's 013 base).
    CASE WHEN to_regclass('public.integration_connections') IS NULL THEN 'n/a (before 084)'
         ELSE coalesce((xpath('/row/n/text()', query_to_xml($q$SELECT count(*) FILTER (WHERE status = 'connected') || ' connected / '
                || count(*) FILTER (WHERE status = 'needs_reconnect') || ' to connect again' AS n FROM public.integration_connections$q$, FALSE, TRUE, '')))[1]::TEXT,
                       '0 connected / 0 to connect again') END,
    'informational; 0 connected / 0 to connect again right after 084 (an admin connects each company; nothing is sent until every VAT rate used is mapped)'
  UNION ALL SELECT 32, '085 needs: public.import_company_data_run is 079''s (or already 085''s); the four credit / delivery note guards 034''s / 037''s (or 085''s)',
    coalesce((SELECT CASE md5(regexp_replace(prosrc, '\s', '', 'g')) WHEN 'f7c672e961be898619c046d76458680e' THEN '079' WHEN '0a2fec5746b0b1262cb2af6fe792bd7c' THEN '085' ELSE 'other' END
              FROM fn WHERE nspname = 'public' AND proname = 'import_company_data_run'), 'missing')
    || ' / guards ' || (SELECT count(*) FROM fn WHERE nspname = 'public' AND md5(regexp_replace(prosrc, '\s', '', 'g')) IN ('fb8e80d48fc099c48df1e783baf29fc1', 'd044647b5c7768cea71ed0a869b29428', 'd785f434d829cb12f0f3eccbd8c73908', '699da71eb0c6c42410f94ca1e2ccb023'))::TEXT || ' before, '
    || (SELECT count(*) FROM fn WHERE nspname = 'public' AND md5(regexp_replace(prosrc, '\s', '', 'g')) IN ('8e0ff460c60a94bb1164dc39dd77aae1', '369bbaa5c6979d4bb9d70c5cbf68d9bd', '4c57607b1909f060d689df9ea5a99128', '612a2bc924a8ea1916ce1a66101ced97'))::TEXT || ' 085''s',
    '079 / guards 4 before, 0 085''s before 085; 085 / guards 0 before, 4 085''s after (other or fewer: stop, 085 refuses to replace them)'
  UNION ALL SELECT 33, '088: converted sales orders / of them whose value is not their job''s value (088 freezes a converted order''s value and VAT for signed-in users)',
    (SELECT count(*) || ' / ' || count(*) FILTER (WHERE v.job_id IS NOT NULL AND coalesce(so.total_value, 0) <> v.value)
     FROM public.sales_orders so LEFT JOIN public.job_values v ON v.job_id = so.converted_to_job_id
     WHERE so.converted_to_job_id IS NOT NULL),
    'informational, the same before and after 088 (a job''s value can be changed on the job; 088 changes no data)'
  UNION ALL SELECT 34, '089: draft invoices showing a payment, credit, refund, paid date or unverified flag / other invoices whose amount paid is not their recorded payments',
    CASE WHEN to_regclass('public.invoice_credit_allocations') IS NULL THEN 'n/a (before 034)'
         ELSE coalesce((xpath('/row/n/text()', query_to_xml($q$SELECT count(*) FILTER (WHERE coalesce(i.status, 'draft') = 'draft'
                  AND (i.amount_paid <> 0 OR i.paid_at IS NOT NULL OR i.credited_amount <> 0 OR i.refunded_amount <> 0 OR i.payment_unverified))
                || ' / ' || count(*) FILTER (WHERE coalesce(i.status, 'draft') <> 'draft'
                  AND i.amount_paid IS DISTINCT FROM coalesce((SELECT sum(p.amount) FROM public.invoice_payments p WHERE p.invoice_id = i.id), 0)) AS n
                FROM public.invoices i$q$, FALSE, TRUE, '')))[1]::TEXT, '?') END,
    'informational, the same before and after 089 (089 changes no data); expected 0 / 0. A draft in the first figure can''t be issued after 089 until it is checked; the second: Record payment already refuses those'
  UNION ALL SELECT 35, '091: draft invoices that already carry an invoice number / draft invoices that carry an issue date or issuer',
    CASE WHEN NOT EXISTS (SELECT 1 FROM col WHERE table_name = 'invoices' AND column_name = 'issued_at') THEN 'n/a (before 035)'
         ELSE coalesce((xpath('/row/n/text()', query_to_xml($q$SELECT count(*) FILTER (WHERE coalesce(i.status, 'draft') = 'draft' AND i.invoice_ref IS NOT NULL)
                || ' / ' || count(*) FILTER (WHERE coalesce(i.status, 'draft') = 'draft' AND (i.issued_at IS NOT NULL OR i.issued_by IS NOT NULL)) AS n
                FROM public.invoices i$q$, FALSE, TRUE, '')))[1]::TEXT, '?') END,
    'informational, the same before and after 091 (091 changes no data); expected 0 / 0. After 091 such a draft is issued only with Issue invoice, which gives it the next number in place of the one it carries'
  UNION ALL SELECT 36, '092: open job time sessions on a job whose latest run was ended by an admin''s Release machine (and nothing runs on it now)',
    CASE WHEN to_regclass('public.operator_sessions') IS NULL THEN 'n/a (before 051)'
         ELSE coalesce((xpath('/row/n/text()', query_to_xml($q$SELECT count(*) AS n FROM public.operator_sessions s
                WHERE s.ended_at IS NULL AND s.voided_at IS NULL
                  AND NOT EXISTS (SELECT 1 FROM public.machine_runs r WHERE r.job_id = s.job_id AND r.ended_at IS NULL)
                  AND (SELECT r.end_reason FROM public.machine_runs r WHERE r.job_id = s.job_id AND r.ended_at IS NOT NULL
                       ORDER BY r.ended_at DESC LIMIT 1) = 'admin_released'$q$, FALSE, TRUE, '')))[1]::TEXT, '?') END,
    'informational, the same before and after 092 (092 changes no data and acts only on releases after it); such a session keeps counting until the person stops it or an admin corrects it: report the figure'
  UNION ALL SELECT 37, '093 needs: public.admin_set_company_access and set_member_access are 066''s (or already 093''s); admin_login_is_protected absent (or 093''s)',
    coalesce((SELECT CASE md5(regexp_replace(prosrc, '\s', '', 'g')) WHEN 'a7f5c794e51fe1dc3c98bace9a5dd11d' THEN '066' WHEN '378818d240f26ff55595ff4168f7a40e' THEN '093' ELSE 'other' END
              FROM fn WHERE nspname = 'public' AND proname = 'admin_set_company_access'), 'missing')
    || ' / ' || coalesce((SELECT CASE md5(regexp_replace(prosrc, '\s', '', 'g')) WHEN 'e0031dfa2d9c89955a26119d3b65b307' THEN '066' WHEN '2fc2a6a96b80cc9f7a7f8baf9b67df04' THEN '093' ELSE 'other' END
              FROM fn WHERE nspname = 'public' AND proname = 'set_member_access'), 'missing')
    || ' / ' || coalesce((SELECT CASE md5(regexp_replace(prosrc, '\s', '', 'g')) WHEN 'a938b2269bd2554f36acf0beaf7bb8f3' THEN '093' ELSE 'other' END
              FROM fn WHERE nspname = 'public' AND proname = 'admin_login_is_protected'), 'absent'),
    '066 / 066 / absent before 093; 093 / 093 / 093 after (other: stop, 093 refuses to replace it)'
  UNION ALL SELECT 38, '093 (informational): support rows whose window is over but still active / platform-owner logins with any support row',
    CASE WHEN to_regclass('security_audit.platform_admins') IS NULL OR NOT EXISTS (SELECT 1 FROM col WHERE table_name = 'organization_members' AND column_name = 'support') THEN 'n/a (before 036)'
         ELSE coalesce((xpath('/row/n/text()', query_to_xml($q$SELECT (SELECT count(*) FROM public.organization_members m WHERE m.support AND m.active AND m.expires_at <= now())
                || ' / ' || (SELECT count(DISTINCT m.user_id) FROM public.organization_members m JOIN security_audit.platform_admins a ON a.user_id = m.user_id WHERE m.support) AS n$q$,
                FALSE, TRUE, '')))[1]::TEXT, '?') END,
    'informational, the same before and after 093 (093 changes no row: such support rows stay, and from 093 count for nothing in Admin > Users): report the figures'
  UNION ALL SELECT 39, '094 needs: public.org_activity is 080''s (or already 094''s)',
    coalesce((SELECT CASE md5(regexp_replace(prosrc, '\s', '', 'g')) WHEN 'ae7e2416ce0a54b0d8ccb721aeb2d245' THEN '080' WHEN 'a29b5655c21474b4b40d54760de5a9c4' THEN '094' ELSE 'other' END
              FROM fn WHERE nspname = 'public' AND proname = 'org_activity'), 'missing'),
    '080 before 094, 094 after (other: stop, 094 refuses to replace it)'
  UNION ALL SELECT 40, '095 needs: public.audit_event_allowed is 076''s and write_audit 035''s (or already 095''s)',
    coalesce((SELECT CASE md5(regexp_replace(prosrc, '\s', '', 'g')) WHEN '35078684fa2379d7708c06fa7994dcf3' THEN '076' WHEN '7e8d396511ddb056daa61953bfccd12b' THEN '095' ELSE 'other' END
              FROM fn WHERE nspname = 'public' AND proname = 'audit_event_allowed'), 'missing')
    || ' / ' || coalesce((SELECT CASE md5(regexp_replace(prosrc, '\s', '', 'g')) WHEN '959f759894cd9dbefbf8d25768530197' THEN '035' WHEN 'a6531bb5559ae9936387729bb91071a0' THEN '095' ELSE 'other' END
              FROM fn WHERE nspname = 'public' AND proname = 'write_audit'), 'missing'),
    '076 / 035 before 095, 095 / 095 after (other: stop, 095 refuses to replace it). 39 is 094''s row'
  UNION ALL SELECT 41, '099 needs: invoice_from_delivery_notes_draft 059''s, job_finish_draft_invoice and delivery_note_try_draft 081''s, replace_draft_invoice 073''s (or already 099''s)',
    coalesce((SELECT CASE md5(regexp_replace(prosrc, '\s', '', 'g')) WHEN 'cff9113a2490bda9b901764974adfa0a' THEN '059' WHEN 'd467a505ab13a1cc1b1fa51cd8922f58' THEN '099' ELSE 'other' END
              FROM fn WHERE nspname = 'public' AND proname = 'invoice_from_delivery_notes_draft'), 'missing')
    || ' / ' || coalesce((SELECT CASE md5(regexp_replace(prosrc, '\s', '', 'g')) WHEN '492fa39d76311ecfc78ce860a5f1160b' THEN '081' WHEN '47652936f36f4372a9056b9829887bc9' THEN '099' ELSE 'other' END
              FROM fn WHERE nspname = 'public' AND proname = 'job_finish_draft_invoice'), 'missing')
    || ' / ' || coalesce((SELECT CASE md5(regexp_replace(prosrc, '\s', '', 'g')) WHEN '52a9771fec832f0e20e9d780e7561caa' THEN '081' WHEN 'c1464c01f419d1866e7143a41076e7d0' THEN '099' ELSE 'other' END
              FROM fn WHERE nspname = 'public' AND proname = 'delivery_note_try_draft'), 'missing')
    || ' / ' || coalesce((SELECT CASE md5(regexp_replace(prosrc, '\s', '', 'g')) WHEN 'bc56dd3aa75000c36f959955b71026ca' THEN '073' WHEN '8e8e4cc70d1cd7ad4c3268c49e52f305' THEN '099' ELSE 'other' END
              FROM fn WHERE nspname = 'public' AND proname = 'replace_draft_invoice'), 'missing'),
    '059 / 081 / 081 / 073 before 099, 099 / 099 / 099 / 099 after (other: stop, 099 refuses to replace it)'
  UNION ALL SELECT 42, '099 (informational): live Job Finish invoices made by 081 (from 099 they count the whole order as invoiced) / all live invoices',
    CASE WHEN to_regprocedure('public.job_finish_draft_invoice(uuid,uuid)') IS NULL THEN 'n/a (before 081)'
         ELSE coalesce((xpath('/row/n/text()', query_to_xml($q$SELECT (SELECT count(DISTINCT i.id) FROM security_audit.audit_log a JOIN public.invoices i ON i.id::TEXT = a.metadata ->> 'invoice_id'
                WHERE a.action = 'JOB_DRAFT_INVOICE' AND a.metadata ->> 'outcome' = 'drafted' AND lower(coalesce(i.status, 'draft')) NOT IN ('void', 'voided', 'cancelled', 'canceled'))
                || ' / ' || (SELECT count(*) FROM public.invoices i WHERE lower(coalesce(i.status, 'draft')) NOT IN ('void', 'voided', 'cancelled', 'canceled')) AS n$q$,
                FALSE, TRUE, '')))[1]::TEXT, '?') END,
    'informational, the same before and after 099 (099 changes no invoice): report both figures'
  UNION ALL SELECT 43, '100 needs: public.set_archive_state is 028''s (or already 100''s); customers_in_use_guard (082) present',
    coalesce((SELECT CASE md5(regexp_replace(prosrc, '\s', '', 'g')) WHEN '4b31a2b95d2c7c52e9c31fe660a7e61b' THEN '028' WHEN '0b3bc80a57f0e0e16e4f0d7f42c5eccf' THEN '100' ELSE 'other' END
              FROM fn WHERE nspname = 'public' AND proname = 'set_archive_state'), 'missing')
    || ' / guard ' || CASE WHEN EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'customers_in_use_guard') THEN 'present' ELSE 'missing' END,
    '028 / guard present before 100, 100 / guard present after (other or missing: stop, 100 refuses to replace it)'
  UNION ALL SELECT 44, '101 needs: assert_privileged_aal, _session_membership, support_readonly_guard and the audit log (033, 036)',
    (to_regprocedure('public.assert_privileged_aal()') IS NOT NULL AND to_regprocedure('public._session_membership()') IS NOT NULL
     AND to_regprocedure('public.support_readonly_guard()') IS NOT NULL AND to_regclass('security_audit.audit_log') IS NOT NULL)::TEXT,
    'true (101 replaces no existing object; its tables are new)'
  UNION ALL SELECT 45, '102 needs: organization_settings_guard_nav 058''s, user_profiles_guard 012''s (or already 102''s); admin_login_is_protected (093). Needs no 099 or 101 object',
    coalesce((SELECT CASE md5(regexp_replace(prosrc, '\s', '', 'g')) WHEN 'a3524f981c1f7b122d0935c837408d0d' THEN '058' WHEN '99579bb09f2fcf9458103b3128af20c8' THEN '102' ELSE 'other' END
              FROM fn WHERE nspname = 'public' AND proname = 'organization_settings_guard_nav'), 'missing')
    || ' / ' || coalesce((SELECT CASE md5(regexp_replace(prosrc, '\s', '', 'g')) WHEN '4dd071f7e70fc10a633ad11f9f5c0180' THEN '012' WHEN '986ea8500279eb9724eae987797281a7' THEN '102' ELSE 'other' END
              FROM fn WHERE nspname = 'public' AND proname = 'user_profiles_guard'), 'missing')
    || ' / ' || CASE WHEN to_regprocedure('public.admin_login_is_protected(uuid)') IS NOT NULL THEN '093 present' ELSE '093 missing' END,
    '058 / 012 / 093 present before 102, 102 / 102 / 093 present after (other or missing: stop, 102 refuses to replace it)'
  UNION ALL SELECT 46, '103 needs: 101 applied; ai_helper_reserve and ai_helper_settle 101''s (or already 103''s)',
    coalesce((SELECT CASE md5(regexp_replace(prosrc, '\s', '', 'g')) WHEN '8b9a4ec9293a5b6f0ddc8e505822c84f' THEN '101' WHEN 'c75e470a73e4d0e7508a27125f6f9e9c' THEN '103' WHEN '972540e833a42bbb35ac5b670c56daa8' THEN '133' ELSE 'other' END
              FROM pg_proc WHERE oid = coalesce(to_regprocedure('public._ai_helper_reserve_own_key(text,integer,text,integer)'), to_regprocedure('public.ai_helper_reserve(text,integer,text,integer)'))), 'missing (101 not applied)')
    || ' / ' || coalesce((SELECT CASE md5(regexp_replace(prosrc, '\s', '', 'g')) WHEN 'cd5ac6d43f9a5ade20815a82ed123717' THEN '101' WHEN 'ca5166191666584107491f95ccce4702' THEN '103' WHEN '7e04d0ab645ec24dc0f0acb78c222702' THEN '133' ELSE 'other' END
              FROM fn WHERE nspname = 'public' AND proname = 'ai_helper_settle'), 'missing (101 not applied)'),
    '101 / 101 before 103, 103 / 103 after (133 / 133 once 133 is applied; missing: apply 101 first; other: stop, 103 refuses to replace it)'
  UNION ALL SELECT 47, '113 needs: public.reopen_job is 081''s (113 calls it for every reopen and replaces nothing)',
    coalesce((SELECT CASE md5(regexp_replace(prosrc, '\s', '', 'g')) WHEN '2fca7e7164a55f9f9e0744f8a0c6b50e' THEN '081' ELSE 'other' END
              FROM fn WHERE nspname = 'public' AND proname = 'reopen_job'), 'missing'),
    '081 before and after 113 (other or missing: stop and report)'
  UNION ALL SELECT 48, '107 needs: the integrations layer (084) and is_platform_admin / assert_platform_aal (036)',
    (to_regclass('public.integration_connections') IS NOT NULL AND to_regprocedure('public.integration_oauth_consume(uuid,uuid,text,text)') IS NOT NULL
     AND to_regprocedure('public.is_platform_admin()') IS NOT NULL AND to_regprocedure('public.assert_platform_aal()') IS NOT NULL)::TEXT,
    'true (107 replaces no existing function; it widens three provider checks to add microsoft and adds two tables)'
  UNION ALL SELECT 49, '119 needs: public.session_is_active is 017''s and _session_membership 036''s (or already 119''s); may read auth.users.banned_until',
    coalesce((SELECT CASE md5(regexp_replace(prosrc, '\s', '', 'g')) WHEN '19fe21959a87cd880feb0fb0190980eb' THEN '017' WHEN 'af6457cae4d8b89cd34b5963574fbe58' THEN '119' ELSE 'other' END
              FROM fn WHERE nspname = 'public' AND proname = 'session_is_active'), 'missing')
    || ' / ' || coalesce((SELECT CASE md5(regexp_replace(prosrc, '\s', '', 'g')) WHEN 'a15c6833cefc4b752ceafce0a10730b2' THEN '036' WHEN 'dd70574344856582b9819431b45e6c5c' THEN '119' WHEN '4fa415c7b3222def6c37e93353e804c2' THEN '121' ELSE 'other' END
              FROM fn WHERE nspname = 'public' AND proname = '_session_membership'), 'missing')
    || ' / ' || CASE WHEN EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'auth' AND table_name = 'users' AND column_name = 'banned_until')
                     THEN has_column_privilege(current_user, 'auth.users', 'banned_until', 'SELECT')::TEXT ELSE 'no banned_until column' END,
    '017 / 036 / true before 119, 119 / 119 / true after (119 / 121 / true once 121 is applied; other: stop, 119 refuses to replace it)'
  UNION ALL SELECT 50, '119 (informational): logins banned now that still hold an active membership (their open tokens stop working when 119 is applied)',
    CASE WHEN NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'auth' AND table_name = 'users' AND column_name = 'banned_until') THEN 'n/a'
         ELSE coalesce((xpath('/row/n/text()', query_to_xml($q$SELECT count(DISTINCT u.id) AS n FROM auth.users u JOIN public.organization_members m ON m.user_id = u.id
                WHERE u.banned_until > now() AND m.active$q$, FALSE, TRUE, '')))[1]::TEXT, '?') END,
    'informational: report the figure (119 changes no row; those people already cannot sign in)'
  UNION ALL SELECT 51, '105 (informational): issued invoices now written off / write-offs with no WRITE_OFF_INVOICE audit row (made by a direct update before 105, or imported)',
    CASE WHEN NOT EXISTS (SELECT 1 FROM col WHERE table_name = 'invoices' AND column_name = 'status') THEN 'n/a'
         ELSE coalesce((xpath('/row/n/text()', query_to_xml($q$SELECT count(*) || ' / ' || count(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM security_audit.audit_log a
                WHERE a.action = 'WRITE_OFF_INVOICE' AND a.entity_table = 'invoices' AND a.entity_id = i.id::TEXT)) AS n
                FROM public.invoices i WHERE lower(regexp_replace(coalesce(i.status, ''), '[^[:alpha:]]', '', 'g')) = 'writtenoff'$q$, FALSE, TRUE, '')))[1]::TEXT, '?') END,
    'informational, the same before and after 105 (105 changes no invoice): report both figures; from 105 a write-off is made only with Write off'
  UNION ALL SELECT 52, '121 needs: public._session_membership is 119''s (or already 121''s)',
    coalesce((SELECT CASE md5(regexp_replace(prosrc, '\s', '', 'g')) WHEN 'dd70574344856582b9819431b45e6c5c' THEN '119' WHEN '4fa415c7b3222def6c37e93353e804c2' THEN '121' WHEN 'a15c6833cefc4b752ceafce0a10730b2' THEN '036' ELSE 'other' END
              FROM fn WHERE nspname = 'public' AND proname = '_session_membership'), 'missing'),
    '119 before 121, 121 after (036: apply 119 first; other: stop, 121 refuses to replace it)'
  UNION ALL SELECT 53, '123 needs: quote_lifecycle_guard 076''s, create_sales_order_from_quote and revise_quote 068''s (or already 123''s)',
    coalesce((SELECT CASE md5(regexp_replace(prosrc, '\s', '', 'g')) WHEN '7aa38f2a95943427d522712998d84050' THEN '076' WHEN '3c01d528076221cdac11c72f7327ab02' THEN '123' ELSE 'other' END
              FROM fn WHERE nspname = 'public' AND proname = 'quote_lifecycle_guard'), 'missing')
    || ' / ' || coalesce((SELECT CASE md5(regexp_replace(prosrc, '\s', '', 'g')) WHEN 'ded57529317279dae221103631fe149a' THEN '068' WHEN 'a5371d31fde32e60ed7b2a23f40f1935' THEN '123' ELSE 'other' END
              FROM fn WHERE nspname = 'public' AND proname = 'create_sales_order_from_quote'), 'missing')
    || ' / ' || coalesce((SELECT CASE md5(regexp_replace(prosrc, '\s', '', 'g')) WHEN 'd8e9f57c47c98731e57d66b699f7273c' THEN '068' WHEN 'dd78b559c44bf1effdc7e61109e1500c' THEN '123' ELSE 'other' END
              FROM fn WHERE nspname = 'public' AND proname = 'revise_quote'), 'missing'),
    '076 / 068 / 068 before 123, 123 / 123 / 123 after (other: stop, 123 refuses to replace it)'
  UNION ALL SELECT 54, '124 needs: purchase_orders, quotes, jobs and enforce_same_org_parent; public.purchase_order_issue_lock is 076''s (or already 124''s)',
    (to_regclass('public.purchase_orders') IS NOT NULL AND to_regclass('public.quotes') IS NOT NULL AND to_regclass('public.jobs') IS NOT NULL
     AND to_regprocedure('public.enforce_same_org_parent()') IS NOT NULL)::TEXT
    || ' / ' || coalesce((SELECT CASE md5(regexp_replace(prosrc, '\s', '', 'g')) WHEN '27924815917836092f18d3dd58d87c23' THEN '076' WHEN '9f903e888bca6d55322cc877488c1019' THEN '124' ELSE 'other' END
              FROM fn WHERE nspname = 'public' AND proname = 'purchase_order_issue_lock'), 'missing'),
    'true / 076 before 124, true / 124 after (other: stop, 124 refuses to replace it)'
  UNION ALL SELECT 55, '133 needs: public.ai_helper_reserve and ai_helper_settle are 103''s (or already 133''s)',
    coalesce((SELECT CASE md5(regexp_replace(p.prosrc, '\s', '', 'g')) WHEN 'c75e470a73e4d0e7508a27125f6f9e9c' THEN '103' WHEN '972540e833a42bbb35ac5b670c56daa8' THEN '133' ELSE 'other' END
              FROM pg_proc p WHERE p.oid = coalesce(to_regprocedure('public._ai_helper_reserve_own_key(text,integer,text,integer)'), to_regprocedure('public.ai_helper_reserve(text,integer,text,integer)'))), 'missing')
    || ' / ' || coalesce((SELECT CASE md5(regexp_replace(p.prosrc, '\s', '', 'g')) WHEN 'ca5166191666584107491f95ccce4702' THEN '103' WHEN '7e04d0ab645ec24dc0f0acb78c222702' THEN '133' ELSE 'other' END
              FROM pg_proc p WHERE p.oid = to_regprocedure('public.ai_helper_settle(uuid,text,text,integer,text,jsonb)')), 'missing'),
    '103 / 103 before 133, 133 / 133 after (other: stop, 133 refuses to replace it)'
  UNION ALL SELECT 56, '134 needs: 101 and 103 applied (the AI helper tables and caller check; settle the service role''s only), then 133''s reserve, settle and purge',
    (to_regclass('public.ai_helper_settings') IS NOT NULL AND to_regclass('public.ai_helper_requests') IS NOT NULL
     AND to_regprocedure('public._ai_helper_caller(text[])') IS NOT NULL
     AND to_regprocedure('public.ai_helper_settle(uuid,text,text,integer,text,jsonb)') IS NOT NULL
     AND NOT has_function_privilege('authenticated', 'public.ai_helper_settle(uuid,text,text,integer,text,jsonb)', 'EXECUTE'))::TEXT
    || ' / ' || coalesce((SELECT CASE md5(regexp_replace(p.prosrc, '\s', '', 'g')) WHEN 'c75e470a73e4d0e7508a27125f6f9e9c' THEN '103' WHEN '972540e833a42bbb35ac5b670c56daa8' THEN '133' ELSE 'other' END
              FROM pg_proc p WHERE p.oid = coalesce(to_regprocedure('public._ai_helper_reserve_own_key(text,integer,text,integer)'), to_regprocedure('public.ai_helper_reserve(text,integer,text,integer)'))), 'missing')
    || ' / ' || coalesce((SELECT CASE md5(regexp_replace(p.prosrc, '\s', '', 'g')) WHEN 'ca5166191666584107491f95ccce4702' THEN '103' WHEN '7e04d0ab645ec24dc0f0acb78c222702' THEN '133' ELSE 'other' END
              FROM pg_proc p WHERE p.oid = to_regprocedure('public.ai_helper_settle(uuid,text,text,integer,text,jsonb)')), 'missing')
    || ' / ' || coalesce((SELECT CASE md5(regexp_replace(p.prosrc, '\s', '', 'g')) WHEN 'c4b0d7f39cec1f23c6bd1d5e31e59fa9' THEN '133' ELSE 'other' END
              FROM pg_proc p WHERE p.oid = to_regprocedure('public.ai_helper_purge_requests(integer)')), 'missing'),
    'true / 103 / 103 / missing before 133; true / 133 / 133 / 133 after 133 and after 134 (false or other: stop, 134 refuses to apply)'
  UNION ALL SELECT 57, '136 needs: organizations.require_admin_mfa (033), organization_members.support (036), is_api_role and assert_privileged_aal, and set_member_access / admin_set_company_access as 093 left them',
    (EXISTS (SELECT 1 FROM col WHERE table_name = 'organizations' AND column_name = 'require_admin_mfa') AND EXISTS (SELECT 1 FROM col WHERE table_name = 'organization_members' AND column_name = 'support')
     AND to_regprocedure('public.is_api_role()') IS NOT NULL AND to_regprocedure('public.assert_privileged_aal()') IS NOT NULL)::TEXT
    || ' / ' || coalesce((SELECT CASE md5(regexp_replace(p.prosrc, '\s', '', 'g')) WHEN '2fc2a6a96b80cc9f7a7f8baf9b67df04' THEN '093' ELSE 'other' END
              FROM pg_proc p WHERE p.oid = to_regprocedure('public.set_member_access(uuid, text, boolean, text, boolean, text[])')), 'missing')
    || ' / ' || coalesce((SELECT CASE md5(regexp_replace(p.prosrc, '\s', '', 'g')) WHEN '378818d240f26ff55595ff4168f7a40e' THEN '093' ELSE 'other' END
              FROM pg_proc p WHERE p.oid = to_regprocedure('public.admin_set_company_access(uuid, uuid, text, text, boolean, boolean)')), 'missing'),
    'true / 093 / 093 before 136 and after (false or other: stop, 136 refuses to apply)'
  UNION ALL SELECT 58, '137 needs: may create a trigger on auth.users (as 007 / 012); auth.users has the 5 columns it reads; stored passwords in Auth''s encrypted form; stored passwords that are not bcrypt cost 10 (information); the trigger password_change_ticket on auth.users (none, 137, no-op after the rollback, other)',
    has_table_privilege(current_user, 'auth.users', 'TRIGGER')::TEXT
    || ' / ' || (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'auth' AND table_name = 'users'
                 AND column_name IN ('id', 'encrypted_password', 'email_confirmed_at', 'invited_at', 'deleted_at'))::TEXT
    || ' / ' || (SELECT count(*) FROM auth.users u WHERE u.encrypted_password LIKE '{%')::TEXT
    || ' / ' || (SELECT count(*) FROM auth.users u WHERE coalesce(u.encrypted_password, '') <> '' AND u.encrypted_password !~ '^\$2[aby]\$10\$')::TEXT
    || ' / ' || coalesce((SELECT CASE WHEN t.tgfoid = to_regprocedure('public.auth_users_password_change_ticket()') AND t.tgtype = 19 AND t.tgenabled = 'O'
                                  THEN CASE md5(regexp_replace(p.prosrc, '\s', '', 'g')) WHEN '5fa1d17f4950cdf4e41c8a6fea67b2c5' THEN '137'
                                                                                         WHEN '9a9b6d9beba469441f646d038720863d' THEN 'no-op' ELSE 'other' END
                                  ELSE 'other' END
                          FROM pg_trigger t LEFT JOIN pg_proc p ON p.oid = t.tgfoid
                          WHERE t.tgrelid = 'auth.users'::regclass AND t.tgname = 'password_change_ticket'), 'none'),
    'true / 5 / 0 / any number / none before 137, 137 after it, no-op after its rollback (false, not 5, encrypted above 0 or other: stop, 137 refuses to apply)'
  UNION ALL SELECT 59, '156 needs: invoice number groups that differ only in capital letters / import_sliq_prepare / next_doc_number / import_sliq_reconcile_rows',
    (SELECT count(*) FROM (SELECT 1 FROM public.invoices i WHERE i.invoice_ref IS NOT NULL GROUP BY i.organization_id, lower(i.invoice_ref) HAVING count(DISTINCT i.invoice_ref) > 1) g)::TEXT
    || ' / ' || coalesce((SELECT CASE md5(regexp_replace(p.prosrc, '\s', '', 'g')) WHEN 'a35a5a70fac350a7e662dd28dd324d80' THEN '152' WHEN 'a06f5525bb6770dde21c4f9453b96207' THEN '156' ELSE 'other' END
              FROM pg_proc p WHERE p.oid = to_regprocedure('public.import_sliq_prepare(uuid,text,jsonb,text)')), 'missing')
    || ' / ' || coalesce((SELECT CASE md5(regexp_replace(p.prosrc, '\s', '', 'g')) WHEN 'c5af802da68d4236a36db71098036acf' THEN '078' WHEN '75dffec8a6b52c01267aa22a64802da0' THEN '156' ELSE 'other' END
              FROM pg_proc p WHERE p.oid = to_regprocedure('public.next_doc_number(text)')), 'missing')
    || ' / ' || coalesce((SELECT CASE md5(regexp_replace(p.prosrc, '\s', '', 'g')) WHEN '315952a95ce42c75078e94026069121b' THEN '152' WHEN '3288cdc2d98acba018c8e417bddd77bb' THEN '156' ELSE 'other' END
              FROM pg_proc p WHERE p.oid = to_regprocedure('public.import_sliq_reconcile_rows(uuid)')), 'missing'),
    '0 / 152 / 078 / 152 before 156; 0 / 156 / 156 / 156 after (any other count, other or missing: stop, 156 refuses; a count above 0 is decided by Rhys or PM with the read-only finder in the 156 release header)'
  UNION ALL SELECT 60, '157 needs: job locks missing (triggers and flag-naming workflows) / public.jobs_integrity_guard() / trigger jobs_zzz_integrity_guard / public.start_machine_run',
    (SELECT count(*) FROM (SELECT 1 FROM unnest(ARRAY['jobs_worksheet_version', 'jobs_worksheet_version_release', 'jobs_zz_drawing_revision', 'zzz_actor_stamp', 'ad_finish_kept', 'ac_finish_guard', 'jobs_rework_stage_guard']) AS tg
                WHERE NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = to_regclass('public.jobs') AND t.tgname = tg.tg AND NOT t.tgisinternal)
              UNION ALL SELECT 1 FROM (VALUES ('finish_job', 'tolra.finish_job'), ('reopen_job', 'quoteflow.job_reopen'), ('_reopen_job_signed_off', 'quoteflow.job_reopen'),
                  ('record_job_inspection', 'quoteflow.job_inspection'), ('fail_job_inspection', 'quoteflow.job_inspection'),
                  ('open_replacement_rework', 'quoteflow.job_rework'), ('finish_job_rework', 'quoteflow.job_rework')) AS f
                WHERE NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = f.column1 AND position(f.column2 IN p.prosrc) > 0)
              UNION ALL SELECT 1 WHERE to_regprocedure('public.has_org_role(text[])') IS NULL) m)::TEXT
    || ' / ' || coalesce((SELECT CASE md5(regexp_replace(p.prosrc, '\s', '', 'g')) WHEN '72b0718e820a59a960f01654b82c6d1d' THEN '157' ELSE 'other' END
              FROM pg_proc p WHERE p.oid = to_regprocedure('public.jobs_integrity_guard()')), 'absent')
    || ' / ' || coalesce((SELECT CASE WHEN t.tgfoid = to_regprocedure('public.jobs_integrity_guard()') AND t.tgtype = 23 AND t.tgattr::TEXT = '' AND t.tgnargs = 0 AND t.tgenabled = 'O' AND t.tgqual IS NULL THEN '157' ELSE 'other' END
              FROM pg_trigger t WHERE t.tgrelid = to_regclass('public.jobs') AND t.tgname = 'jobs_zzz_integrity_guard' AND NOT t.tgisinternal), 'absent')
    || ' / ' || coalesce((SELECT CASE md5(regexp_replace(p.prosrc, '\s', '', 'g')) WHEN '2147348075e8d7d38639bd11c9da0c30' THEN '049' WHEN 'e5a66b0a8b183e1f6a51927bca89953e' THEN '157' ELSE 'other' END
              FROM pg_proc p WHERE p.oid = to_regprocedure('public.start_machine_run(uuid,uuid[],uuid,timestamptz,boolean,text,jsonb,boolean)')), 'absent'),
    '0 / absent / absent / 049 before 157; 0 / 157 / 157 / 157 after (a count above 0, or other: stop, 157 refuses and changes nothing; absent / absent / 049 is the state before 157 and after its rollback; start_machine_run must be 049 or 157)'
  UNION ALL SELECT 61, '158 needs: pause_machine_run / finish_job',
    coalesce((SELECT CASE md5(regexp_replace(p.prosrc, '\s', '', 'g')) WHEN '2a172ae0576c14095bc1281294789894' THEN '044' WHEN 'b00c08c8ee4934428f278fa6beadde1b' THEN '158' ELSE 'other' END
              FROM pg_proc p WHERE p.oid = to_regprocedure('public.pause_machine_run(uuid,uuid[],uuid,timestamptz)')), 'missing')
    || ' / ' || coalesce((SELECT CASE md5(regexp_replace(p.prosrc, '\s', '', 'g')) WHEN '57e2b9a298fa8647a775f8e0a56bbe58' THEN '061' WHEN '154bb3fff8179ce2f26c1810f054e18f' THEN '158' ELSE 'other' END
              FROM pg_proc p WHERE p.oid = to_regprocedure('public.finish_job(uuid,uuid,timestamptz)')), 'missing'),
    '044 / 061 before 158; 158 / 158 after (other or missing: stop, 158 refuses)'
  UNION ALL SELECT 62, '159 needs: policy "job drawings org update" (UPDATE) / policy "job drawings org delete" (DELETE) on storage.objects, their texts (131 / 159 / other / missing each)',
    coalesce((SELECT CASE md5(coalesce(p.qual, '') || '|' || coalesce(p.with_check, '')) WHEN '76e489d7de7f079451629dc75177d894' THEN '131' WHEN '18b6c82111707e214f8aaa30c5b6e717' THEN '159' ELSE 'other' END
              FROM pg_policies p WHERE p.schemaname = 'storage' AND p.tablename = 'objects' AND p.policyname = 'job drawings org update'
                AND p.permissive = 'PERMISSIVE' AND p.cmd = 'UPDATE' AND p.roles::TEXT = '{authenticated}'), 'missing')
    || ' / ' || coalesce((SELECT CASE md5(coalesce(p.qual, '') || '|' || coalesce(p.with_check, '')) WHEN '2b7ec566b4506d9dc5918f7b02dd8374' THEN '131' WHEN 'a1f94f5b6390b515dc6714c2ca6f51b9' THEN '159' ELSE 'other' END
              FROM pg_policies p WHERE p.schemaname = 'storage' AND p.tablename = 'objects' AND p.policyname = 'job drawings org delete'
                AND p.permissive = 'PERMISSIVE' AND p.cmd = 'DELETE' AND p.roles::TEXT = '{authenticated}'), 'missing'),
    '131 / 131 before 159; 159 / 159 after (131 / 131 = absent, 159 / 159 = installed; any other reading is drifted: another text, missing (which also reads for a policy that is not the PERMISSIVE UPDATE or DELETE policy for exactly authenticated), or a MIX such as 159 / 131 or 131 / 159 (half installed): stop, 159 refuses and changes nothing; release 131 must be in place first; installed is judged by these two texts only, there is no comment. Production: this row, read only, must say 131 / 131 before any production migration)'
  UNION ALL SELECT 63, '160 needs: 113 reopen functions present / public.reopen_job body / reopen_job browser grants',
    (to_regclass('public.reopen_requests') IS NOT NULL AND to_regprocedure('public.reopen_preview(text,uuid)') IS NOT NULL
     AND to_regprocedure('public.reopen_record(text,uuid,text,text)') IS NOT NULL AND to_regprocedure('public.decide_reopen_request(uuid,text,text)') IS NOT NULL)::TEXT
    || ' / ' || coalesce((SELECT CASE md5(regexp_replace(prosrc, '\s', '', 'g')) WHEN '2fca7e7164a55f9f9e0744f8a0c6b50e' THEN '081' ELSE 'other' END
              FROM fn WHERE nspname = 'public' AND proname = 'reopen_job'), 'missing')
    || ' / ' || coalesce((SELECT CASE WHEN has_function_privilege('anon', x.o, 'EXECUTE') OR has_function_privilege('public', x.o, 'EXECUTE') THEN 'other'
                                      WHEN has_function_privilege('authenticated', x.o, 'EXECUTE') THEN '081' ELSE '160' END
              FROM (SELECT to_regprocedure('public.reopen_job(uuid,text)') AS o) x WHERE x.o IS NOT NULL), 'missing'),
    'true / 081 / 081 before 160; true / 081 / 160 after (false, other or missing: stop, 160 refuses; apply 113 first; once 160 is in place a re-run of 081''s release file stops at its first guard, because 099 replaced delivery_note_try_draft)'
  UNION ALL SELECT 64, '163 needs: 138 chase_steps with its guard / the helpers it calls / public.save_chase_steps_atomic state',
    (to_regclass('public.chase_steps') IS NOT NULL AND to_regclass('public.chase_pauses') IS NOT NULL
     AND (SELECT count(*) = 1 FROM pg_trigger t WHERE t.tgrelid = to_regclass('public.chase_steps') AND t.tgname = 'chase_steps_guard' AND t.tgenabled = 'O'))::TEXT
    || ' / ' || (to_regprocedure('public.assert_privileged_aal()') IS NOT NULL AND to_regprocedure('public.my_session()') IS NOT NULL
                 AND to_regprocedure('public.has_org_role(text[])') IS NOT NULL AND to_regprocedure('public.current_user_organization_id()') IS NOT NULL)::TEXT
    || ' / ' || coalesce((SELECT CASE WHEN NOT p.prosecdef AND p.proconfig = ARRAY['search_path=pg_catalog, public'] AND md5(regexp_replace(p.prosrc, '\s', '', 'g')) = '63145f3026fdc7db5dc1ba0a5928177a' THEN '163' ELSE 'other' END
              FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'save_chase_steps_atomic' LIMIT 1), 'absent'),
    'true / true / absent before 163; true / true / 163 after (anything else: stop, 163 refuses; apply 138 first). It needs nothing from 162 or any other release.'
  UNION ALL SELECT 65, '164 needs: 036 platform owner list, session company and audit helper / organizations.status allows closed / the two platform company functions state',
    (to_regprocedure('public.is_platform_admin()') IS NOT NULL AND to_regprocedure('public.assert_platform_aal()') IS NOT NULL AND to_regclass('security_audit.platform_admins') IS NOT NULL
     AND to_regclass('security_audit.session_company') IS NOT NULL AND to_regprocedure('security_audit.log_named_event(uuid,text,text,text,jsonb)') IS NOT NULL)::TEXT
    || ' / ' || EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conrelid = 'public.organizations'::regclass AND k.contype = 'c' AND pg_get_constraintdef(k.oid) LIKE '%closed%')::TEXT
    || ' / ' || coalesce((SELECT CASE WHEN p.prosecdef AND md5(regexp_replace(p.prosrc, '\s', '', 'g')) = 'ed9d541cde10b9a815eb8fce4eae238f'
                                          AND EXISTS (SELECT 1 FROM pg_proc q WHERE q.oid = to_regprocedure('public.platform_set_organization_status(uuid,text,text,text)') AND q.prosecdef AND md5(regexp_replace(q.prosrc, '\s', '', 'g')) = '4e4c0d80bc2b93a1656da5aeaa8eab8e') THEN '164' ELSE 'other' END
              FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'platform_company_overview' LIMIT 1), 'absent'),
    'true / true / absent before 164; true / true / 164 after (anything else: stop, 164 refuses; apply 036 first). It needs nothing from 156 to 163.'
  UNION ALL SELECT 66, '165 needs: organizations, user_profiles, organization_settings and the platform owner list / the helpers it calls / public.issues state',
    (to_regclass('public.organizations') IS NOT NULL AND to_regclass('public.user_profiles') IS NOT NULL AND to_regclass('public.organization_settings') IS NOT NULL
     AND to_regclass('security_audit.platform_admins') IS NOT NULL)::TEXT
    || ' / ' || (to_regprocedure('public.is_platform_admin()') IS NOT NULL AND to_regprocedure('public.assert_platform_aal()') IS NOT NULL
                 AND to_regprocedure('public.my_session()') IS NOT NULL AND to_regprocedure('public.current_user_organization_id()') IS NOT NULL)::TEXT
    || ' / ' || CASE WHEN to_regclass('public.issues') IS NULL AND to_regclass('public.issue_owner_notes') IS NULL
                      AND NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('raise_issue', 'platform_list_issues', 'platform_update_issue')) THEN 'absent'
                     WHEN (SELECT bool_or(pm.present) FROM post_release_markers pm WHERE pm.label = 'post-144 marker 165 owner_issues') THEN '165' ELSE 'other' END,
    'true / true / absent before 165; true / true / 165 after (anything else: stop, 165 refuses). It needs nothing from 162, 163 or 164 beyond the platform and session helpers.'
  UNION ALL SELECT 67, '167 needs: the platform owner helpers of 036 / 167 tables and functions state',
    (to_regclass('security_audit.platform_admins') IS NOT NULL AND to_regprocedure('public.is_platform_admin()') IS NOT NULL AND to_regprocedure('public.assert_platform_aal()') IS NOT NULL
     AND to_regprocedure('public.session_read_only()') IS NOT NULL)::TEXT
    || ' / ' || (SELECT CASE WHEN count(*) = 0 THEN 'absent' WHEN count(*) = 2 THEN 'tables' ELSE 'other' END FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relname IN ('platform_roadmap_items', 'platform_rollout_log') AND c.relkind = 'r')
    || ' / ' || (SELECT count(*)::TEXT FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('platform_rollout_log_guard','_platform_owner_check','platform_roadmap_list','platform_roadmap_save','platform_roadmap_move','platform_rollout_overview','platform_rollout_apply')),
    'true / absent / 0 before 167; true / tables / 7 after (anything else: stop, 167 refuses; apply 036 first). It needs nothing from 162, 163, 164, 165 or any other release.'
  UNION ALL SELECT 68, '170 needs: jobs and 045''s job_signoffs with the columns the guard reads / worksheet_custom state',
    (to_regclass('public.jobs') IS NOT NULL AND to_regclass('public.job_signoffs') IS NOT NULL
     AND (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'jobs' AND column_name IN ('id', 'job_no', 'worksheet_version')) = 3
     AND (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'job_signoffs' AND column_name IN ('job_id', 'worksheet_version', 'kind')) = 3)::TEXT
    || ' / ' || CASE WHEN NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'jobs' AND column_name = 'worksheet_custom')
                      AND to_regprocedure('public.jobs_worksheet_custom_lock()') IS NULL
                      AND NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = to_regclass('public.jobs') AND tgname = 'jobs_worksheet_custom_lock') THEN 'absent'
                     WHEN (SELECT bool_or(pm.present) FROM post_release_markers pm WHERE pm.label = 'post-144 marker 170 worksheet_custom') THEN '170' ELSE 'other' END,
    'true / absent before 170; true / 170 after (anything else: stop, 170 refuses). It needs nothing from 162 to 167 or any other release beyond 045.'
  UNION ALL SELECT 100 + row_number() OVER (), 'marker ' || migration,
    CASE WHEN present AND (migration <> '107 integrations connect' OR to_regprocedure('public.integration_invite_redeem(text,text,text)') IS NOT NULL
                           OR coalesce((SELECT pm.present FROM post_release_markers pm WHERE pm.label = 'post-144 marker 151 xero_invite_hardening'), FALSE))
         THEN 'applied' ELSE 'not applied' END,
    'before the release: 013 applied, 014 onwards as recorded in the sign-off; after: all applied'
  FROM markers
  UNION ALL SELECT 300 + row_number() OVER (ORDER BY label), label,
    CASE WHEN present THEN 'applied' WHEN label IN ('post-144 marker 153 document_customer_link', 'post-144 marker 154 customer_portal_signin') THEN 'not applied (before portal activation only)' ELSE 'not applied' END,
    CASE WHEN label = 'post-144 marker 153 document_customer_link' THEN 'One-time post-144 phase 153, after 152: required before customer portal activation, not for JNR core go-live (PM, 11 Nov 2026).'
    WHEN label = 'post-144 marker 154 customer_portal_signin' THEN 'One-time post-144 phase 154, after 153: customer portal sign-in; required before customer portal activation, not for JNR core go-live (PM, 12 Nov 2026).'
    WHEN label = 'post-144 marker 157 jobs_integrity_guard' THEN 'One-time post-144 phase 157, after 156 in the plan (155 reserved; its guard needs the job locks of 022 to 113 only): a recorded job start is kept and the first start is set only by Play, the bench Start or Finish (start_machine_run re-created), a job cannot be created with a start or finish time, a finish is set only by Finish, a workshop-only user cannot change a job''s customer or number or withdraw a passed inspection; row 60 first.'
    WHEN label = 'post-144 marker 156 invoice_ref_case' THEN 'One-time post-144 phase 156, after 154 in the plan (155 reserved; its guard needs 152 and 078 only): one invoice number per company whatever its capital letters; applied before the JNR SliQ import (row 59 first).'
    WHEN label = 'post-144 marker 158 machine_run_integrity' THEN 'One-time post-144 phase 158, after 157 (its guard needs 044, 051 and 061 only): a Pause or Finish that affects another operator''s open run or job time is recorded at the server''s time (row 61 first).'
    WHEN label = 'post-144 marker 159 drawings_update_roles' THEN 'One-time post-144 phase 159, after 158 in the plan: the browser roles can no longer update, replace or delete an object in the job-drawings bucket; installed is judged by the exact text of the two policies only, and a drifted state (any other text, missing, or one policy at each text) does not read as applied: row 62 tells absent (131 / 131) from installed (159 / 159) from drifted (anything else) (row 62 first).'
    WHEN label = 'post-144 marker 160 legacy_reopen_revoke' THEN 'One-time post-144 phase 160, after 159 in the plan: the older reopen function (public.reopen_job) can no longer be called from the browser; reopening goes through 113''s request and sign-off (row 63 first; needs 113).'
    WHEN label = 'post-144 marker 170 worksheet_custom' THEN 'One-time post-144 phase 170, after 167 in the plan: the worksheet builder''s per-job custom fields (jobs.worksheet_custom, default {}) and a guard that refuses changing them once the job''s current revision is signed off; needs 045 only; the builder stays off until a company switches it on (row 68 first). Rollback refuses while any job holds a custom value.'
    WHEN label = 'post-144 marker 167 roadmap_rollouts' THEN 'One-time post-144 phase 167, after 165 in the plan: the owner-only Roadmap list and Rollouts of the existing company switches (two tables, seven functions); needs 036 only; the screens stay off until PLATFORM_ROADMAP_ENABLED and PLATFORM_ROLLOUTS_ENABLED are exactly "true" (row 67 first).'
    WHEN label = 'post-144 marker 165 owner_issues' THEN 'One-time post-144 phase 165, after 164 in the plan: the issues table with Raise an issue for every signed-in person and the platform owner inbox (off by default: company marker issues:on, server flag OWNER_ISSUES_ENABLED); needs the platform and session helpers only (row 66 first).'
    WHEN label = 'post-144 marker 164 platform_companies' THEN 'One-time post-144 phase 164, after 163 in the plan: the platform owner''s Companies screen can count each company''s people, jobs and invoices and Close or Reopen a company (public.platform_company_overview, public.platform_set_organization_status); needs 036 only (row 65 first). Nothing is deleted.'
    WHEN label = 'post-144 marker 163 chase_steps_atomic' THEN 'One-time post-144 phase 163, after 160 in the plan: the chase steps screen saves all its steps in one database call (public.save_chase_steps_atomic); needs 138 only, nothing from 162 (row 64 first).'
    ELSE 'One-time post-144 phase: 145 N5 before 146 N2 before 147 C17 before 148 job costing before 149 Xero launch hold before 150 AI cap and key-off before 151 Xero invite hardening before 152 SliQ import route; all applied before go-live. Baseline replay intentionally runs first.' END FROM post_release_markers
  UNION ALL SELECT 400 + row_number() OVER (ORDER BY file), 'proposal file ' || file, disposition,
    'Explicitly accounted for; no proposal runs merely because preflight is read.' FROM proposal_files
)
SELECT check_name AS "check", value, expected FROM checks ORDER BY n;
