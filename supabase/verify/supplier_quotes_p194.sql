-- NEW, UNREVIEWED verify queries, written 15 Dec 2026, UNTESTED on any database. To be proven by the scratch rehearsal (supabase/proposals/p194_supplier_quotes.rehearsal.md).
-- Post-apply check for p194 (supabase/proposals/p194_supplier_quotes.sql; rollback p194_supplier_quotes.rollback.sql; needs p196 applied first).
-- Read only: every row should be TRUE (30). A missing object gives FALSE, never NULL.
-- Inputs: none. Outputs: one row per check (check_name, ok). Must not change anything: this file only reads the catalogues, calls none of the new
-- functions and writes nothing. It does not compare function bodies by fingerprint. Grants of service_role are not asserted: p194 does not state them.
-- The row "proposal turned nothing on" checks only what p194 itself writes (no function of it writes organization_settings or is a trigger on another
-- table); it does NOT say no company has the marker supplier-quotes:on (a scratch company may already have it).
SELECT 'both tables exist as ordinary tables with row security on' AS check_name,
       coalesce((SELECT count(*) = 2 FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relname IN ('supplier_quotes', 'supplier_quote_lines') AND c.relkind = 'r' AND c.relrowsecurity), FALSE) AS ok
UNION ALL SELECT 'supplier_quotes has its 24 columns with the right types and not-null flags',
       coalesce((SELECT count(*) = 24 FROM (VALUES
         ('id', 'uuid', TRUE), ('organization_id', 'uuid', TRUE), ('supplier_id', 'uuid', FALSE), ('supplier_name', 'text', TRUE), ('supplier_ref', 'text', FALSE),
         ('quote_date', 'date', TRUE), ('valid_until', 'date', FALSE), ('lead_time_days', 'integer', FALSE), ('need', 'text', TRUE), ('job_id', 'uuid', FALSE),
         ('for_purchase_order_id', 'uuid', FALSE), ('filed_document_id', 'uuid', FALSE), ('inbound_email_id', 'uuid', FALSE), ('graph_attachment_id', 'text', FALSE),
         ('status', 'text', TRUE), ('chosen_po_id', 'uuid', FALSE), ('request_id', 'uuid', TRUE), ('recorded_by', 'uuid', TRUE),
         ('recorded_at', 'timestamp with time zone', TRUE), ('chosen_by', 'uuid', FALSE), ('chosen_at', 'timestamp with time zone', FALSE),
         ('withdrawn_by', 'uuid', FALSE), ('withdrawn_at', 'timestamp with time zone', FALSE), ('withdraw_reason', 'text', FALSE)) v(col, typ, nn)
         JOIN pg_attribute a ON a.attrelid = to_regclass('public.supplier_quotes') AND a.attname = v.col AND a.attnum > 0 AND NOT a.attisdropped
              AND format_type(a.atttypid, a.atttypmod) = v.typ AND a.attnotnull = v.nn), FALSE)
UNION ALL SELECT 'supplier_quote_lines has its 8 columns with the right types and not-null flags',
       coalesce((SELECT count(*) = 8 FROM (VALUES
         ('id', 'uuid'), ('organization_id', 'uuid'), ('supplier_quote_id', 'uuid'), ('line_no', 'integer'), ('description', 'text'),
         ('qty', 'numeric(14,3)'), ('unit_price', 'numeric(14,4)'), ('net', 'numeric(14,2)')) v(col, typ)
         JOIN pg_attribute a ON a.attrelid = to_regclass('public.supplier_quote_lines') AND a.attname = v.col AND a.attnum > 0 AND NOT a.attisdropped
              AND format_type(a.atttypid, a.atttypmod) = v.typ AND a.attnotnull), FALSE)
UNION ALL SELECT 'both tables have a primary key on id',
       coalesce((SELECT count(*) = 2 FROM pg_constraint c WHERE c.conrelid IN (to_regclass('public.supplier_quotes'), to_regclass('public.supplier_quote_lines'))
                 AND c.contype = 'p' AND pg_get_constraintdef(c.oid) = 'PRIMARY KEY (id)'), FALSE)
