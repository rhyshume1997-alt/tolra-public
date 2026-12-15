-- NEW, UNREVIEWED verify queries, written 15 Dec 2026, UNTESTED on any database: to be proven by the scratch rehearsal of p186 (supabase/proposals/p186_inbound_email_record_links.rehearsal.md).
-- p186 (proposed release 186, e-mail linked to any record; supabase/proposals/p186_inbound_email_record_links.sql, rollback p186_inbound_email_record_links.rollback.sql). Run AFTER p186 is applied
-- (and after p184, which it needs). Read only: every row should be TRUE (24).
-- Inputs: none. Outputs: one row per check (check_name, ok). Must not change anything: this file only reads the catalogue (no function of p186 is called, no table is read).
-- Every check is derived from what the proposal SQL creates. Function bodies are not fingerprinted. A missing object gives FALSE, not NULL.
-- "The release turned nothing on" means only p186's own writes: p186 never writes organization_settings (it only calls p184's inbox_flow_on). It does NOT say
-- that no company has 'inbox-flow:on': a scratch company may have set it by hand. A catalogue query cannot prove what was written once.
SELECT 'the link table exists as an ordinary table with row security on' AS check_name,
       coalesce((SELECT c.relkind = 'r' AND c.relrowsecurity FROM pg_catalog.pg_class c WHERE c.oid = to_regclass('public.inbound_email_record_links')), FALSE) AS ok
UNION ALL SELECT 'the nine columns exist with p186''s types',
       (SELECT count(*) FROM (VALUES ('id', 'uuid'), ('organization_id', 'uuid'), ('inbound_email_id', 'uuid'), ('record_type', 'text'), ('record_id', 'uuid'), ('link_status', 'text'),
                                    ('created_by', 'uuid'), ('created_at', 'timestamp with time zone'), ('updated_at', 'timestamp with time zone')) v(col, typ)
         JOIN pg_catalog.pg_attribute a ON a.attrelid = to_regclass('public.inbound_email_record_links') AND a.attname = v.col AND NOT a.attisdropped AND a.attnum > 0
          AND pg_catalog.format_type(a.atttypid, a.atttypmod) = v.typ) = 9
UNION ALL SELECT 'every column is NOT NULL except created_by',
       (SELECT count(*) FROM (VALUES ('id', TRUE), ('organization_id', TRUE), ('inbound_email_id', TRUE), ('record_type', TRUE), ('record_id', TRUE), ('link_status', TRUE),
                                    ('created_by', FALSE), ('created_at', TRUE), ('updated_at', TRUE)) v(col, nn)
         JOIN pg_catalog.pg_attribute a ON a.attrelid = to_regclass('public.inbound_email_record_links') AND a.attname = v.col AND NOT a.attisdropped AND a.attnum > 0
          AND a.attnotnull = v.nn) = 9
UNION ALL SELECT 'link_status defaults to manual',
       coalesce((SELECT position('''manual''' IN pg_catalog.pg_get_expr(d.adbin, d.adrelid)) > 0 FROM pg_catalog.pg_attrdef d
                  WHERE d.adrelid = to_regclass('public.inbound_email_record_links')
                    AND d.adnum = (SELECT a.attnum FROM pg_catalog.pg_attribute a WHERE a.attrelid = d.adrelid AND a.attname = 'link_status')), FALSE)
UNION ALL SELECT 'primary key on id and unique (inbound_email_id, record_type, record_id) exist',
       coalesce((SELECT count(*) = 1 FROM pg_catalog.pg_constraint c WHERE c.conrelid = to_regclass('public.inbound_email_record_links') AND c.contype = 'p'
                   AND pg_catalog.pg_get_constraintdef(c.oid) = 'PRIMARY KEY (id)'), FALSE)
       AND coalesce((SELECT count(*) = 1 FROM pg_catalog.pg_constraint c WHERE c.conrelid = to_regclass('public.inbound_email_record_links') AND c.conname = 'inbound_email_record_links_unique' AND c.contype = 'u'
                       AND pg_catalog.pg_get_constraintdef(c.oid) = 'UNIQUE (inbound_email_id, record_type, record_id)'), FALSE)
