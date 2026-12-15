-- NEW, UNREVIEWED verify queries, written 15 Dec 2026, UNTESTED on any database: to be proven by the scratch rehearsal of p184 (supabase/proposals/p184_inbox_threading.rehearsal.md).
-- p184 (proposed release 184, inbox threading and triage; supabase/proposals/p184_inbox_threading.sql, rollback p184_inbox_threading.rollback.sql). Run AFTER p184 is applied
-- (including its post-COMMIT step: the VALIDATE CONSTRAINT lines and the six indexes). Read only: every row should be TRUE (27).
-- Inputs: none. Outputs: one row per check (check_name, ok). Must not change anything: this file only reads the catalogue (no function of p184 is called, no table is read).
-- Every check is derived from what the proposal SQL creates. Function bodies are not fingerprinted. A missing object gives FALSE, not NULL.
-- "The release turned nothing on" means only p184's own writes: p184 never writes organization_settings (only inbox_flow_on reads hidden_nav). It does NOT say
-- that no company has 'inbox-flow:on': a scratch company may have set it by hand. A catalogue query cannot prove what was written once.
SELECT 'inbound_emails has the nine new columns with p184''s types' AS check_name,
       (SELECT count(*) FROM (VALUES ('kind', 'text'), ('sort_status', 'text'), ('conversation_id', 'text'), ('in_reply_to', 'text'), ('reference_ids', 'text[]'),
                                    ('has_attachments', 'boolean'), ('matched_customer_id', 'uuid'), ('answers_history_id', 'uuid'), ('linked_invoice_id', 'uuid')) v(col, typ)
         JOIN pg_catalog.pg_attribute a ON a.attrelid = to_regclass('public.inbound_emails') AND a.attname = v.col AND NOT a.attisdropped AND a.attnum > 0
          AND pg_catalog.format_type(a.atttypid, a.atttypmod) = v.typ) = 9 AS ok
UNION ALL SELECT 'email_history has the six new columns with p184''s types',
       (SELECT count(*) FROM (VALUES ('internet_message_id', 'text'), ('conversation_id', 'text'), ('sent_message_id', 'text'), ('delivery_status', 'text'),
                                    ('delivery_reason', 'text'), ('bounce_email_id', 'uuid')) v(col, typ)
         JOIN pg_catalog.pg_attribute a ON a.attrelid = to_regclass('public.email_history') AND a.attname = v.col AND NOT a.attisdropped AND a.attnum > 0
          AND pg_catalog.format_type(a.atttypid, a.atttypmod) = v.typ) = 6
UNION ALL SELECT 'the four foreign keys exist: customers, email_history, invoices, inbound_emails, each ON DELETE SET NULL',
       (SELECT count(*) FROM (VALUES ('public.inbound_emails', 'inbound_emails_matched_customer_id_fkey', 'public.customers'),
                                    ('public.inbound_emails', 'inbound_emails_answers_history_id_fkey', 'public.email_history'),
                                    ('public.inbound_emails', 'inbound_emails_linked_invoice_id_fkey', 'public.invoices'),
                                    ('public.email_history', 'email_history_bounce_email_id_fkey', 'public.inbound_emails')) v(tbl, con, ref)
         JOIN pg_catalog.pg_constraint c ON c.conrelid = to_regclass(v.tbl) AND c.conname = v.con AND c.contype = 'f' AND c.confrelid = to_regclass(v.ref) AND c.confdeltype = 'n') = 4
UNION ALL SELECT 'the five CHECK constraints exist (kind, sort_status, thread ids, invoice link on inbound_emails; delivery on email_history)',
       (SELECT count(*) FROM (VALUES ('public.inbound_emails', 'inbound_emails_kind_check'), ('public.inbound_emails', 'inbound_emails_sort_status_check'),
                                    ('public.inbound_emails', 'inbound_emails_thread_ids_check'), ('public.inbound_emails', 'inbound_emails_invoice_link_check'),
                                    ('public.email_history', 'email_history_delivery_check')) v(tbl, con)
         JOIN pg_catalog.pg_constraint c ON c.conrelid = to_regclass(v.tbl) AND c.conname = v.con AND c.contype = 'c') = 5
