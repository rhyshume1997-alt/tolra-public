-- NEW, UNREVIEWED verify queries written 15 Dec 2026. Untested on any hosted database; to be proven by the scratch rehearsal (supabase/proposals/p191_goods_in.rehearsal.md).
-- Proposed release 191 (goods in / GRN; supabase/proposals/p191_goods_in.sql, rollback p191_goods_in.rollback.sql). Read only: every row should be TRUE (24).
-- Inputs: none. Outputs: one row per check (check_name, ok). Must not change: this file only reads (catalogue queries only: it calls none of the new functions,
-- writes nothing and makes no temp table). A missing object gives FALSE, not NULL. Function bodies are not fingerprinted. service_role is not checked: p191 never grants
-- or revokes anything for it. The row 'the install itself switched nothing on' checks only what p191's own objects could write (no default, no trigger, no stored
-- default naming goods-in:on); it does NOT say no company has the goods-in:on marker, because a scratch company may have it from an earlier test.
SELECT 'both tables exist as ordinary tables with row security on' AS check_name,
       coalesce((SELECT count(*) FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relname IN ('goods_receipts', 'goods_receipt_lines') AND c.relkind = 'r' AND c.relrowsecurity) = 2, FALSE) AS ok
UNION ALL SELECT 'goods_receipts has the 19 columns, types and not-null flags as written',
       coalesce((SELECT string_agg(a.attname || ':' || format_type(a.atttypid, a.atttypmod) || ':' || a.attnotnull::text, ',' ORDER BY a.attnum) FROM pg_attribute a WHERE a.attrelid = to_regclass('public.goods_receipts') AND a.attnum > 0 AND NOT a.attisdropped)
       = 'id:uuid:true,organization_id:uuid:true,purchase_order_id:uuid:true,grn_no:text:true,received_on:date:true,supplier_dn_ref:text:false,supplier_dn_attachment_id:uuid:false,inbound_email_id:uuid:false,graph_attachment_id:text:false,in_full:boolean:true,over_delivery_accepted:boolean:true,po_status_before:text:true,po_status_after:text:true,request_id:uuid:true,received_by:uuid:true,received_at:timestamp with time zone:true,voided_at:timestamp with time zone:false,voided_by:uuid:false,void_reason:text:false', FALSE)
UNION ALL SELECT 'goods_receipt_lines has the 8 columns, types and not-null flags as written',
       coalesce((SELECT string_agg(a.attname || ':' || format_type(a.atttypid, a.atttypmod) || ':' || a.attnotnull::text, ',' ORDER BY a.attnum) FROM pg_attribute a WHERE a.attrelid = to_regclass('public.goods_receipt_lines') AND a.attnum > 0 AND NOT a.attisdropped)
       = 'id:uuid:true,organization_id:uuid:true,goods_receipt_id:uuid:true,purchase_order_id:uuid:true,po_line_index:integer:true,description:text:true,qty_ordered:numeric(14,3):true,qty_received:numeric(14,3):true', FALSE)
UNION ALL SELECT 'column defaults are as written (ids, in_full and over_delivery_accepted false, received_at clock_timestamp())',
       coalesce((SELECT string_agg(a.attname || '=' || pg_get_expr(d.adbin, d.adrelid), ',' ORDER BY a.attname) FROM pg_attrdef d JOIN pg_attribute a ON a.attrelid = d.adrelid AND a.attnum = d.adnum WHERE d.adrelid = to_regclass('public.goods_receipts'))
       = 'id=gen_random_uuid(),in_full=false,over_delivery_accepted=false,received_at=clock_timestamp()', FALSE)
       AND coalesce((SELECT string_agg(a.attname || '=' || pg_get_expr(d.adbin, d.adrelid), ',' ORDER BY a.attname) FROM pg_attrdef d JOIN pg_attribute a ON a.attrelid = d.adrelid AND a.attnum = d.adnum WHERE d.adrelid = to_regclass('public.goods_receipt_lines')) = 'id=gen_random_uuid()', FALSE)