UNION ALL SELECT 'foreign keys: organization (cascade), inbound e-mail (cascade), created_by to auth.users (set null)',
       (SELECT count(*) FROM pg_catalog.pg_constraint c
         WHERE c.conrelid = to_regclass('public.inbound_email_record_links') AND c.contype = 'f'
           AND ((c.confrelid = to_regclass('public.organizations') AND c.confdeltype = 'c' AND pg_catalog.pg_get_constraintdef(c.oid) LIKE 'FOREIGN KEY (organization_id)%')
             OR (c.confrelid = to_regclass('public.inbound_emails') AND c.confdeltype = 'c' AND pg_catalog.pg_get_constraintdef(c.oid) LIKE 'FOREIGN KEY (inbound_email_id)%')
             OR (c.confrelid = to_regclass('auth.users') AND c.confdeltype = 'n' AND pg_catalog.pg_get_constraintdef(c.oid) LIKE 'FOREIGN KEY (created_by)%'))) = 3
UNION ALL SELECT 'the type check lists exactly the 11 record types and the status check lists manual and suggested',
       coalesce((SELECT count(*) FROM (VALUES ('rfq'), ('quote'), ('invoice'), ('purchase_order'), ('job'), ('sales_order'), ('delivery_note'), ('credit_note'), ('ncr'), ('customer'), ('supplier')) k(v)
                  WHERE position('''' || k.v || '''' IN (SELECT pg_catalog.pg_get_constraintdef(c.oid) FROM pg_catalog.pg_constraint c
                                                          WHERE c.conrelid = to_regclass('public.inbound_email_record_links') AND c.conname = 'inbound_email_record_links_type_check' AND c.contype = 'c')) > 0), 0) = 11
       AND coalesce((SELECT count(*) FROM (VALUES ('manual'), ('suggested')) k(v)
                  WHERE position('''' || k.v || '''' IN (SELECT pg_catalog.pg_get_constraintdef(c.oid) FROM pg_catalog.pg_constraint c
                                                          WHERE c.conrelid = to_regclass('public.inbound_email_record_links') AND c.conname = 'inbound_email_record_links_status_check' AND c.contype = 'c')) > 0), 0) = 2
UNION ALL SELECT 'the two lookup indexes exist and are valid',
       (SELECT count(*) FROM (VALUES ('idx_inbound_email_record_links_record', 'organization_id, record_type, record_id'), ('idx_inbound_email_record_links_email', 'inbound_email_id')) v(idx, cols)
         JOIN pg_catalog.pg_class ic ON ic.relnamespace = 'public'::regnamespace AND ic.relname = v.idx AND ic.relkind = 'i'
         JOIN pg_catalog.pg_index i ON i.indexrelid = ic.oid AND i.indrelid = to_regclass('public.inbound_email_record_links') AND i.indisvalid
          AND position(v.cols IN pg_catalog.pg_get_indexdef(ic.oid)) > 0) = 2
UNION ALL SELECT 'the two same-company triggers exist, enabled, BEFORE, row level, on insert and update',
       (SELECT count(*) FROM (VALUES ('inbound_email_record_links_same_org_email', 'public.enforce_same_org_parent()'),
                                    ('inbound_email_record_links_same_org_record', 'public.inbound_email_record_same_org()')) v(trg, fn)
         JOIN pg_catalog.pg_trigger t ON t.tgrelid = to_regclass('public.inbound_email_record_links') AND t.tgname = v.trg AND NOT t.tgisinternal AND t.tgenabled = 'O'
          AND t.tgfoid = to_regprocedure(v.fn) AND (t.tgtype & 1) = 1 AND (t.tgtype & 2) = 2 AND (t.tgtype & 4) = 4 AND (t.tgtype & 16) = 16) = 2