UNION ALL SELECT 'all nine new constraints are validated (the post-COMMIT VALIDATE CONSTRAINT step was run)',
       (SELECT count(*) FROM (VALUES ('public.inbound_emails', 'inbound_emails_matched_customer_id_fkey'), ('public.inbound_emails', 'inbound_emails_answers_history_id_fkey'),
                                    ('public.inbound_emails', 'inbound_emails_linked_invoice_id_fkey'), ('public.email_history', 'email_history_bounce_email_id_fkey'),
                                    ('public.inbound_emails', 'inbound_emails_kind_check'), ('public.inbound_emails', 'inbound_emails_sort_status_check'),
                                    ('public.inbound_emails', 'inbound_emails_thread_ids_check'), ('public.inbound_emails', 'inbound_emails_invoice_link_check'),
                                    ('public.email_history', 'email_history_delivery_check')) v(tbl, con)
         JOIN pg_catalog.pg_constraint c ON c.conrelid = to_regclass(v.tbl) AND c.conname = v.con AND c.convalidated) = 9
UNION ALL SELECT 'the kind check lists exactly the 17 kinds and the sort_status check lists to_sort, sorted, ignored',
       coalesce((SELECT count(*) FROM (VALUES ('rfq'), ('reply'), ('customer_po'), ('acceptance'), ('chaser'), ('complaint'), ('drawing_revision'), ('remittance'), ('supplier_quote'),
                                              ('supplier_invoice'), ('supplier_delivery_note'), ('material_cert'), ('supplier'), ('bounce'), ('auto_reply'), ('system'), ('unsure')) k(v)
                  WHERE position('''' || k.v || '''' IN (SELECT pg_catalog.pg_get_constraintdef(c.oid) FROM pg_catalog.pg_constraint c
                                                          WHERE c.conrelid = to_regclass('public.inbound_emails') AND c.conname = 'inbound_emails_kind_check')) > 0), 0) = 17
       AND coalesce((SELECT count(*) FROM (VALUES ('to_sort'), ('sorted'), ('ignored')) k(v)
                  WHERE position('''' || k.v || '''' IN (SELECT pg_catalog.pg_get_constraintdef(c.oid) FROM pg_catalog.pg_constraint c
                                                          WHERE c.conrelid = to_regclass('public.inbound_emails') AND c.conname = 'inbound_emails_sort_status_check')) > 0), 0) = 3
UNION ALL SELECT 'the six triggers exist on the right tables, enabled, BEFORE, row level',
       (SELECT count(*) FROM (VALUES ('public.inbound_emails', 'zz_same_org_matched_customer_id'), ('public.inbound_emails', 'zz_same_org_answers_history_id'),
                                    ('public.inbound_emails', 'zz_same_org_linked_invoice_id'), ('public.inbound_emails', 'zy_inbound_email_link_replaces_invoice'),
                                    ('public.email_history', 'zz_same_org_bounce_email_id'), ('public.email_history', 'zz_email_history_thread_guard')) v(tbl, trg)
         JOIN pg_catalog.pg_trigger t ON t.tgrelid = to_regclass(v.tbl) AND t.tgname = v.trg AND NOT t.tgisinternal AND t.tgenabled = 'O'
          AND (t.tgtype & 1) = 1 AND (t.tgtype & 2) = 2) = 6
UNION ALL SELECT 'the four same-company triggers call enforce_same_org_parent; the other two call p184''s own trigger functions',
       (SELECT count(*) FROM (VALUES ('public.inbound_emails', 'zz_same_org_matched_customer_id', 'public.enforce_same_org_parent()'),
                                    ('public.inbound_emails', 'zz_same_org_answers_history_id', 'public.enforce_same_org_parent()'),
                                    ('public.inbound_emails', 'zz_same_org_linked_invoice_id', 'public.enforce_same_org_parent()'),
                                    ('public.email_history', 'zz_same_org_bounce_email_id', 'public.enforce_same_org_parent()'),
                                    ('public.inbound_emails', 'zy_inbound_email_link_replaces_invoice', 'public.inbound_email_link_replaces_invoice()'),
                                    ('public.email_history', 'zz_email_history_thread_guard', 'public.email_history_thread_guard()')) v(tbl, trg, fn)
         JOIN pg_catalog.pg_trigger t ON t.tgrelid = to_regclass(v.tbl) AND t.tgname = v.trg AND t.tgfoid = to_regprocedure(v.fn)) = 6