UNION ALL SELECT 'supplier_quotes has its 12 named check and unique constraints, all validated',
       coalesce((SELECT count(*) = 12 FROM (VALUES
         ('supplier_quotes_supplier_name', 'c'), ('supplier_quotes_supplier_ref', 'c'), ('supplier_quotes_valid', 'c'), ('supplier_quotes_lead', 'c'),
         ('supplier_quotes_need', 'c'), ('supplier_quotes_graph_attachment', 'c'), ('supplier_quotes_attachment_with_email', 'c'), ('supplier_quotes_status', 'c'),
         ('supplier_quotes_withdraw_reason', 'c'), ('supplier_quotes_request_unique', 'u'), ('supplier_quotes_who_fits', 'c'), ('supplier_quotes_status_fits', 'c')) v(n, t)
         JOIN pg_constraint c ON c.conrelid = to_regclass('public.supplier_quotes') AND c.conname = v.n AND c.contype::TEXT = v.t AND c.convalidated), FALSE)
UNION ALL SELECT 'supplier_quote_lines has its 6 named check and unique constraints, all validated',
       coalesce((SELECT count(*) = 6 FROM (VALUES
         ('supplier_quote_lines_no', 'c'), ('supplier_quote_lines_description', 'c'), ('supplier_quote_lines_qty', 'c'), ('supplier_quote_lines_price', 'c'),
         ('supplier_quote_lines_net', 'c'), ('supplier_quote_lines_one_no', 'u')) v(n, t)
         JOIN pg_constraint c ON c.conrelid = to_regclass('public.supplier_quote_lines') AND c.conname = v.n AND c.contype::TEXT = v.t AND c.convalidated), FALSE)
UNION ALL SELECT 'one quote per (company, request id) and one line number per quote: the two unique constraints cover the right columns',
       coalesce((SELECT count(*) = 2 FROM (VALUES
         ('public.supplier_quotes', 'supplier_quotes_request_unique', 'UNIQUE (organization_id, request_id)'),
         ('public.supplier_quote_lines', 'supplier_quote_lines_one_no', 'UNIQUE (supplier_quote_id, line_no)')) v(tbl, n, def)
         JOIN pg_constraint c ON c.conrelid = to_regclass(v.tbl) AND c.conname = v.n AND pg_get_constraintdef(c.oid) = v.def), FALSE)
UNION ALL SELECT 'the status check allows exactly open, chosen and withdrawn',
       coalesce((SELECT count(*) = 1 FROM pg_constraint c WHERE c.conrelid = to_regclass('public.supplier_quotes') AND c.conname = 'supplier_quotes_status'
                 AND pg_get_constraintdef(c.oid) LIKE '%''open''%' AND pg_get_constraintdef(c.oid) LIKE '%''chosen''%' AND pg_get_constraintdef(c.oid) LIKE '%''withdrawn''%'), FALSE)
UNION ALL SELECT 'the 9 foreign keys point where p194 says, with ON DELETE SET NULL on the links, NO ACTION on the company and RESTRICT from a line to its quote',
       coalesce((SELECT count(*) = 9 FROM (VALUES
         ('public.supplier_quotes', 'organization_id', 'public.organizations', 'a'), ('public.supplier_quotes', 'supplier_id', 'public.suppliers', 'n'),
         ('public.supplier_quotes', 'job_id', 'public.jobs', 'n'), ('public.supplier_quotes', 'for_purchase_order_id', 'public.purchase_orders', 'n'),
         ('public.supplier_quotes', 'filed_document_id', 'public.filed_documents', 'n'), ('public.supplier_quotes', 'inbound_email_id', 'public.inbound_emails', 'n'),
         ('public.supplier_quotes', 'chosen_po_id', 'public.purchase_orders', 'n'),
         ('public.supplier_quote_lines', 'organization_id', 'public.organizations', 'a'), ('public.supplier_quote_lines', 'supplier_quote_id', 'public.supplier_quotes', 'r')) v(tbl, col, ref, del)
         JOIN pg_attribute a ON a.attrelid = to_regclass(v.tbl) AND a.attname = v.col AND NOT a.attisdropped
         JOIN pg_constraint c ON c.conrelid = a.attrelid AND c.contype = 'f' AND c.conkey = ARRAY[a.attnum] AND c.confrelid = to_regclass(v.ref) AND c.confdeltype::TEXT = v.del), FALSE)