UNION ALL SELECT 'exactly one policy on the table: a SELECT policy for authenticated, admin or office of the company',
       (SELECT count(*) FROM pg_catalog.pg_policies p WHERE p.schemaname = 'public' AND p.tablename = 'inbound_email_record_links') = 1
       AND coalesce((SELECT p.policyname = 'inbound_email_record_links rbac select' AND p.cmd = 'SELECT' AND p.roles = ARRAY['authenticated']::name[]
                            AND position('current_user_organization_id' IN p.qual) > 0 AND position('has_org_role' IN p.qual) > 0
                            AND position('admin' IN p.qual) > 0 AND position('office' IN p.qual) > 0
                       FROM pg_catalog.pg_policies p WHERE p.schemaname = 'public' AND p.tablename = 'inbound_email_record_links'), FALSE)
UNION ALL SELECT 'table grants: authenticated can only SELECT; anon and PUBLIC have nothing; service role can select, insert, update and delete',
       coalesce(has_table_privilege('authenticated', to_regclass('public.inbound_email_record_links'), 'SELECT'), FALSE)
       AND NOT coalesce(has_table_privilege('authenticated', to_regclass('public.inbound_email_record_links'), 'INSERT'), TRUE)
       AND NOT coalesce(has_table_privilege('authenticated', to_regclass('public.inbound_email_record_links'), 'UPDATE'), TRUE)
       AND NOT coalesce(has_table_privilege('authenticated', to_regclass('public.inbound_email_record_links'), 'DELETE'), TRUE)
       AND NOT coalesce(has_table_privilege('anon', to_regclass('public.inbound_email_record_links'), 'SELECT'), TRUE)
       AND NOT coalesce(has_table_privilege('anon', to_regclass('public.inbound_email_record_links'), 'INSERT'), TRUE)
       AND NOT coalesce(has_table_privilege('anon', to_regclass('public.inbound_email_record_links'), 'UPDATE'), TRUE)
       AND NOT coalesce(has_table_privilege('anon', to_regclass('public.inbound_email_record_links'), 'DELETE'), TRUE)
       AND NOT coalesce(has_table_privilege('public', to_regclass('public.inbound_email_record_links'), 'SELECT'), TRUE)
       AND NOT coalesce(has_table_privilege('public', to_regclass('public.inbound_email_record_links'), 'INSERT'), TRUE)
       AND coalesce(has_table_privilege('service_role', to_regclass('public.inbound_email_record_links'), 'SELECT'), FALSE)
       AND coalesce(has_table_privilege('service_role', to_regclass('public.inbound_email_record_links'), 'INSERT'), FALSE)
       AND coalesce(has_table_privilege('service_role', to_regclass('public.inbound_email_record_links'), 'UPDATE'), FALSE)
       AND coalesce(has_table_privilege('service_role', to_regclass('public.inbound_email_record_links'), 'DELETE'), FALSE)
UNION ALL SELECT 'the six new functions exist, exactly one of each name in public',
       (SELECT count(*) FROM (VALUES ('inbound_email_record_target'), ('inbound_email_record_exists'), ('inbound_email_record_same_org'), ('link_inbound_email_record'),
                                    ('unlink_inbound_email_record'), ('suggest_inbound_email_record')) v(n)
         WHERE (SELECT count(*) FROM pg_catalog.pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = v.n) = 1) = 6
UNION ALL SELECT 'the functions have p186''s signatures',
       to_regprocedure('public.inbound_email_record_target(text)') IS NOT NULL AND to_regprocedure('public.inbound_email_record_exists(uuid,text,uuid)') IS NOT NULL
       AND to_regprocedure('public.inbound_email_record_same_org()') IS NOT NULL AND to_regprocedure('public.link_inbound_email_record(uuid,text,uuid)') IS NOT NULL
       AND to_regprocedure('public.unlink_inbound_email_record(uuid)') IS NOT NULL AND to_regprocedure('public.suggest_inbound_email_record(uuid,uuid,text,uuid)') IS NOT NULL