UNION ALL SELECT 'the six partial indexes exist on the right tables and are valid',
       (SELECT count(*) FROM (VALUES ('public.inbound_emails', 'idx_inbound_emails_conversation'), ('public.inbound_emails', 'idx_inbound_emails_to_sort'),
                                    ('public.inbound_emails', 'idx_inbound_emails_linked_invoice'), ('public.inbound_emails', 'idx_inbound_emails_answers'),
                                    ('public.email_history', 'idx_email_history_internet_id'), ('public.email_history', 'idx_email_history_conversation')) v(tbl, idx)
         JOIN pg_catalog.pg_class ic ON ic.relnamespace = 'public'::regnamespace AND ic.relname = v.idx AND ic.relkind = 'i'
         JOIN pg_catalog.pg_index i ON i.indexrelid = ic.oid AND i.indrelid = to_regclass(v.tbl) AND i.indisvalid AND i.indpred IS NOT NULL) = 6
UNION ALL SELECT 'the seven new functions exist, exactly one of each name in public',
       (SELECT count(*) FROM (VALUES ('inbox_flow_on'), ('mailbox_record_inbound_v2'), ('record_sent_ids'), ('sort_inbound_email'), ('clear_not_delivered'),
                                    ('email_history_thread_guard'), ('inbound_email_link_replaces_invoice')) v(n)
         WHERE (SELECT count(*) FROM pg_catalog.pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = v.n) = 1) = 7
UNION ALL SELECT 'the functions have p184''s signatures (v2 takes the 20 arguments)',
       to_regprocedure('public.inbox_flow_on(uuid)') IS NOT NULL
       AND to_regprocedure('public.mailbox_record_inbound_v2(uuid,text,text,text,text,text,timestamp with time zone,text,text,text,text,text,text[],boolean,text,text,text,text,text,text)') IS NOT NULL
       AND to_regprocedure('public.record_sent_ids(uuid,uuid,text,text,text)') IS NOT NULL
       AND to_regprocedure('public.sort_inbound_email(uuid,text)') IS NOT NULL
       AND to_regprocedure('public.clear_not_delivered(uuid)') IS NOT NULL
       AND to_regprocedure('public.email_history_thread_guard()') IS NOT NULL
       AND to_regprocedure('public.inbound_email_link_replaces_invoice()') IS NOT NULL
UNION ALL SELECT 'return types and languages: inbox_flow_on boolean/sql, record_sent_ids boolean, v2/sort/clear jsonb, both guards trigger, all plpgsql except inbox_flow_on',
       coalesce((SELECT p.prorettype = 'boolean'::regtype AND l.lanname = 'sql' FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_language l ON l.oid = p.prolang WHERE p.oid = to_regprocedure('public.inbox_flow_on(uuid)')), FALSE)
       AND coalesce((SELECT p.prorettype = 'boolean'::regtype AND l.lanname = 'plpgsql' FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_language l ON l.oid = p.prolang WHERE p.oid = to_regprocedure('public.record_sent_ids(uuid,uuid,text,text,text)')), FALSE)
       AND coalesce((SELECT p.prorettype = 'jsonb'::regtype AND l.lanname = 'plpgsql' FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_language l ON l.oid = p.prolang
                      WHERE p.oid = to_regprocedure('public.mailbox_record_inbound_v2(uuid,text,text,text,text,text,timestamp with time zone,text,text,text,text,text,text[],boolean,text,text,text,text,text,text)')), FALSE)
       AND coalesce((SELECT p.prorettype = 'jsonb'::regtype AND l.lanname = 'plpgsql' FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_language l ON l.oid = p.prolang WHERE p.oid = to_regprocedure('public.sort_inbound_email(uuid,text)')), FALSE)
       AND coalesce((SELECT p.prorettype = 'jsonb'::regtype AND l.lanname = 'plpgsql' FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_language l ON l.oid = p.prolang WHERE p.oid = to_regprocedure('public.clear_not_delivered(uuid)')), FALSE)
       AND coalesce((SELECT p.prorettype = 'trigger'::regtype AND l.lanname = 'plpgsql' FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_language l ON l.oid = p.prolang WHERE p.oid = to_regprocedure('public.email_history_thread_guard()')), FALSE)
       AND coalesce((SELECT p.prorettype = 'trigger'::regtype AND l.lanname = 'plpgsql' FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_language l ON l.oid = p.prolang WHERE p.oid = to_regprocedure('public.inbound_email_link_replaces_invoice()')), FALSE)