UNION ALL SELECT 'the three indexes exist (need, job partial, chosen PO partial)',
       coalesce((SELECT count(*) = 3 FROM (VALUES
         ('idx_supplier_quotes_need', 'lower(need)'), ('idx_supplier_quotes_job', 'WHERE (job_id IS NOT NULL)'), ('idx_supplier_quotes_po', 'WHERE (chosen_po_id IS NOT NULL)')) v(n, frag)
         JOIN pg_indexes i ON i.schemaname = 'public' AND i.tablename = 'supplier_quotes' AND i.indexname = v.n AND position(v.frag IN i.indexdef) > 0), FALSE)
UNION ALL SELECT 'exactly two policies on the two tables (one select policy each)',
       (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename IN ('supplier_quotes', 'supplier_quote_lines')) = 2
UNION ALL SELECT 'each select policy is permissive, for authenticated only, and checks company, admin or office role and the purchase-orders section',
       coalesce((SELECT count(*) = 2 FROM (VALUES ('supplier_quotes', 'supplier_quotes rbac select'), ('supplier_quote_lines', 'supplier_quote_lines rbac select')) v(tbl, pol)
         JOIN pg_policies p ON p.schemaname = 'public' AND p.tablename = v.tbl AND p.policyname = v.pol AND p.cmd = 'SELECT' AND p.permissive = 'PERMISSIVE'
              AND p.roles = ARRAY['authenticated']::NAME[] AND p.qual LIKE '%current_user_organization_id%' AND p.qual LIKE '%has_org_role%'
              AND p.qual LIKE '%section_allowed%' AND p.qual LIKE '%purchase-orders%'), FALSE)