UNION ALL SELECT 'return types and languages: target record/sql, exists boolean/plpgsql, same_org trigger/plpgsql, link, unlink and suggest jsonb/plpgsql',
       coalesce((SELECT p.prorettype = 'record'::regtype AND l.lanname = 'sql' FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_language l ON l.oid = p.prolang WHERE p.oid = to_regprocedure('public.inbound_email_record_target(text)')), FALSE)
       AND coalesce((SELECT p.prorettype = 'boolean'::regtype AND l.lanname = 'plpgsql' FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_language l ON l.oid = p.prolang WHERE p.oid = to_regprocedure('public.inbound_email_record_exists(uuid,text,uuid)')), FALSE)
       AND coalesce((SELECT p.prorettype = 'trigger'::regtype AND l.lanname = 'plpgsql' FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_language l ON l.oid = p.prolang WHERE p.oid = to_regprocedure('public.inbound_email_record_same_org()')), FALSE)
       AND coalesce((SELECT p.prorettype = 'jsonb'::regtype AND l.lanname = 'plpgsql' FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_language l ON l.oid = p.prolang WHERE p.oid = to_regprocedure('public.link_inbound_email_record(uuid,text,uuid)')), FALSE)
       AND coalesce((SELECT p.prorettype = 'jsonb'::regtype AND l.lanname = 'plpgsql' FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_language l ON l.oid = p.prolang WHERE p.oid = to_regprocedure('public.unlink_inbound_email_record(uuid)')), FALSE)
       AND coalesce((SELECT p.prorettype = 'jsonb'::regtype AND l.lanname = 'plpgsql' FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_language l ON l.oid = p.prolang WHERE p.oid = to_regprocedure('public.suggest_inbound_email_record(uuid,uuid,text,uuid)')), FALSE)
UNION ALL SELECT 'volatility: target is IMMUTABLE, exists is STABLE, link, unlink and suggest are VOLATILE',
       coalesce((SELECT p.provolatile = 'i' FROM pg_catalog.pg_proc p WHERE p.oid = to_regprocedure('public.inbound_email_record_target(text)')), FALSE)
       AND coalesce((SELECT p.provolatile = 's' FROM pg_catalog.pg_proc p WHERE p.oid = to_regprocedure('public.inbound_email_record_exists(uuid,text,uuid)')), FALSE)
       AND coalesce((SELECT p.provolatile = 'v' FROM pg_catalog.pg_proc p WHERE p.oid = to_regprocedure('public.link_inbound_email_record(uuid,text,uuid)')), FALSE)
       AND coalesce((SELECT p.provolatile = 'v' FROM pg_catalog.pg_proc p WHERE p.oid = to_regprocedure('public.unlink_inbound_email_record(uuid)')), FALSE)
       AND coalesce((SELECT p.provolatile = 'v' FROM pg_catalog.pg_proc p WHERE p.oid = to_regprocedure('public.suggest_inbound_email_record(uuid,uuid,text,uuid)')), FALSE)
UNION ALL SELECT 'SECURITY DEFINER on exists, same_org, link, unlink and suggest; not on target (the proposal declares none there)',
       (SELECT count(*) FROM pg_catalog.pg_proc p
         WHERE p.oid IN (to_regprocedure('public.inbound_email_record_exists(uuid,text,uuid)'), to_regprocedure('public.inbound_email_record_same_org()'),
                         to_regprocedure('public.link_inbound_email_record(uuid,text,uuid)'), to_regprocedure('public.unlink_inbound_email_record(uuid)'),
                         to_regprocedure('public.suggest_inbound_email_record(uuid,uuid,text,uuid)')) AND p.prosecdef) = 5
       AND coalesce((SELECT NOT p.prosecdef FROM pg_catalog.pg_proc p WHERE p.oid = to_regprocedure('public.inbound_email_record_target(text)')), FALSE)