UNION ALL SELECT 'volatility: inbox_flow_on is STABLE; v2, record_sent_ids, sort_inbound_email and clear_not_delivered are VOLATILE',
       coalesce((SELECT p.provolatile = 's' FROM pg_catalog.pg_proc p WHERE p.oid = to_regprocedure('public.inbox_flow_on(uuid)')), FALSE)
       AND coalesce((SELECT p.provolatile = 'v' FROM pg_catalog.pg_proc p
                      WHERE p.oid = to_regprocedure('public.mailbox_record_inbound_v2(uuid,text,text,text,text,text,timestamp with time zone,text,text,text,text,text,text[],boolean,text,text,text,text,text,text)')), FALSE)
       AND coalesce((SELECT p.provolatile = 'v' FROM pg_catalog.pg_proc p WHERE p.oid = to_regprocedure('public.record_sent_ids(uuid,uuid,text,text,text)')), FALSE)
       AND coalesce((SELECT p.provolatile = 'v' FROM pg_catalog.pg_proc p WHERE p.oid = to_regprocedure('public.sort_inbound_email(uuid,text)')), FALSE)
       AND coalesce((SELECT p.provolatile = 'v' FROM pg_catalog.pg_proc p WHERE p.oid = to_regprocedure('public.clear_not_delivered(uuid)')), FALSE)
UNION ALL SELECT 'the five server and person functions are SECURITY DEFINER',
       (SELECT count(*) FROM pg_catalog.pg_proc p
         WHERE p.oid IN (to_regprocedure('public.inbox_flow_on(uuid)'),
                         to_regprocedure('public.mailbox_record_inbound_v2(uuid,text,text,text,text,text,timestamp with time zone,text,text,text,text,text,text[],boolean,text,text,text,text,text,text)'),
                         to_regprocedure('public.record_sent_ids(uuid,uuid,text,text,text)'), to_regprocedure('public.sort_inbound_email(uuid,text)'),
                         to_regprocedure('public.clear_not_delivered(uuid)')) AND p.prosecdef) = 5
UNION ALL SELECT 'the two trigger functions are not SECURITY DEFINER (the proposal declares neither)',
       coalesce((SELECT NOT p.prosecdef FROM pg_catalog.pg_proc p WHERE p.oid = to_regprocedure('public.email_history_thread_guard()')), FALSE)
       AND coalesce((SELECT NOT p.prosecdef FROM pg_catalog.pg_proc p WHERE p.oid = to_regprocedure('public.inbound_email_link_replaces_invoice()')), FALSE)
UNION ALL SELECT 'all seven functions pin search_path = pg_catalog, public',
       (SELECT count(*) FROM pg_catalog.pg_proc p
         WHERE p.oid IN (to_regprocedure('public.inbox_flow_on(uuid)'),
                         to_regprocedure('public.mailbox_record_inbound_v2(uuid,text,text,text,text,text,timestamp with time zone,text,text,text,text,text,text[],boolean,text,text,text,text,text,text)'),
                         to_regprocedure('public.record_sent_ids(uuid,uuid,text,text,text)'), to_regprocedure('public.sort_inbound_email(uuid,text)'),
                         to_regprocedure('public.clear_not_delivered(uuid)'), to_regprocedure('public.email_history_thread_guard()'),
                         to_regprocedure('public.inbound_email_link_replaces_invoice()'))
           AND EXISTS (SELECT 1 FROM unnest(p.proconfig) cfg WHERE replace(cfg, ' ', '') = 'search_path=pg_catalog,public')) = 7