UNION ALL SELECT 'authenticated can read both tables and has no other table privilege on them',
       coalesce(has_table_privilege('authenticated', to_regclass('public.supplier_quotes')::OID, 'SELECT') AND has_table_privilege('authenticated', to_regclass('public.supplier_quote_lines')::OID, 'SELECT')
       AND NOT has_table_privilege('authenticated', to_regclass('public.supplier_quotes')::OID, 'INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
       AND NOT has_table_privilege('authenticated', to_regclass('public.supplier_quote_lines')::OID, 'INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER'), FALSE)
UNION ALL SELECT 'anon and PUBLIC have no privilege at all on either table',
       coalesce(NOT (has_table_privilege('anon', to_regclass('public.supplier_quotes')::OID, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
                     OR has_table_privilege('anon', to_regclass('public.supplier_quote_lines')::OID, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
                     OR has_table_privilege('public', to_regclass('public.supplier_quotes')::OID, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
                     OR has_table_privilege('public', to_regclass('public.supplier_quote_lines')::OID, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')), FALSE)
UNION ALL SELECT 'the 13 triggers exist, enabled, with the right function and timing (same-org 23, statement guards 30, forward-only guards 27)',
       coalesce((SELECT count(*) = 13 FROM (VALUES
         ('public.supplier_quotes', 'zz_same_org_supplier_id', 'enforce_same_org_parent', 23), ('public.supplier_quotes', 'zz_same_org_job_id', 'enforce_same_org_parent', 23),
         ('public.supplier_quotes', 'zz_same_org_for_purchase_order_id', 'enforce_same_org_parent', 23), ('public.supplier_quotes', 'zz_same_org_chosen_po_id', 'enforce_same_org_parent', 23),
         ('public.supplier_quotes', 'zz_same_org_filed_document_id', 'enforce_same_org_parent', 23), ('public.supplier_quotes', 'zz_same_org_inbound_email_id', 'enforce_same_org_parent', 23),
         ('public.supplier_quotes', 'support_read_only', 'support_readonly_guard', 30), ('public.supplier_quotes', 'admin_mfa', 'require_admin_mfa_guard', 30),
         ('public.supplier_quotes', 'supplier_quotes_guard', 'supplier_quotes_guard', 27),
         ('public.supplier_quote_lines', 'zz_same_org_supplier_quote_id', 'enforce_same_org_parent', 23), ('public.supplier_quote_lines', 'support_read_only', 'support_readonly_guard', 30),
         ('public.supplier_quote_lines', 'admin_mfa', 'require_admin_mfa_guard', 30), ('public.supplier_quote_lines', 'supplier_quote_lines_guard', 'supplier_quote_lines_guard', 27)) v(tbl, trg, fn, ty)
         JOIN pg_trigger t ON t.tgrelid = to_regclass(v.tbl) AND t.tgname = v.trg AND NOT t.tgisinternal AND t.tgenabled = 'O' AND t.tgtype::INT = v.ty
              AND t.tgfoid = to_regprocedure('public.' || v.fn || '()')::OID), FALSE)
UNION ALL SELECT 'no other trigger sits on the two tables (9 on supplier_quotes, 4 on supplier_quote_lines)',
       (SELECT count(*) FROM pg_trigger t WHERE t.tgrelid = to_regclass('public.supplier_quotes') AND NOT t.tgisinternal) = 9
       AND (SELECT count(*) FROM pg_trigger t WHERE t.tgrelid = to_regclass('public.supplier_quote_lines') AND NOT t.tgisinternal) = 4
UNION ALL SELECT 'each same-company trigger is given the right parent table and column',
       coalesce((SELECT count(*) = 7 FROM (VALUES
         ('public.supplier_quotes', 'zz_same_org_supplier_id', 'suppliers', 'supplier_id'), ('public.supplier_quotes', 'zz_same_org_job_id', 'jobs', 'job_id'),
         ('public.supplier_quotes', 'zz_same_org_for_purchase_order_id', 'purchase_orders', 'for_purchase_order_id'),
         ('public.supplier_quotes', 'zz_same_org_chosen_po_id', 'purchase_orders', 'chosen_po_id'),
         ('public.supplier_quotes', 'zz_same_org_filed_document_id', 'filed_documents', 'filed_document_id'),
         ('public.supplier_quotes', 'zz_same_org_inbound_email_id', 'inbound_emails', 'inbound_email_id'),
         ('public.supplier_quote_lines', 'zz_same_org_supplier_quote_id', 'supplier_quotes', 'supplier_quote_id')) v(tbl, trg, parent, col)
         JOIN pg_trigger t ON t.tgrelid = to_regclass(v.tbl) AND t.tgname = v.trg AND NOT t.tgisinternal
              AND position(('(''' || v.parent || ''', ''' || v.col || ''')') IN pg_get_triggerdef(t.oid)) > 0), FALSE)
UNION ALL SELECT 'the seven functions exist, exactly one of each name',
       (SELECT count(*) = 7 AND count(DISTINCT p.proname) = 7 FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
         AND p.proname IN ('supplier_quotes_guard', 'supplier_quote_lines_guard', 'supplier_quotes_caller', 'record_supplier_quote', 'choose_supplier_quote', 'link_supplier_quote_po', 'withdraw_supplier_quote'))
UNION ALL SELECT 'each function has the signature, return type and language p194 gives it',
       coalesce((SELECT count(*) = 7 FROM (VALUES
         ('public.supplier_quotes_guard()', 'trigger'), ('public.supplier_quote_lines_guard()', 'trigger'), ('public.supplier_quotes_caller()', 'uuid'),
         ('public.record_supplier_quote(uuid,text,text,date,date,integer,text,uuid,uuid,jsonb,uuid,uuid,text,uuid)', 'jsonb'),
         ('public.choose_supplier_quote(uuid)', 'jsonb'), ('public.link_supplier_quote_po(uuid,uuid)', 'jsonb'), ('public.withdraw_supplier_quote(uuid,text)', 'jsonb')) v(sig, ret)
         JOIN pg_proc p ON p.oid = to_regprocedure(v.sig)::OID AND format_type(p.prorettype, NULL) = v.ret AND p.prolang = (SELECT l.oid FROM pg_language l WHERE l.lanname = 'plpgsql')), FALSE)
UNION ALL SELECT 'all seven functions are SECURITY DEFINER',
       coalesce((SELECT count(*) = 7 AND bool_and(p.prosecdef) FROM pg_proc p WHERE p.oid IN (
         to_regprocedure('public.supplier_quotes_guard()')::OID, to_regprocedure('public.supplier_quote_lines_guard()')::OID, to_regprocedure('public.supplier_quotes_caller()')::OID,
         to_regprocedure('public.record_supplier_quote(uuid,text,text,date,date,integer,text,uuid,uuid,jsonb,uuid,uuid,text,uuid)')::OID,
         to_regprocedure('public.choose_supplier_quote(uuid)')::OID, to_regprocedure('public.link_supplier_quote_po(uuid,uuid)')::OID,
         to_regprocedure('public.withdraw_supplier_quote(uuid,text)')::OID)), FALSE)
UNION ALL SELECT 'all seven functions have search_path set to pg_catalog, public',
       coalesce((SELECT count(*) = 7 AND bool_and(p.proconfig = ARRAY['search_path=pg_catalog, public']) FROM pg_proc p WHERE p.oid IN (
         to_regprocedure('public.supplier_quotes_guard()')::OID, to_regprocedure('public.supplier_quote_lines_guard()')::OID, to_regprocedure('public.supplier_quotes_caller()')::OID,
         to_regprocedure('public.record_supplier_quote(uuid,text,text,date,date,integer,text,uuid,uuid,jsonb,uuid,uuid,text,uuid)')::OID,
         to_regprocedure('public.choose_supplier_quote(uuid)')::OID, to_regprocedure('public.link_supplier_quote_po(uuid,uuid)')::OID,
         to_regprocedure('public.withdraw_supplier_quote(uuid,text)')::OID)), FALSE)
UNION ALL SELECT 'the caller guard is STABLE',
       coalesce((SELECT p.provolatile = 's' FROM pg_proc p WHERE p.oid = to_regprocedure('public.supplier_quotes_caller()')::OID), FALSE)
UNION ALL SELECT 'signed-in users can run the four browser functions (record, choose, link, withdraw)',
       coalesce((SELECT count(*) = 4 AND bool_and(has_function_privilege('authenticated', f.o, 'EXECUTE')) FROM (SELECT to_regprocedure(s)::OID AS o FROM unnest(ARRAY[
         'public.record_supplier_quote(uuid,text,text,date,date,integer,text,uuid,uuid,jsonb,uuid,uuid,text,uuid)', 'public.choose_supplier_quote(uuid)',
         'public.link_supplier_quote_po(uuid,uuid)', 'public.withdraw_supplier_quote(uuid,text)']) s) f WHERE f.o IS NOT NULL), FALSE)
UNION ALL SELECT 'anon and PUBLIC cannot run any of the four browser functions',
       coalesce((SELECT count(*) = 4 AND NOT bool_or(has_function_privilege('anon', f.o, 'EXECUTE') OR has_function_privilege('public', f.o, 'EXECUTE')) FROM (SELECT to_regprocedure(s)::OID AS o FROM unnest(ARRAY[
         'public.record_supplier_quote(uuid,text,text,date,date,integer,text,uuid,uuid,jsonb,uuid,uuid,text,uuid)', 'public.choose_supplier_quote(uuid)',
         'public.link_supplier_quote_po(uuid,uuid)', 'public.withdraw_supplier_quote(uuid,text)']) s) f WHERE f.o IS NOT NULL), FALSE)
UNION ALL SELECT 'the caller guard and the two trigger functions have no API caller (not authenticated, anon or PUBLIC)',
       coalesce((SELECT count(*) = 3 AND NOT bool_or(has_function_privilege('authenticated', f.o, 'EXECUTE') OR has_function_privilege('anon', f.o, 'EXECUTE') OR has_function_privilege('public', f.o, 'EXECUTE'))
                 FROM (SELECT to_regprocedure(s)::OID AS o FROM unnest(ARRAY['public.supplier_quotes_caller()', 'public.supplier_quotes_guard()', 'public.supplier_quote_lines_guard()']) s) f WHERE f.o IS NOT NULL), FALSE)
UNION ALL SELECT 'the caller guard refuses while the company switch supplier-quotes:on is off (its body reads that marker and raises switch_off)',
       coalesce((SELECT p.prosrc LIKE '%supplier-quotes:on%' AND p.prosrc LIKE '%switch_off%' FROM pg_proc p WHERE p.oid = to_regprocedure('public.supplier_quotes_caller()')::OID), FALSE)
UNION ALL SELECT 'p194 itself switched nothing on: none of its functions inserts into, updates or deletes from organization_settings',
       coalesce((SELECT count(*) = 7 AND NOT bool_or(p.prosrc ~* '(insert\s+into|update|delete\s+from)\s+(public\.)?organization_settings') FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
         AND p.proname IN ('supplier_quotes_guard', 'supplier_quote_lines_guard', 'supplier_quotes_caller', 'record_supplier_quote', 'choose_supplier_quote', 'link_supplier_quote_po', 'withdraw_supplier_quote')), FALSE)
UNION ALL SELECT 'p194 writes no purchase order (no function inserts into, updates or deletes from purchase_orders) and none of its functions is a trigger on any other table',
       coalesce((SELECT count(*) = 7 AND NOT bool_or(p.prosrc ~* '(insert\s+into|update|delete\s+from)\s+(public\.)?purchase_orders') FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
         AND p.proname IN ('supplier_quotes_guard', 'supplier_quote_lines_guard', 'supplier_quotes_caller', 'record_supplier_quote', 'choose_supplier_quote', 'link_supplier_quote_po', 'withdraw_supplier_quote')), FALSE)
       AND (SELECT count(*) FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid WHERE NOT t.tgisinternal AND p.pronamespace = 'public'::regnamespace
              AND p.proname IN ('supplier_quotes_guard', 'supplier_quote_lines_guard') AND t.tgrelid NOT IN (to_regclass('public.supplier_quotes'), to_regclass('public.supplier_quote_lines'))) = 0
UNION ALL SELECT 'the tables p194 needs exist (purchase_orders, suppliers, jobs, inbound_emails, organization_settings, filed_documents from p196, organizations)',
       to_regclass('public.purchase_orders') IS NOT NULL AND to_regclass('public.suppliers') IS NOT NULL AND to_regclass('public.jobs') IS NOT NULL
       AND to_regclass('public.inbound_emails') IS NOT NULL AND to_regclass('public.organization_settings') IS NOT NULL AND to_regclass('public.filed_documents') IS NOT NULL
       AND to_regclass('public.organizations') IS NOT NULL AND to_regclass('security_audit.audit_log') IS NOT NULL
UNION ALL SELECT 'the helpers p194 calls exist (assert_privileged_aal, my_session, has_org_role, section_allowed, current_user_organization_id, the three trigger helpers) and the columns it reads exist',
       to_regprocedure('public.assert_privileged_aal()') IS NOT NULL AND to_regprocedure('public.my_session()') IS NOT NULL
       AND to_regprocedure('public.has_org_role(text[])') IS NOT NULL AND to_regprocedure('public.section_allowed(text)') IS NOT NULL
       AND to_regprocedure('public.current_user_organization_id()') IS NOT NULL AND to_regprocedure('public.enforce_same_org_parent()') IS NOT NULL
       AND to_regprocedure('public.support_readonly_guard()') IS NOT NULL AND to_regprocedure('public.require_admin_mfa_guard()') IS NOT NULL
       AND coalesce((SELECT count(*) = 2 FROM pg_attribute a WHERE a.attnum > 0 AND NOT a.attisdropped
                     AND ((a.attrelid = to_regclass('public.organization_settings') AND a.attname = 'hidden_nav') OR (a.attrelid = to_regclass('public.filed_documents') AND a.attname = 'kind'))), FALSE);