UNION ALL SELECT 'all six functions pin search_path = pg_catalog, public',
       (SELECT count(*) FROM pg_catalog.pg_proc p
         WHERE p.oid IN (to_regprocedure('public.inbound_email_record_target(text)'), to_regprocedure('public.inbound_email_record_exists(uuid,text,uuid)'),
                         to_regprocedure('public.inbound_email_record_same_org()'), to_regprocedure('public.link_inbound_email_record(uuid,text,uuid)'),
                         to_regprocedure('public.unlink_inbound_email_record(uuid)'), to_regprocedure('public.suggest_inbound_email_record(uuid,uuid,text,uuid)'))
           AND EXISTS (SELECT 1 FROM unnest(p.proconfig) cfg WHERE replace(cfg, ' ', '') = 'search_path=pg_catalog,public')) = 6
UNION ALL SELECT 'link and unlink: signed-in users can run them; anon and PUBLIC cannot',
       coalesce(has_function_privilege('authenticated', to_regprocedure('public.link_inbound_email_record(uuid,text,uuid)'), 'EXECUTE'), FALSE)
       AND coalesce(has_function_privilege('authenticated', to_regprocedure('public.unlink_inbound_email_record(uuid)'), 'EXECUTE'), FALSE)
       AND NOT coalesce(has_function_privilege('anon', to_regprocedure('public.link_inbound_email_record(uuid,text,uuid)'), 'EXECUTE'), TRUE)
       AND NOT coalesce(has_function_privilege('anon', to_regprocedure('public.unlink_inbound_email_record(uuid)'), 'EXECUTE'), TRUE)
       AND NOT coalesce(has_function_privilege('public', to_regprocedure('public.link_inbound_email_record(uuid,text,uuid)'), 'EXECUTE'), TRUE)
       AND NOT coalesce(has_function_privilege('public', to_regprocedure('public.unlink_inbound_email_record(uuid)'), 'EXECUTE'), TRUE)
UNION ALL SELECT 'inbound_email_record_target: authenticated and service role can run it; anon and PUBLIC cannot',
       coalesce(has_function_privilege('authenticated', to_regprocedure('public.inbound_email_record_target(text)'), 'EXECUTE'), FALSE)
       AND coalesce(has_function_privilege('service_role', to_regprocedure('public.inbound_email_record_target(text)'), 'EXECUTE'), FALSE)
       AND NOT coalesce(has_function_privilege('anon', to_regprocedure('public.inbound_email_record_target(text)'), 'EXECUTE'), TRUE)
       AND NOT coalesce(has_function_privilege('public', to_regprocedure('public.inbound_email_record_target(text)'), 'EXECUTE'), TRUE)
UNION ALL SELECT 'exists and suggest: service role only (anon, authenticated and PUBLIC cannot run them)',
       coalesce(has_function_privilege('service_role', to_regprocedure('public.inbound_email_record_exists(uuid,text,uuid)'), 'EXECUTE'), FALSE)
       AND coalesce(has_function_privilege('service_role', to_regprocedure('public.suggest_inbound_email_record(uuid,uuid,text,uuid)'), 'EXECUTE'), FALSE)
       AND NOT coalesce(has_function_privilege('anon', to_regprocedure('public.inbound_email_record_exists(uuid,text,uuid)'), 'EXECUTE'), TRUE)
       AND NOT coalesce(has_function_privilege('authenticated', to_regprocedure('public.inbound_email_record_exists(uuid,text,uuid)'), 'EXECUTE'), TRUE)
       AND NOT coalesce(has_function_privilege('public', to_regprocedure('public.inbound_email_record_exists(uuid,text,uuid)'), 'EXECUTE'), TRUE)
       AND NOT coalesce(has_function_privilege('anon', to_regprocedure('public.suggest_inbound_email_record(uuid,uuid,text,uuid)'), 'EXECUTE'), TRUE)
       AND NOT coalesce(has_function_privilege('authenticated', to_regprocedure('public.suggest_inbound_email_record(uuid,uuid,text,uuid)'), 'EXECUTE'), TRUE)
       AND NOT coalesce(has_function_privilege('public', to_regprocedure('public.suggest_inbound_email_record(uuid,uuid,text,uuid)'), 'EXECUTE'), TRUE)