UNION ALL SELECT 'inbox_flow_on: service role only (anon, authenticated and PUBLIC cannot run it)',
       coalesce(has_function_privilege('service_role', to_regprocedure('public.inbox_flow_on(uuid)'), 'EXECUTE'), FALSE)
       AND NOT coalesce(has_function_privilege('anon', to_regprocedure('public.inbox_flow_on(uuid)'), 'EXECUTE'), TRUE)
       AND NOT coalesce(has_function_privilege('authenticated', to_regprocedure('public.inbox_flow_on(uuid)'), 'EXECUTE'), TRUE)
       AND NOT coalesce(has_function_privilege('public', to_regprocedure('public.inbox_flow_on(uuid)'), 'EXECUTE'), TRUE)
UNION ALL SELECT 'mailbox_record_inbound_v2: service role only',
       coalesce(has_function_privilege('service_role', to_regprocedure('public.mailbox_record_inbound_v2(uuid,text,text,text,text,text,timestamp with time zone,text,text,text,text,text,text[],boolean,text,text,text,text,text,text)'), 'EXECUTE'), FALSE)
       AND NOT coalesce(has_function_privilege('anon', to_regprocedure('public.mailbox_record_inbound_v2(uuid,text,text,text,text,text,timestamp with time zone,text,text,text,text,text,text[],boolean,text,text,text,text,text,text)'), 'EXECUTE'), TRUE)
       AND NOT coalesce(has_function_privilege('authenticated', to_regprocedure('public.mailbox_record_inbound_v2(uuid,text,text,text,text,text,timestamp with time zone,text,text,text,text,text,text[],boolean,text,text,text,text,text,text)'), 'EXECUTE'), TRUE)
       AND NOT coalesce(has_function_privilege('public', to_regprocedure('public.mailbox_record_inbound_v2(uuid,text,text,text,text,text,timestamp with time zone,text,text,text,text,text,text[],boolean,text,text,text,text,text,text)'), 'EXECUTE'), TRUE)
UNION ALL SELECT 'record_sent_ids: service role only',
       coalesce(has_function_privilege('service_role', to_regprocedure('public.record_sent_ids(uuid,uuid,text,text,text)'), 'EXECUTE'), FALSE)
       AND NOT coalesce(has_function_privilege('anon', to_regprocedure('public.record_sent_ids(uuid,uuid,text,text,text)'), 'EXECUTE'), TRUE)
       AND NOT coalesce(has_function_privilege('authenticated', to_regprocedure('public.record_sent_ids(uuid,uuid,text,text,text)'), 'EXECUTE'), TRUE)
       AND NOT coalesce(has_function_privilege('public', to_regprocedure('public.record_sent_ids(uuid,uuid,text,text,text)'), 'EXECUTE'), TRUE)
UNION ALL SELECT 'sort_inbound_email: signed-in users can run it; anon and PUBLIC cannot',
       coalesce(has_function_privilege('authenticated', to_regprocedure('public.sort_inbound_email(uuid,text)'), 'EXECUTE'), FALSE)
       AND NOT coalesce(has_function_privilege('anon', to_regprocedure('public.sort_inbound_email(uuid,text)'), 'EXECUTE'), TRUE)
       AND NOT coalesce(has_function_privilege('public', to_regprocedure('public.sort_inbound_email(uuid,text)'), 'EXECUTE'), TRUE)
UNION ALL SELECT 'clear_not_delivered: signed-in users can run it; anon and PUBLIC cannot',
       coalesce(has_function_privilege('authenticated', to_regprocedure('public.clear_not_delivered(uuid)'), 'EXECUTE'), FALSE)
       AND NOT coalesce(has_function_privilege('anon', to_regprocedure('public.clear_not_delivered(uuid)'), 'EXECUTE'), TRUE)
       AND NOT coalesce(has_function_privilege('public', to_regprocedure('public.clear_not_delivered(uuid)'), 'EXECUTE'), TRUE)