UNION ALL SELECT 'goods_receipts has exactly the primary key, two unique and eight check constraints named as written',
       coalesce((SELECT string_agg(c.conname || ':' || c.contype::text, ',' ORDER BY c.conname) FROM pg_constraint c WHERE c.conrelid = to_regclass('public.goods_receipts') AND c.contype IN ('p', 'u', 'c'))
       = 'goods_receipts_after:c,goods_receipts_attachment_with_email:c,goods_receipts_before:c,goods_receipts_dn_ref:c,goods_receipts_graph_attachment:c,goods_receipts_grn_no:c,goods_receipts_grn_unique:u,goods_receipts_pkey:p,goods_receipts_request_unique:u,goods_receipts_void_fits:c,goods_receipts_void_reason:c', FALSE)
UNION ALL SELECT 'goods_receipt_lines has exactly the primary key, one unique and four check constraints named as written',
       coalesce((SELECT string_agg(c.conname || ':' || c.contype::text, ',' ORDER BY c.conname) FROM pg_constraint c WHERE c.conrelid = to_regclass('public.goods_receipt_lines') AND c.contype IN ('p', 'u', 'c'))
       = 'goods_receipt_lines_description:c,goods_receipt_lines_index:c,goods_receipt_lines_one_per_line:u,goods_receipt_lines_ordered:c,goods_receipt_lines_pkey:p,goods_receipt_lines_received:c', FALSE)
UNION ALL SELECT 'the unique keys are (organization_id, grn_no), (organization_id, request_id) and (goods_receipt_id, po_line_index)',
       coalesce((SELECT pg_get_constraintdef(c.oid) FROM pg_constraint c WHERE c.conrelid = to_regclass('public.goods_receipts') AND c.conname = 'goods_receipts_grn_unique') = 'UNIQUE (organization_id, grn_no)', FALSE)
       AND coalesce((SELECT pg_get_constraintdef(c.oid) FROM pg_constraint c WHERE c.conrelid = to_regclass('public.goods_receipts') AND c.conname = 'goods_receipts_request_unique') = 'UNIQUE (organization_id, request_id)', FALSE)
       AND coalesce((SELECT pg_get_constraintdef(c.oid) FROM pg_constraint c WHERE c.conrelid = to_regclass('public.goods_receipt_lines') AND c.conname = 'goods_receipt_lines_one_per_line') = 'UNIQUE (goods_receipt_id, po_line_index)', FALSE)
UNION ALL SELECT 'goods_receipts foreign keys: email and delivery note file set null, purchase order restrict, organization no action',
       coalesce((SELECT string_agg(a.attname || '>' || r.relname || ':' || c.confdeltype::text, ',' ORDER BY a.attname) FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1] JOIN pg_class r ON r.oid = c.confrelid WHERE c.conrelid = to_regclass('public.goods_receipts') AND c.contype = 'f')
       = 'inbound_email_id>inbound_emails:n,organization_id>organizations:a,purchase_order_id>purchase_orders:r,supplier_dn_attachment_id>document_attachments:n', FALSE)
UNION ALL SELECT 'goods_receipt_lines foreign keys: receipt and purchase order restrict, organization no action',
       coalesce((SELECT string_agg(a.attname || '>' || r.relname || ':' || c.confdeltype::text, ',' ORDER BY a.attname) FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1] JOIN pg_class r ON r.oid = c.confrelid WHERE c.conrelid = to_regclass('public.goods_receipt_lines') AND c.contype = 'f')
       = 'goods_receipt_id>goods_receipts:r,organization_id>organizations:a,purchase_order_id>purchase_orders:r', FALSE)
UNION ALL SELECT 'the two secondary indexes exist as written',
       coalesce((SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'idx_goods_receipts_po') = 'CREATE INDEX idx_goods_receipts_po ON public.goods_receipts USING btree (purchase_order_id, received_at)', FALSE)
       AND coalesce((SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'idx_goods_receipt_lines_po') = 'CREATE INDEX idx_goods_receipt_lines_po ON public.goods_receipt_lines USING btree (purchase_order_id, po_line_index)', FALSE)
