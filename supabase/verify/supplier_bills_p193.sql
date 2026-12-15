-- NEW, UNREVIEWED verify queries written 15 Dec 2026. Untested on any database: to be proven by the scratch rehearsal of p193.
-- Release 193 post-apply check (supabase/proposals/p193_supplier_bills.sql; rollback p193_supplier_bills.rollback.sql; plan p193_supplier_bills.rehearsal.md).
-- Needs p191 (goods receipts) and p196 (filed documents) applied first: the second-last row checks they are there. Read only: every row should be TRUE (25).
-- Inputs: none. Outputs: one row per check (check_name, ok). Must not change: this file only reads (catalogue queries only: no function is called, nothing is written).
-- Every check is taken from what the proposal itself writes; a missing object gives FALSE, never NULL. Function bodies, policy expressions, trigger arguments and
-- the flag rules are NOT compared (the behavioural proof is the scratch rehearsal and tests/postgres/supplier-side.test.mjs). Grants to service_role are not
-- asserted: the proposal sets none (it revokes only from PUBLIC and anon, and from authenticated for the internal functions). Volatility is asserted only where the
-- proposal says STABLE (supplier_bills_caller, supplier_bill_flags). The proposal creates TEN functions (the rehearsal plan's "9" predates void_supplier_bill_with_credits).
SELECT 'both tables exist and have row security on' AS check_name,
       (SELECT count(*) FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relname IN ('supplier_bills', 'supplier_bill_lines') AND c.relkind = 'r' AND c.relrowsecurity) = 2 AS ok
UNION ALL SELECT 'supplier_bills has exactly its 32 columns, with the types the proposal gives',
       (SELECT count(*) FROM pg_attribute a WHERE a.attrelid = to_regclass('public.supplier_bills') AND a.attnum > 0 AND NOT a.attisdropped) = 32
       AND (SELECT count(*) FROM pg_attribute a WHERE a.attrelid = to_regclass('public.supplier_bills') AND a.attnum > 0 AND NOT a.attisdropped
              AND (a.attname::text, format_type(a.atttypid, a.atttypmod)) IN (VALUES ('id', 'uuid'), ('organization_id', 'uuid'), ('kind', 'text'), ('supplier_id', 'uuid'),
                   ('supplier_name', 'text'), ('supplier_ref', 'text'), ('bill_date', 'date'), ('due_date', 'date'), ('purchase_order_id', 'uuid'), ('credits_bill_id', 'uuid'),
                   ('net', 'numeric(14,2)'), ('vat', 'numeric(14,2)'), ('total', 'numeric(14,2)'), ('match_flags', 'text[]'), ('filed_document_id', 'uuid'),
                   ('po_attachment_id', 'uuid'), ('inbound_email_id', 'uuid'), ('graph_attachment_id', 'text'), ('status', 'text'), ('request_id', 'uuid'),
                   ('entered_by', 'uuid'), ('entered_at', 'timestamp with time zone'), ('approved_by', 'uuid'), ('approved_at', 'timestamp with time zone'),
                   ('approved_flags', 'text[]'), ('approve_reason', 'text'), ('rejected_by', 'uuid'), ('rejected_at', 'timestamp with time zone'), ('reject_reason', 'text'),
                   ('voided_by', 'uuid'), ('voided_at', 'timestamp with time zone'), ('void_reason', 'text'))) = 32
UNION ALL SELECT 'supplier_bill_lines has exactly its 10 columns, with the types the proposal gives',
       (SELECT count(*) FROM pg_attribute a WHERE a.attrelid = to_regclass('public.supplier_bill_lines') AND a.attnum > 0 AND NOT a.attisdropped) = 10
       AND (SELECT count(*) FROM pg_attribute a WHERE a.attrelid = to_regclass('public.supplier_bill_lines') AND a.attnum > 0 AND NOT a.attisdropped
              AND (a.attname::text, format_type(a.atttypid, a.atttypmod)) IN (VALUES ('id', 'uuid'), ('organization_id', 'uuid'), ('supplier_bill_id', 'uuid'), ('line_no', 'integer'),
                   ('purchase_order_id', 'uuid'), ('po_line_index', 'integer'), ('description', 'text'), ('qty', 'numeric(14,3)'), ('unit_price', 'numeric(14,4)'),
                   ('net', 'numeric(14,2)'))) = 10
UNION ALL SELECT 'NOT NULL columns are exactly the proposal''s: 14 on supplier_bills, 8 on supplier_bill_lines',
       (SELECT count(*) FROM pg_attribute a WHERE a.attrelid = to_regclass('public.supplier_bills') AND a.attnum > 0 AND NOT a.attisdropped AND a.attnotnull) = 14
       AND (SELECT count(*) FROM pg_attribute a WHERE a.attrelid = to_regclass('public.supplier_bills') AND a.attnum > 0 AND NOT a.attisdropped AND a.attnotnull
              AND a.attname IN ('id', 'organization_id', 'kind', 'supplier_name', 'supplier_ref', 'bill_date', 'net', 'vat', 'total', 'match_flags', 'status', 'request_id', 'entered_by', 'entered_at')) = 14
       AND (SELECT count(*) FROM pg_attribute a WHERE a.attrelid = to_regclass('public.supplier_bill_lines') AND a.attnum > 0 AND NOT a.attisdropped AND a.attnotnull) = 8
       AND (SELECT count(*) FROM pg_attribute a WHERE a.attrelid = to_regclass('public.supplier_bill_lines') AND a.attnum > 0 AND NOT a.attisdropped AND a.attnotnull
              AND a.attname IN ('id', 'organization_id', 'supplier_bill_id', 'line_no', 'description', 'qty', 'unit_price', 'net')) = 8
UNION ALL SELECT 'column defaults: ids gen_random_uuid(), entered_at now(), match_flags empty array',
       (SELECT count(*) FROM pg_attrdef d JOIN pg_attribute a ON a.attrelid = d.adrelid AND a.attnum = d.adnum
         WHERE (d.adrelid, a.attname::text, pg_get_expr(d.adbin, d.adrelid)) IN
               ((to_regclass('public.supplier_bills'), 'id', 'gen_random_uuid()'), (to_regclass('public.supplier_bills'), 'entered_at', 'now()'),
                (to_regclass('public.supplier_bills'), 'match_flags', '''{}''::text[]'), (to_regclass('public.supplier_bill_lines'), 'id', 'gen_random_uuid()'))) = 4
UNION ALL SELECT 'supplier_bills: the 17 named CHECK constraints, the primary key, and the unique (organization_id, request_id)',
       (SELECT count(*) FROM pg_constraint c WHERE c.conrelid = to_regclass('public.supplier_bills') AND c.contype = 'c'
          AND c.conname IN ('supplier_bills_kind', 'supplier_bills_supplier_name', 'supplier_bills_supplier_ref', 'supplier_bills_due', 'supplier_bills_net', 'supplier_bills_vat',
                            'supplier_bills_graph_attachment', 'supplier_bills_attachment_with_email', 'supplier_bills_status', 'supplier_bills_approve_reason',
                            'supplier_bills_reject_reason', 'supplier_bills_void_reason', 'supplier_bills_total', 'supplier_bills_credit_link', 'supplier_bills_flags_known',
                            'supplier_bills_who_fits', 'supplier_bills_status_fits')) = 17
       AND (SELECT count(*) FROM pg_constraint c WHERE c.conrelid = to_regclass('public.supplier_bills') AND c.contype = 'c') = 17
       AND (SELECT count(*) FROM pg_constraint c WHERE c.conrelid = to_regclass('public.supplier_bills') AND c.contype = 'p'
              AND c.conkey = ARRAY[(SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = c.conrelid AND a.attname = 'id')]::int2[]) = 1
       AND (SELECT count(*) FROM pg_constraint c WHERE c.conrelid = to_regclass('public.supplier_bills') AND c.contype = 'u' AND c.conname = 'supplier_bills_request_unique'
              AND c.conkey = ARRAY[(SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = c.conrelid AND a.attname = 'organization_id'),
                                   (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = c.conrelid AND a.attname = 'request_id')]::int2[]) = 1
UNION ALL SELECT 'supplier_bill_lines: the 7 named CHECK constraints, the primary key, and the unique (supplier_bill_id, line_no)',
       (SELECT count(*) FROM pg_constraint c WHERE c.conrelid = to_regclass('public.supplier_bill_lines') AND c.contype = 'c'
          AND c.conname IN ('supplier_bill_lines_no', 'supplier_bill_lines_po_line', 'supplier_bill_lines_description', 'supplier_bill_lines_qty', 'supplier_bill_lines_price',
                            'supplier_bill_lines_net', 'supplier_bill_lines_po_fits')) = 7
       AND (SELECT count(*) FROM pg_constraint c WHERE c.conrelid = to_regclass('public.supplier_bill_lines') AND c.contype = 'c') = 7
       AND (SELECT count(*) FROM pg_constraint c WHERE c.conrelid = to_regclass('public.supplier_bill_lines') AND c.contype = 'p'
              AND c.conkey = ARRAY[(SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = c.conrelid AND a.attname = 'id')]::int2[]) = 1
       AND (SELECT count(*) FROM pg_constraint c WHERE c.conrelid = to_regclass('public.supplier_bill_lines') AND c.contype = 'u' AND c.conname = 'supplier_bill_lines_one_no'
              AND c.conkey = ARRAY[(SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = c.conrelid AND a.attname = 'supplier_bill_id'),
                                   (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = c.conrelid AND a.attname = 'line_no')]::int2[]) = 1
UNION ALL SELECT 'the ten foreign keys, each on its column to its table with the proposal''s ON DELETE rule (a = no action, r = restrict, n = set null)',
       (SELECT count(*) FROM pg_constraint c WHERE c.contype = 'f' AND c.conrelid IN (to_regclass('public.supplier_bills'), to_regclass('public.supplier_bill_lines'))) = 10
       AND (SELECT count(*) FROM pg_constraint c
              JOIN (VALUES ('supplier_bills', 'organization_id', 'organizations', 'a'), ('supplier_bills', 'supplier_id', 'suppliers', 'n'),
                           ('supplier_bills', 'purchase_order_id', 'purchase_orders', 'r'), ('supplier_bills', 'credits_bill_id', 'supplier_bills', 'r'),
                           ('supplier_bills', 'filed_document_id', 'filed_documents', 'n'), ('supplier_bills', 'po_attachment_id', 'document_attachments', 'n'),
                           ('supplier_bills', 'inbound_email_id', 'inbound_emails', 'n'), ('supplier_bill_lines', 'organization_id', 'organizations', 'a'),
                           ('supplier_bill_lines', 'supplier_bill_id', 'supplier_bills', 'r'), ('supplier_bill_lines', 'purchase_order_id', 'purchase_orders', 'r'))
                   AS v(tbl, col, ref, del)
                ON c.conrelid = to_regclass('public.' || v.tbl) AND c.confrelid = to_regclass('public.' || v.ref) AND c.confdeltype::text = v.del
                   AND c.conkey = ARRAY[(SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = c.conrelid AND a.attname = v.col)]::int2[]
              WHERE c.contype = 'f') = 10
UNION ALL SELECT 'the six indexes: unique partial supplier_bills_ref_unique and supplier_bill_lines_one_po_line, plus the four plain-name indexes',
       coalesce((SELECT i.indexdef LIKE 'CREATE UNIQUE INDEX%(organization_id, kind, lower(supplier_name), lower(supplier_ref))%WHERE%' FROM pg_indexes i
                  WHERE i.schemaname = 'public' AND i.tablename = 'supplier_bills' AND i.indexname = 'supplier_bills_ref_unique'), FALSE)
       AND coalesce((SELECT i.indexdef LIKE 'CREATE UNIQUE INDEX%(supplier_bill_id, po_line_index)%WHERE%' FROM pg_indexes i
                  WHERE i.schemaname = 'public' AND i.tablename = 'supplier_bill_lines' AND i.indexname = 'supplier_bill_lines_one_po_line'), FALSE)
       AND coalesce((SELECT i.indexdef LIKE '%(purchase_order_id)%WHERE%' FROM pg_indexes i WHERE i.schemaname = 'public' AND i.tablename = 'supplier_bills' AND i.indexname = 'idx_supplier_bills_po'), FALSE)
       AND coalesce((SELECT i.indexdef LIKE '%(organization_id, lower(supplier_name), bill_date)' FROM pg_indexes i WHERE i.schemaname = 'public' AND i.tablename = 'supplier_bills' AND i.indexname = 'idx_supplier_bills_supplier'), FALSE)
       AND coalesce((SELECT i.indexdef LIKE '%(credits_bill_id)%WHERE%' FROM pg_indexes i WHERE i.schemaname = 'public' AND i.tablename = 'supplier_bills' AND i.indexname = 'idx_supplier_bills_credits'), FALSE)
       AND coalesce((SELECT i.indexdef LIKE '%(purchase_order_id, po_line_index)%WHERE%' FROM pg_indexes i WHERE i.schemaname = 'public' AND i.tablename = 'supplier_bill_lines' AND i.indexname = 'idx_supplier_bill_lines_po'), FALSE)
UNION ALL SELECT 'table grants: authenticated has SELECT only on both tables (no INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER)',
       coalesce(has_table_privilege('authenticated', to_regclass('public.supplier_bills'), 'SELECT') AND has_table_privilege('authenticated', to_regclass('public.supplier_bill_lines'), 'SELECT')
                AND NOT has_table_privilege('authenticated', to_regclass('public.supplier_bills'), 'INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
                AND NOT has_table_privilege('authenticated', to_regclass('public.supplier_bill_lines'), 'INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER'), FALSE)
UNION ALL SELECT 'table grants: anon and PUBLIC have no privilege at all on either table',
       coalesce(NOT has_table_privilege('anon', to_regclass('public.supplier_bills'), 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
                AND NOT has_table_privilege('anon', to_regclass('public.supplier_bill_lines'), 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
                AND NOT has_table_privilege('public', to_regclass('public.supplier_bills'), 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
                AND NOT has_table_privilege('public', to_regclass('public.supplier_bill_lines'), 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER'), FALSE)
UNION ALL SELECT 'exactly one policy on each table, rbac select (SELECT), permissive, for authenticated only',
       (SELECT count(*) FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename IN ('supplier_bills', 'supplier_bill_lines')) = 2
       AND (SELECT count(*) FROM pg_policies p WHERE p.schemaname = 'public' AND p.permissive = 'PERMISSIVE' AND p.cmd = 'SELECT' AND p.roles = ARRAY['authenticated']::name[]
              AND (p.tablename, p.policyname) IN (VALUES ('supplier_bills', 'supplier_bills rbac select'), ('supplier_bill_lines', 'supplier_bill_lines rbac select'))) = 2
UNION ALL SELECT 'supplier_bills has exactly 9 triggers, all enabled: six zz_same_org_* (row, before insert/update), support_read_only and admin_mfa (statement, before insert/update/delete), supplier_bills_guard (row, before update/delete)',
       (SELECT count(*) FROM pg_trigger t WHERE t.tgrelid = to_regclass('public.supplier_bills') AND NOT t.tgisinternal) = 9
       AND (SELECT count(*) FROM pg_trigger t JOIN pg_proc f ON f.oid = t.tgfoid
             WHERE t.tgrelid = to_regclass('public.supplier_bills') AND NOT t.tgisinternal AND t.tgenabled = 'O'
               AND (t.tgname::text, t.tgtype::int, f.proname::text) IN (VALUES ('zz_same_org_supplier_id', 23, 'enforce_same_org_parent'), ('zz_same_org_purchase_order_id', 23, 'enforce_same_org_parent'),
                    ('zz_same_org_credits_bill_id', 23, 'enforce_same_org_parent'), ('zz_same_org_filed_document_id', 23, 'enforce_same_org_parent'),
                    ('zz_same_org_po_attachment_id', 23, 'enforce_same_org_parent'), ('zz_same_org_inbound_email_id', 23, 'enforce_same_org_parent'),
                    ('support_read_only', 30, 'support_readonly_guard'), ('admin_mfa', 30, 'require_admin_mfa_guard'), ('supplier_bills_guard', 27, 'supplier_bills_guard'))) = 9
UNION ALL SELECT 'supplier_bill_lines has exactly 5 triggers, all enabled: two zz_same_org_* (row, before insert/update), support_read_only and admin_mfa (statement), supplier_bill_lines_guard (row, before update/delete)',
       (SELECT count(*) FROM pg_trigger t WHERE t.tgrelid = to_regclass('public.supplier_bill_lines') AND NOT t.tgisinternal) = 5
       AND (SELECT count(*) FROM pg_trigger t JOIN pg_proc f ON f.oid = t.tgfoid
             WHERE t.tgrelid = to_regclass('public.supplier_bill_lines') AND NOT t.tgisinternal AND t.tgenabled = 'O'
               AND (t.tgname::text, t.tgtype::int, f.proname::text) IN (VALUES ('zz_same_org_supplier_bill_id', 23, 'enforce_same_org_parent'), ('zz_same_org_purchase_order_id', 23, 'enforce_same_org_parent'),
                    ('support_read_only', 30, 'support_readonly_guard'), ('admin_mfa', 30, 'require_admin_mfa_guard'), ('supplier_bill_lines_guard', 27, 'supplier_bill_lines_guard'))) = 5
UNION ALL SELECT 'goods_receipts carries p193''s trigger zz_goods_receipts_bills_guard (row, before update, enabled) running goods_receipts_bills_guard()',
       (SELECT count(*) FROM pg_trigger t JOIN pg_proc f ON f.oid = t.tgfoid
         WHERE t.tgrelid = to_regclass('public.goods_receipts') AND NOT t.tgisinternal AND t.tgenabled = 'O' AND t.tgname = 'zz_goods_receipts_bills_guard'
           AND t.tgtype::int = 19 AND f.proname = 'goods_receipts_bills_guard' AND f.pronamespace = 'public'::regnamespace) = 1
UNION ALL SELECT 'the five browser functions exist with the proposal''s signatures, one of each name (no overloads)',
       (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
          AND p.proname IN ('enter_supplier_bill', 'approve_supplier_bill', 'reject_supplier_bill', 'void_supplier_bill', 'void_supplier_bill_with_credits')) = 5
       AND to_regprocedure('public.enter_supplier_bill(text,uuid,text,text,date,date,uuid,uuid,numeric,numeric,numeric,jsonb,uuid,uuid,uuid,text,uuid)') IS NOT NULL
       AND to_regprocedure('public.approve_supplier_bill(uuid,text,boolean)') IS NOT NULL AND to_regprocedure('public.reject_supplier_bill(uuid,text)') IS NOT NULL
       AND to_regprocedure('public.void_supplier_bill(uuid,text)') IS NOT NULL AND to_regprocedure('public.void_supplier_bill_with_credits(uuid,text)') IS NOT NULL
UNION ALL SELECT 'the five internal and trigger functions exist with the proposal''s signatures, one of each name (no overloads)',
       (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
          AND p.proname IN ('supplier_bills_guard', 'supplier_bill_lines_guard', 'goods_receipts_bills_guard', 'supplier_bills_caller', 'supplier_bill_flags')) = 5
       AND to_regprocedure('public.supplier_bills_guard()') IS NOT NULL AND to_regprocedure('public.supplier_bill_lines_guard()') IS NOT NULL
       AND to_regprocedure('public.goods_receipts_bills_guard()') IS NOT NULL AND to_regprocedure('public.supplier_bills_caller()') IS NOT NULL
       AND to_regprocedure('public.supplier_bill_flags(uuid,text,uuid,uuid,numeric,numeric,jsonb,uuid)') IS NOT NULL
UNION ALL SELECT 'return types: the three guards return trigger, caller returns uuid, flags returns text[], the five browser functions return jsonb; all ten are plpgsql',
       (SELECT count(*) FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang
         WHERE p.pronamespace = 'public'::regnamespace AND l.lanname = 'plpgsql'
           AND (p.proname::text, p.prorettype::regtype::text) IN (VALUES ('supplier_bills_guard', 'trigger'), ('supplier_bill_lines_guard', 'trigger'), ('goods_receipts_bills_guard', 'trigger'),
                ('supplier_bills_caller', 'uuid'), ('supplier_bill_flags', 'text[]'), ('enter_supplier_bill', 'jsonb'), ('approve_supplier_bill', 'jsonb'),
                ('reject_supplier_bill', 'jsonb'), ('void_supplier_bill', 'jsonb'), ('void_supplier_bill_with_credits', 'jsonb'))) = 10
UNION ALL SELECT 'all ten functions are SECURITY DEFINER with search_path = pg_catalog, public (and nothing else in their config)',
       (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef AND p.proconfig = ARRAY['search_path=pg_catalog, public']
          AND p.proname IN ('supplier_bills_guard', 'supplier_bill_lines_guard', 'goods_receipts_bills_guard', 'supplier_bills_caller', 'supplier_bill_flags',
                            'enter_supplier_bill', 'approve_supplier_bill', 'reject_supplier_bill', 'void_supplier_bill', 'void_supplier_bill_with_credits')) = 10
UNION ALL SELECT 'supplier_bills_caller and supplier_bill_flags are STABLE (read only); no other volatility is asserted',
       (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.provolatile = 's' AND p.proname IN ('supplier_bills_caller', 'supplier_bill_flags')) = 2
UNION ALL SELECT 'internal functions (three guards, caller, flags): neither authenticated, anon nor PUBLIC can run them',
       coalesce(NOT has_function_privilege('authenticated', to_regprocedure('public.supplier_bills_guard()'), 'EXECUTE') AND NOT has_function_privilege('anon', to_regprocedure('public.supplier_bills_guard()'), 'EXECUTE') AND NOT has_function_privilege('public', to_regprocedure('public.supplier_bills_guard()'), 'EXECUTE')
                AND NOT has_function_privilege('authenticated', to_regprocedure('public.supplier_bill_lines_guard()'), 'EXECUTE') AND NOT has_function_privilege('anon', to_regprocedure('public.supplier_bill_lines_guard()'), 'EXECUTE') AND NOT has_function_privilege('public', to_regprocedure('public.supplier_bill_lines_guard()'), 'EXECUTE')
                AND NOT has_function_privilege('authenticated', to_regprocedure('public.goods_receipts_bills_guard()'), 'EXECUTE') AND NOT has_function_privilege('anon', to_regprocedure('public.goods_receipts_bills_guard()'), 'EXECUTE') AND NOT has_function_privilege('public', to_regprocedure('public.goods_receipts_bills_guard()'), 'EXECUTE')
                AND NOT has_function_privilege('authenticated', to_regprocedure('public.supplier_bills_caller()'), 'EXECUTE') AND NOT has_function_privilege('anon', to_regprocedure('public.supplier_bills_caller()'), 'EXECUTE') AND NOT has_function_privilege('public', to_regprocedure('public.supplier_bills_caller()'), 'EXECUTE')
                AND NOT has_function_privilege('authenticated', to_regprocedure('public.supplier_bill_flags(uuid,text,uuid,uuid,numeric,numeric,jsonb,uuid)'), 'EXECUTE')
                AND NOT has_function_privilege('anon', to_regprocedure('public.supplier_bill_flags(uuid,text,uuid,uuid,numeric,numeric,jsonb,uuid)'), 'EXECUTE')
                AND NOT has_function_privilege('public', to_regprocedure('public.supplier_bill_flags(uuid,text,uuid,uuid,numeric,numeric,jsonb,uuid)'), 'EXECUTE'), FALSE)
UNION ALL SELECT 'browser functions (enter, approve, reject, void, void with credits): signed-in users can run all five',
       coalesce(has_function_privilege('authenticated', to_regprocedure('public.enter_supplier_bill(text,uuid,text,text,date,date,uuid,uuid,numeric,numeric,numeric,jsonb,uuid,uuid,uuid,text,uuid)'), 'EXECUTE')
                AND has_function_privilege('authenticated', to_regprocedure('public.approve_supplier_bill(uuid,text,boolean)'), 'EXECUTE')
                AND has_function_privilege('authenticated', to_regprocedure('public.reject_supplier_bill(uuid,text)'), 'EXECUTE')
                AND has_function_privilege('authenticated', to_regprocedure('public.void_supplier_bill(uuid,text)'), 'EXECUTE')
                AND has_function_privilege('authenticated', to_regprocedure('public.void_supplier_bill_with_credits(uuid,text)'), 'EXECUTE'), FALSE)
UNION ALL SELECT 'browser functions: anon and PUBLIC can run none of the five',
       coalesce(NOT has_function_privilege('anon', to_regprocedure('public.enter_supplier_bill(text,uuid,text,text,date,date,uuid,uuid,numeric,numeric,numeric,jsonb,uuid,uuid,uuid,text,uuid)'), 'EXECUTE')
                AND NOT has_function_privilege('public', to_regprocedure('public.enter_supplier_bill(text,uuid,text,text,date,date,uuid,uuid,numeric,numeric,numeric,jsonb,uuid,uuid,uuid,text,uuid)'), 'EXECUTE')
                AND NOT has_function_privilege('anon', to_regprocedure('public.approve_supplier_bill(uuid,text,boolean)'), 'EXECUTE') AND NOT has_function_privilege('public', to_regprocedure('public.approve_supplier_bill(uuid,text,boolean)'), 'EXECUTE')
                AND NOT has_function_privilege('anon', to_regprocedure('public.reject_supplier_bill(uuid,text)'), 'EXECUTE') AND NOT has_function_privilege('public', to_regprocedure('public.reject_supplier_bill(uuid,text)'), 'EXECUTE')
                AND NOT has_function_privilege('anon', to_regprocedure('public.void_supplier_bill(uuid,text)'), 'EXECUTE') AND NOT has_function_privilege('public', to_regprocedure('public.void_supplier_bill(uuid,text)'), 'EXECUTE')
                AND NOT has_function_privilege('anon', to_regprocedure('public.void_supplier_bill_with_credits(uuid,text)'), 'EXECUTE') AND NOT has_function_privilege('public', to_regprocedure('public.void_supplier_bill_with_credits(uuid,text)'), 'EXECUTE'), FALSE)
UNION ALL SELECT 'what p193 needs is there: p191 (goods_receipts, goods_receipt_lines, goods_in_line_qty(jsonb)) and p196 (filed_documents, filed_documents_kind_allowed(text))',
       to_regclass('public.goods_receipts') IS NOT NULL AND to_regclass('public.goods_receipt_lines') IS NOT NULL AND to_regprocedure('public.goods_in_line_qty(jsonb)') IS NOT NULL
       AND to_regclass('public.filed_documents') IS NOT NULL AND to_regprocedure('public.filed_documents_kind_allowed(text)') IS NOT NULL
UNION ALL SELECT 'the proposal alone turned nothing on: the two reading helpers are STABLE, and none of the ten p193 functions is a trigger on organization_settings (checks the proposal''s own objects, not any company''s markers)',
       (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.provolatile = 's' AND p.proname IN ('supplier_bills_caller', 'supplier_bill_flags')) = 2
       AND (SELECT count(*) FROM pg_trigger t JOIN pg_proc f ON f.oid = t.tgfoid
             WHERE t.tgrelid = to_regclass('public.organization_settings') AND NOT t.tgisinternal AND f.pronamespace = 'public'::regnamespace
               AND f.proname IN ('supplier_bills_guard', 'supplier_bill_lines_guard', 'goods_receipts_bills_guard', 'supplier_bills_caller', 'supplier_bill_flags',
                                 'enter_supplier_bill', 'approve_supplier_bill', 'reject_supplier_bill', 'void_supplier_bill', 'void_supplier_bill_with_credits')) = 0;