UNION ALL SELECT 'the same-company trigger function has no anon, authenticated or PUBLIC caller',
       to_regprocedure('public.inbound_email_record_same_org()') IS NOT NULL
       AND NOT coalesce(has_function_privilege('anon', to_regprocedure('public.inbound_email_record_same_org()'), 'EXECUTE'), TRUE)
       AND NOT coalesce(has_function_privilege('authenticated', to_regprocedure('public.inbound_email_record_same_org()'), 'EXECUTE'), TRUE)
       AND NOT coalesce(has_function_privilege('public', to_regprocedure('public.inbound_email_record_same_org()'), 'EXECUTE'), TRUE)
UNION ALL SELECT 'the eleven record tables the e-mail links can point at exist, each with id and organization_id',
       (SELECT count(*) FROM (VALUES ('rfqs'), ('quotes'), ('invoices'), ('credit_notes'), ('purchase_orders'), ('jobs'), ('job_rework'), ('sales_orders'), ('delivery_notes'),
                                    ('customers'), ('suppliers')) v(tbl)
         WHERE (SELECT count(*) FROM pg_catalog.pg_attribute a WHERE a.attrelid = to_regclass('public.' || v.tbl) AND a.attname IN ('id', 'organization_id') AND NOT a.attisdropped AND a.attnum > 0) = 2) = 11
UNION ALL SELECT 'the things p186 needs exist (p184''s inbox_flow_on and inbound_emails.kind, 015''s enforce_same_org_parent, the audit and section helpers, job_rework, credit_notes)',
       to_regprocedure('public.inbox_flow_on(uuid)') IS NOT NULL
       AND EXISTS (SELECT 1 FROM pg_catalog.pg_attribute a WHERE a.attrelid = to_regclass('public.inbound_emails') AND a.attname = 'kind' AND NOT a.attisdropped)
       AND to_regprocedure('public.enforce_same_org_parent()') IS NOT NULL AND to_regprocedure('public.assert_privileged_aal()') IS NOT NULL
       AND to_regprocedure('public._session_membership()') IS NOT NULL AND to_regprocedure('public.section_allowed(text)') IS NOT NULL
       AND to_regprocedure('security_audit.log_named_event(uuid,text,text,text,jsonb)') IS NOT NULL
       AND to_regclass('public.job_rework') IS NOT NULL AND to_regclass('public.credit_notes') IS NOT NULL
UNION ALL SELECT 'the release itself turned nothing on: no p186 function mentions hidden_nav, and none of its trigger functions is attached to organization_settings',
       (SELECT count(*) FROM pg_catalog.pg_proc p
         WHERE p.oid IN (to_regprocedure('public.inbound_email_record_target(text)'), to_regprocedure('public.inbound_email_record_exists(uuid,text,uuid)'),
                         to_regprocedure('public.inbound_email_record_same_org()'), to_regprocedure('public.link_inbound_email_record(uuid,text,uuid)'),
                         to_regprocedure('public.unlink_inbound_email_record(uuid)'), to_regprocedure('public.suggest_inbound_email_record(uuid,uuid,text,uuid)'))
           AND position('hidden_nav' IN p.prosrc) > 0) = 0
       AND to_regclass('public.organization_settings') IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger t WHERE t.tgrelid = to_regclass('public.organization_settings') AND NOT t.tgisinternal
                         AND t.tgfoid = to_regprocedure('public.inbound_email_record_same_org()'));