UNION ALL SELECT 'each table has exactly one policy: a SELECT policy for authenticated, admin and office with the purchase-orders section, own company',
       coalesce((SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename IN ('goods_receipts', 'goods_receipt_lines')) = 2, FALSE)
       AND coalesce((SELECT count(*) FROM pg_policies p WHERE p.schemaname = 'public' AND p.permissive = 'PERMISSIVE' AND p.cmd = 'SELECT' AND p.roles = ARRAY['authenticated']::name[]
                       AND ((p.tablename = 'goods_receipts' AND p.policyname = 'goods_receipts rbac select') OR (p.tablename = 'goods_receipt_lines' AND p.policyname = 'goods_receipt_lines rbac select'))
                       AND p.qual LIKE '%organization_id%current_user_organization_id%' AND p.qual LIKE '%has_org_role%' AND p.qual LIKE '%admin%' AND p.qual LIKE '%office%' AND p.qual LIKE '%section_allowed%' AND p.qual LIKE '%purchase-orders%') = 2, FALSE)
UNION ALL SELECT 'table grants: authenticated can only SELECT; anon and PUBLIC have nothing, on both tables',
       coalesce(has_table_privilege('authenticated', to_regclass('public.goods_receipts'), 'SELECT') AND has_table_privilege('authenticated', to_regclass('public.goods_receipt_lines'), 'SELECT'), FALSE)
       AND coalesce(NOT (has_table_privilege('authenticated', to_regclass('public.goods_receipts'), 'INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER') OR has_table_privilege('authenticated', to_regclass('public.goods_receipt_lines'), 'INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')), FALSE)
       AND coalesce(NOT (has_table_privilege('anon', to_regclass('public.goods_receipts'), 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER') OR has_table_privilege('anon', to_regclass('public.goods_receipt_lines'), 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')), FALSE)
       AND coalesce(NOT (has_table_privilege('public', to_regclass('public.goods_receipts'), 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER') OR has_table_privilege('public', to_regclass('public.goods_receipt_lines'), 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')), FALSE)
UNION ALL SELECT 'goods_receipts has its six triggers, all enabled, with the right timing, level and function',
       coalesce((SELECT string_agg(t.tgname || ':' || t.tgtype::text || ':' || t.tgenabled::text || ':' || t.tgnargs::text || ':' || f.proname, ',' ORDER BY t.tgname) FROM pg_trigger t JOIN pg_proc f ON f.oid = t.tgfoid WHERE t.tgrelid = to_regclass('public.goods_receipts') AND NOT t.tgisinternal)
       = 'admin_mfa:30:O:0:require_admin_mfa_guard,goods_receipts_guard:27:O:0:goods_receipts_guard,support_read_only:30:O:0:support_readonly_guard,zz_same_org_inbound_email_id:23:O:2:enforce_same_org_parent,zz_same_org_purchase_order_id:23:O:2:enforce_same_org_parent,zz_same_org_supplier_dn_attachment_id:23:O:2:enforce_same_org_parent', FALSE)
UNION ALL SELECT 'goods_receipt_lines has its five triggers, all enabled, with the right timing, level and function',
       coalesce((SELECT string_agg(t.tgname || ':' || t.tgtype::text || ':' || t.tgenabled::text || ':' || t.tgnargs::text || ':' || f.proname, ',' ORDER BY t.tgname) FROM pg_trigger t JOIN pg_proc f ON f.oid = t.tgfoid WHERE t.tgrelid = to_regclass('public.goods_receipt_lines') AND NOT t.tgisinternal)
       = 'admin_mfa:30:O:0:require_admin_mfa_guard,goods_receipt_lines_guard:27:O:0:goods_receipt_lines_guard,support_read_only:30:O:0:support_readonly_guard,zz_same_org_goods_receipt_id:23:O:2:enforce_same_org_parent,zz_same_org_purchase_order_id:23:O:2:enforce_same_org_parent', FALSE)