UNION ALL SELECT 'the two trigger functions have no anon, authenticated or PUBLIC caller',
       to_regprocedure('public.email_history_thread_guard()') IS NOT NULL AND to_regprocedure('public.inbound_email_link_replaces_invoice()') IS NOT NULL
       AND NOT coalesce(has_function_privilege('anon', to_regprocedure('public.email_history_thread_guard()'), 'EXECUTE'), TRUE)
       AND NOT coalesce(has_function_privilege('authenticated', to_regprocedure('public.email_history_thread_guard()'), 'EXECUTE'), TRUE)
       AND NOT coalesce(has_function_privilege('public', to_regprocedure('public.email_history_thread_guard()'), 'EXECUTE'), TRUE)
       AND NOT coalesce(has_function_privilege('anon', to_regprocedure('public.inbound_email_link_replaces_invoice()'), 'EXECUTE'), TRUE)
       AND NOT coalesce(has_function_privilege('authenticated', to_regprocedure('public.inbound_email_link_replaces_invoice()'), 'EXECUTE'), TRUE)
       AND NOT coalesce(has_function_privilege('public', to_regprocedure('public.inbound_email_link_replaces_invoice()'), 'EXECUTE'), TRUE)
UNION ALL SELECT 'the older function it sits beside is untouched and present: mailbox_record_inbound (127, 9 arguments)',
       to_regprocedure('public.mailbox_record_inbound(uuid,text,text,text,text,text,timestamp with time zone,text,text)') IS NOT NULL
UNION ALL SELECT 'the things p184 needs exist (125''s link_status and link_inbound_email, 127''s mailbox_sync_due, 015''s enforce_same_org_parent and the audit and section helpers)',
       EXISTS (SELECT 1 FROM pg_catalog.pg_attribute a WHERE a.attrelid = to_regclass('public.inbound_emails') AND a.attname = 'link_status' AND NOT a.attisdropped)
       AND to_regprocedure('public.link_inbound_email(uuid,text,uuid,text,text)') IS NOT NULL AND to_regprocedure('public.mailbox_sync_due(uuid)') IS NOT NULL
       AND to_regprocedure('public.enforce_same_org_parent()') IS NOT NULL AND to_regprocedure('public.assert_privileged_aal()') IS NOT NULL
       AND to_regprocedure('public._session_membership()') IS NOT NULL AND to_regprocedure('public.section_allowed(text)') IS NOT NULL
       AND to_regprocedure('security_audit.log_named_event(uuid,text,text,text,jsonb)') IS NOT NULL AND to_regclass('public.organization_settings') IS NOT NULL
UNION ALL SELECT 'the release itself turned nothing on: inbox_flow_on is STABLE (so it cannot write) and no other p184 function mentions hidden_nav',
       coalesce((SELECT p.provolatile = 's' FROM pg_catalog.pg_proc p WHERE p.oid = to_regprocedure('public.inbox_flow_on(uuid)')), FALSE)
       AND (SELECT count(*) FROM pg_catalog.pg_proc p
             WHERE p.oid IN (to_regprocedure('public.mailbox_record_inbound_v2(uuid,text,text,text,text,text,timestamp with time zone,text,text,text,text,text,text[],boolean,text,text,text,text,text,text)'),
                             to_regprocedure('public.record_sent_ids(uuid,uuid,text,text,text)'), to_regprocedure('public.sort_inbound_email(uuid,text)'),
                             to_regprocedure('public.clear_not_delivered(uuid)'), to_regprocedure('public.email_history_thread_guard()'),
                             to_regprocedure('public.inbound_email_link_replaces_invoice()'))
               AND position('hidden_nav' IN p.prosrc) > 0) = 0
UNION ALL SELECT 'the release added no trigger to organization_settings (p184 creates none there), so it cannot write a company marker by trigger',
       to_regclass('public.organization_settings') IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger t WHERE t.tgrelid = to_regclass('public.organization_settings') AND NOT t.tgisinternal
                         AND t.tgfoid IN (to_regprocedure('public.email_history_thread_guard()'), to_regprocedure('public.inbound_email_link_replaces_invoice()'),
                                          to_regprocedure('public.inbox_flow_on(uuid)')))
UNION ALL SELECT 'the browser guard trigger on email_history fires on both INSERT and UPDATE',
       coalesce((SELECT (t.tgtype & 4) = 4 AND (t.tgtype & 16) = 16 FROM pg_catalog.pg_trigger t WHERE t.tgrelid = to_regclass('public.email_history') AND t.tgname = 'zz_email_history_thread_guard' AND NOT t.tgisinternal), FALSE);