UNION ALL SELECT 'the eight p191 functions exist, one of each name (no overloads)',
       coalesce((SELECT count(*) = 8 AND count(DISTINCT p.proname) = 8 FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('goods_receipts_guard', 'goods_receipt_lines_guard', 'goods_in_caller', 'goods_in_line_qty', 'goods_in_receive', 'receive_purchase_order_lines', 'receive_purchase_order_in_full', 'void_goods_receipt')), FALSE)
UNION ALL SELECT 'each function exists with the signature the proposal gives it',
       to_regprocedure('public.goods_receipts_guard()') IS NOT NULL AND to_regprocedure('public.goods_receipt_lines_guard()') IS NOT NULL AND to_regprocedure('public.goods_in_caller()') IS NOT NULL
       AND to_regprocedure('public.goods_in_line_qty(jsonb)') IS NOT NULL AND to_regprocedure('public.goods_in_receive(uuid,jsonb,boolean,date,text,uuid,uuid,text,boolean,uuid)') IS NOT NULL
       AND to_regprocedure('public.receive_purchase_order_lines(uuid,jsonb,date,text,uuid,uuid,text,boolean,uuid)') IS NOT NULL
       AND to_regprocedure('public.receive_purchase_order_in_full(uuid,date,text,uuid,uuid,text,uuid)') IS NOT NULL AND to_regprocedure('public.void_goods_receipt(uuid,text)') IS NOT NULL
UNION ALL SELECT 'all eight are SECURITY DEFINER with search_path = pg_catalog, public',
       coalesce((SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('goods_receipts_guard', 'goods_receipt_lines_guard', 'goods_in_caller', 'goods_in_line_qty', 'goods_in_receive', 'receive_purchase_order_lines', 'receive_purchase_order_in_full', 'void_goods_receipt')
                        AND p.prosecdef AND p.proconfig = ARRAY['search_path=pg_catalog, public']) = 8, FALSE)
UNION ALL SELECT 'language, return type and volatility are as written (caller stable, line_qty immutable and sql, the rest volatile plpgsql)',
       coalesce((SELECT string_agg(p.proname || ':' || l.lanname || ':' || p.prorettype::regtype::text || ':' || p.provolatile::text, ',' ORDER BY p.proname) FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang
                  WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('goods_receipts_guard', 'goods_receipt_lines_guard', 'goods_in_caller', 'goods_in_line_qty', 'goods_in_receive', 'receive_purchase_order_lines', 'receive_purchase_order_in_full', 'void_goods_receipt'))
       = 'goods_in_caller:plpgsql:uuid:s,goods_in_line_qty:sql:numeric:i,goods_in_receive:plpgsql:jsonb:v,goods_receipt_lines_guard:plpgsql:trigger:v,goods_receipts_guard:plpgsql:trigger:v,receive_purchase_order_in_full:plpgsql:jsonb:v,receive_purchase_order_lines:plpgsql:jsonb:v,void_goods_receipt:plpgsql:jsonb:v', FALSE)
UNION ALL SELECT 'the five internal functions cannot be run by authenticated, anon or PUBLIC',
       coalesce((SELECT count(*) FROM pg_proc p WHERE p.oid = ANY (ARRAY[to_regprocedure('public.goods_receipts_guard()'), to_regprocedure('public.goods_receipt_lines_guard()'), to_regprocedure('public.goods_in_caller()'), to_regprocedure('public.goods_in_line_qty(jsonb)'),
                                                                        to_regprocedure('public.goods_in_receive(uuid,jsonb,boolean,date,text,uuid,uuid,text,boolean,uuid)')]::oid[])
                        AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE') AND NOT has_function_privilege('anon', p.oid, 'EXECUTE') AND NOT has_function_privilege('public', p.oid, 'EXECUTE')) = 5, FALSE)
UNION ALL SELECT 'the three browser functions can be run by signed-in users',
       coalesce(has_function_privilege('authenticated', to_regprocedure('public.receive_purchase_order_lines(uuid,jsonb,date,text,uuid,uuid,text,boolean,uuid)'), 'EXECUTE')
                AND has_function_privilege('authenticated', to_regprocedure('public.receive_purchase_order_in_full(uuid,date,text,uuid,uuid,text,uuid)'), 'EXECUTE')
                AND has_function_privilege('authenticated', to_regprocedure('public.void_goods_receipt(uuid,text)'), 'EXECUTE'), FALSE)
UNION ALL SELECT 'the three browser functions cannot be run by anon or PUBLIC',
       coalesce(NOT (has_function_privilege('anon', to_regprocedure('public.receive_purchase_order_lines(uuid,jsonb,date,text,uuid,uuid,text,boolean,uuid)'), 'EXECUTE') OR has_function_privilege('public', to_regprocedure('public.receive_purchase_order_lines(uuid,jsonb,date,text,uuid,uuid,text,boolean,uuid)'), 'EXECUTE')
                     OR has_function_privilege('anon', to_regprocedure('public.receive_purchase_order_in_full(uuid,date,text,uuid,uuid,text,uuid)'), 'EXECUTE') OR has_function_privilege('public', to_regprocedure('public.receive_purchase_order_in_full(uuid,date,text,uuid,uuid,text,uuid)'), 'EXECUTE')
                     OR has_function_privilege('anon', to_regprocedure('public.void_goods_receipt(uuid,text)'), 'EXECUTE') OR has_function_privilege('public', to_regprocedure('public.void_goods_receipt(uuid,text)'), 'EXECUTE')), FALSE)
UNION ALL SELECT 'the helpers p191 calls exist (the same list its own start-up check needs)',
       to_regclass('public.purchase_orders') IS NOT NULL AND to_regclass('public.document_attachments') IS NOT NULL AND to_regclass('public.inbound_emails') IS NOT NULL AND to_regclass('public.organization_settings') IS NOT NULL
       AND to_regprocedure('public.assert_privileged_aal()') IS NOT NULL AND to_regprocedure('public.my_session()') IS NOT NULL AND to_regprocedure('public.has_org_role(text[])') IS NOT NULL
       AND to_regprocedure('public.section_allowed(text)') IS NOT NULL AND to_regprocedure('public.enforce_same_org_parent()') IS NOT NULL AND to_regprocedure('public.support_readonly_guard()') IS NOT NULL
       AND to_regprocedure('public.require_admin_mfa_guard()') IS NOT NULL
UNION ALL SELECT 'the install itself switched nothing on: no default, trigger or p191 column default names goods-in:on, and no trigger on organization_settings runs a p191 function',
       coalesce((SELECT NOT coalesce(pg_get_expr(d.adbin, d.adrelid) LIKE '%goods-in:on%', FALSE) FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum WHERE a.attrelid = to_regclass('public.organization_settings') AND a.attname = 'hidden_nav' AND NOT a.attisdropped), FALSE)
       AND coalesce(NOT EXISTS (SELECT 1 FROM pg_attrdef d WHERE d.adrelid IN (to_regclass('public.goods_receipts'), to_regclass('public.goods_receipt_lines')) AND pg_get_expr(d.adbin, d.adrelid) LIKE '%goods-in%'), FALSE)
       AND coalesce(NOT EXISTS (SELECT 1 FROM pg_trigger t JOIN pg_proc f ON f.oid = t.tgfoid WHERE t.tgrelid = to_regclass('public.organization_settings') AND NOT t.tgisinternal
                                  AND f.proname IN ('goods_receipts_guard', 'goods_receipt_lines_guard', 'goods_in_caller', 'goods_in_line_qty', 'goods_in_receive', 'receive_purchase_order_lines', 'receive_purchase_order_in_full', 'void_goods_receipt')), FALSE)
UNION ALL SELECT 'the company switch is read from organization_settings.hidden_nav, so that column exists',
       coalesce((SELECT count(*) = 1 FROM pg_attribute a WHERE a.attrelid = to_regclass('public.organization_settings') AND a.attname = 'hidden_nav' AND NOT a.attisdropped), FALSE);
