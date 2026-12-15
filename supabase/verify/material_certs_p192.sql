-- NEW, UNREVIEWED verify queries written 15 Dec 2026. Untested on any hosted database; to be proven by the scratch rehearsal (supabase/proposals/p192_material_certs.rehearsal.md).
-- Proposed release 192 (material certs; supabase/proposals/p192_material_certs.sql, rollback p192_material_certs.rollback.sql). Read only: every row should be TRUE (20).
-- Inputs: none. Outputs: one row per check (check_name, ok). Must not change: this file only reads (catalogue queries only: it calls none of the new functions,
-- writes nothing and makes no temp table). A missing object gives FALSE, not NULL. Function bodies are not fingerprinted. service_role is not checked: p192 never grants
-- or revokes anything for it. The row 'the install itself switched nothing on' checks only what p192's own objects could write (no default, no trigger, no stored
-- default naming material-certs:on); it does NOT say no company has the material-certs:on marker, because a scratch company may have it from an earlier test.
SELECT 'the table exists as an ordinary table with row security on' AS check_name,
       coalesce((SELECT count(*) FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relname = 'material_certs' AND c.relkind = 'r' AND c.relrowsecurity) = 1, FALSE) AS ok
UNION ALL SELECT 'material_certs has the 24 columns, types and not-null flags as written',
       coalesce((SELECT string_agg(a.attname || ':' || format_type(a.atttypid, a.atttypmod) || ':' || a.attnotnull::text, ',' ORDER BY a.attnum) FROM pg_attribute a WHERE a.attrelid = to_regclass('public.material_certs') AND a.attnum > 0 AND NOT a.attisdropped)
       = 'id:uuid:true,organization_id:uuid:true,purchase_order_id:uuid:true,po_line_index:integer:true,po_line_description:text:true,job_id:uuid:false,po_attachment_id:uuid:false,job_file_id:uuid:false,inbound_email_id:uuid:false,graph_attachment_id:text:false,suggested_cert_no:text:false,suggested_heat_no:text:false,suggestion_source:text:true,cert_no:text:false,heat_no:text:false,state:text:true,request_id:uuid:true,recorded_by:uuid:true,recorded_at:timestamp with time zone:true,confirmed_by:uuid:false,confirmed_at:timestamp with time zone:false,removed_by:uuid:false,removed_at:timestamp with time zone:false,remove_reason:text:false', FALSE)
UNION ALL SELECT 'column defaults are as written (id gen_random_uuid(), recorded_at now(), nothing else)',
       coalesce((SELECT string_agg(a.attname || '=' || pg_get_expr(d.adbin, d.adrelid), ',' ORDER BY a.attname) FROM pg_attrdef d JOIN pg_attribute a ON a.attrelid = d.adrelid AND a.attnum = d.adnum WHERE d.adrelid = to_regclass('public.material_certs'))
       = 'id=gen_random_uuid(),recorded_at=now()', FALSE)
UNION ALL SELECT 'material_certs has exactly the primary key, one unique and fourteen check constraints named as written',
       coalesce((SELECT string_agg(c.conname || ':' || c.contype::text, ',' ORDER BY c.conname) FROM pg_constraint c WHERE c.conrelid = to_regclass('public.material_certs') AND c.contype IN ('p', 'u', 'c'))
       = 'material_certs_attachment_with_email:c,material_certs_cert:c,material_certs_confirmed_fits:c,material_certs_graph_attachment:c,material_certs_heat:c,material_certs_line:c,material_certs_line_description:c,material_certs_pkey:p,material_certs_remove_reason:c,material_certs_removed_fits:c,material_certs_request_unique:u,material_certs_source:c,material_certs_state:c,material_certs_state_fits:c,material_certs_suggested_cert:c,material_certs_suggested_heat:c', FALSE)
UNION ALL SELECT 'the unique key is (organization_id, request_id)',
       coalesce((SELECT pg_get_constraintdef(c.oid) FROM pg_constraint c WHERE c.conrelid = to_regclass('public.material_certs') AND c.conname = 'material_certs_request_unique') = 'UNIQUE (organization_id, request_id)', FALSE)
UNION ALL SELECT 'foreign keys: purchase order and job restrict; email, PO file and job file set null; organization no action',
       coalesce((SELECT string_agg(a.attname || '>' || r.relname || ':' || c.confdeltype::text, ',' ORDER BY a.attname) FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1] JOIN pg_class r ON r.oid = c.confrelid WHERE c.conrelid = to_regclass('public.material_certs') AND c.contype = 'f')
       = 'inbound_email_id>inbound_emails:n,job_file_id>job_files:n,job_id>jobs:r,organization_id>organizations:a,po_attachment_id>document_attachments:n,purchase_order_id>purchase_orders:r', FALSE)
UNION ALL SELECT 'the three secondary indexes exist as written (the job and heat ones are partial)',
       coalesce((SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'idx_material_certs_po') = 'CREATE INDEX idx_material_certs_po ON public.material_certs USING btree (purchase_order_id, po_line_index)', FALSE)
       AND coalesce((SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'idx_material_certs_job') = 'CREATE INDEX idx_material_certs_job ON public.material_certs USING btree (job_id) WHERE (job_id IS NOT NULL)', FALSE)
       AND coalesce((SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'idx_material_certs_heat') = 'CREATE INDEX idx_material_certs_heat ON public.material_certs USING btree (organization_id, lower(heat_no)) WHERE (state = ''confirmed''::text)', FALSE)
UNION ALL SELECT 'the table has exactly one policy: a SELECT policy for authenticated, admin and office with the purchase-orders section, own company',
       coalesce((SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'material_certs') = 1, FALSE)
       AND coalesce((SELECT count(*) FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = 'material_certs' AND p.policyname = 'material_certs rbac select' AND p.permissive = 'PERMISSIVE' AND p.cmd = 'SELECT' AND p.roles = ARRAY['authenticated']::name[]
                       AND p.qual LIKE '%organization_id%current_user_organization_id%' AND p.qual LIKE '%has_org_role%' AND p.qual LIKE '%admin%' AND p.qual LIKE '%office%' AND p.qual LIKE '%section_allowed%' AND p.qual LIKE '%purchase-orders%') = 1, FALSE)
UNION ALL SELECT 'table grants: authenticated can only SELECT; anon and PUBLIC have nothing',
       coalesce(has_table_privilege('authenticated', to_regclass('public.material_certs'), 'SELECT'), FALSE)
       AND coalesce(NOT has_table_privilege('authenticated', to_regclass('public.material_certs'), 'INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER'), FALSE)
       AND coalesce(NOT has_table_privilege('anon', to_regclass('public.material_certs'), 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER'), FALSE)
       AND coalesce(NOT has_table_privilege('public', to_regclass('public.material_certs'), 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER'), FALSE)
UNION ALL SELECT 'material_certs has its eight triggers, all enabled, with the right timing, level and function',
       coalesce((SELECT string_agg(t.tgname || ':' || t.tgtype::text || ':' || t.tgenabled::text || ':' || t.tgnargs::text || ':' || f.proname, ',' ORDER BY t.tgname) FROM pg_trigger t JOIN pg_proc f ON f.oid = t.tgfoid WHERE t.tgrelid = to_regclass('public.material_certs') AND NOT t.tgisinternal)
       = 'admin_mfa:30:O:0:require_admin_mfa_guard,material_certs_guard:27:O:0:material_certs_guard,support_read_only:30:O:0:support_readonly_guard,zz_same_org_inbound_email_id:23:O:2:enforce_same_org_parent,zz_same_org_job_file_id:23:O:2:enforce_same_org_parent,zz_same_org_job_id:23:O:2:enforce_same_org_parent,zz_same_org_po_attachment_id:23:O:2:enforce_same_org_parent,zz_same_org_purchase_order_id:23:O:2:enforce_same_org_parent', FALSE)
UNION ALL SELECT 'the six p192 functions exist, one of each name (no overloads)',
       coalesce((SELECT count(*) = 6 AND count(DISTINCT p.proname) = 6 FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('material_certs_guard', 'material_certs_caller', 'material_cert_number', 'record_material_cert', 'confirm_material_cert', 'remove_material_cert')), FALSE)
UNION ALL SELECT 'each function exists with the signature the proposal gives it',
       to_regprocedure('public.material_certs_guard()') IS NOT NULL AND to_regprocedure('public.material_certs_caller()') IS NOT NULL AND to_regprocedure('public.material_cert_number(text)') IS NOT NULL
       AND to_regprocedure('public.record_material_cert(uuid,integer,uuid,uuid,uuid,text,text,text,uuid,text,uuid)') IS NOT NULL
       AND to_regprocedure('public.confirm_material_cert(uuid,text,text)') IS NOT NULL AND to_regprocedure('public.remove_material_cert(uuid,text)') IS NOT NULL
UNION ALL SELECT 'all six are SECURITY DEFINER with search_path = pg_catalog, public',
       coalesce((SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('material_certs_guard', 'material_certs_caller', 'material_cert_number', 'record_material_cert', 'confirm_material_cert', 'remove_material_cert')
                        AND p.prosecdef AND p.proconfig = ARRAY['search_path=pg_catalog, public']) = 6, FALSE)
UNION ALL SELECT 'language, return type and volatility are as written (caller stable, cert_number immutable and sql, the rest volatile plpgsql)',
       coalesce((SELECT string_agg(p.proname || ':' || l.lanname || ':' || p.prorettype::regtype::text || ':' || p.provolatile::text, ',' ORDER BY p.proname) FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang
                  WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('material_certs_guard', 'material_certs_caller', 'material_cert_number', 'record_material_cert', 'confirm_material_cert', 'remove_material_cert'))
       = 'confirm_material_cert:plpgsql:jsonb:v,material_cert_number:sql:text:i,material_certs_caller:plpgsql:uuid:s,material_certs_guard:plpgsql:trigger:v,record_material_cert:plpgsql:jsonb:v,remove_material_cert:plpgsql:jsonb:v', FALSE)
UNION ALL SELECT 'the three internal functions cannot be run by authenticated, anon or PUBLIC',
       coalesce((SELECT count(*) FROM pg_proc p WHERE p.oid = ANY (ARRAY[to_regprocedure('public.material_certs_guard()'), to_regprocedure('public.material_certs_caller()'), to_regprocedure('public.material_cert_number(text)')]::oid[])
                        AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE') AND NOT has_function_privilege('anon', p.oid, 'EXECUTE') AND NOT has_function_privilege('public', p.oid, 'EXECUTE')) = 3, FALSE)
UNION ALL SELECT 'the three browser functions can be run by signed-in users',
       coalesce(has_function_privilege('authenticated', to_regprocedure('public.record_material_cert(uuid,integer,uuid,uuid,uuid,text,text,text,uuid,text,uuid)'), 'EXECUTE')
                AND has_function_privilege('authenticated', to_regprocedure('public.confirm_material_cert(uuid,text,text)'), 'EXECUTE')
                AND has_function_privilege('authenticated', to_regprocedure('public.remove_material_cert(uuid,text)'), 'EXECUTE'), FALSE)
UNION ALL SELECT 'the three browser functions cannot be run by anon or PUBLIC',
       coalesce(NOT (has_function_privilege('anon', to_regprocedure('public.record_material_cert(uuid,integer,uuid,uuid,uuid,text,text,text,uuid,text,uuid)'), 'EXECUTE') OR has_function_privilege('public', to_regprocedure('public.record_material_cert(uuid,integer,uuid,uuid,uuid,text,text,text,uuid,text,uuid)'), 'EXECUTE')
                     OR has_function_privilege('anon', to_regprocedure('public.confirm_material_cert(uuid,text,text)'), 'EXECUTE') OR has_function_privilege('public', to_regprocedure('public.confirm_material_cert(uuid,text,text)'), 'EXECUTE')
                     OR has_function_privilege('anon', to_regprocedure('public.remove_material_cert(uuid,text)'), 'EXECUTE') OR has_function_privilege('public', to_regprocedure('public.remove_material_cert(uuid,text)'), 'EXECUTE')), FALSE)
UNION ALL SELECT 'the helpers and tables p192 calls exist (the same list its own start-up check needs)',
       to_regclass('public.purchase_orders') IS NOT NULL AND to_regclass('public.document_attachments') IS NOT NULL AND to_regclass('public.job_files') IS NOT NULL AND to_regclass('public.jobs') IS NOT NULL
       AND to_regclass('public.inbound_emails') IS NOT NULL AND to_regclass('public.organization_settings') IS NOT NULL
       AND to_regprocedure('public.assert_privileged_aal()') IS NOT NULL AND to_regprocedure('public.my_session()') IS NOT NULL AND to_regprocedure('public.has_org_role(text[])') IS NOT NULL
       AND to_regprocedure('public.section_allowed(text)') IS NOT NULL AND to_regprocedure('public.enforce_same_org_parent()') IS NOT NULL AND to_regprocedure('public.support_readonly_guard()') IS NOT NULL
       AND to_regprocedure('public.require_admin_mfa_guard()') IS NOT NULL
UNION ALL SELECT 'the install itself switched nothing on: no default, trigger or p192 column default names material-certs:on, and no trigger on organization_settings runs a p192 function',
       coalesce((SELECT NOT coalesce(pg_get_expr(d.adbin, d.adrelid) LIKE '%material-certs:on%', FALSE) FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum WHERE a.attrelid = to_regclass('public.organization_settings') AND a.attname = 'hidden_nav' AND NOT a.attisdropped), FALSE)
       AND coalesce(NOT EXISTS (SELECT 1 FROM pg_attrdef d WHERE d.adrelid = to_regclass('public.material_certs') AND pg_get_expr(d.adbin, d.adrelid) LIKE '%material-certs%'), FALSE)
       AND coalesce(NOT EXISTS (SELECT 1 FROM pg_trigger t JOIN pg_proc f ON f.oid = t.tgfoid WHERE t.tgrelid = to_regclass('public.organization_settings') AND NOT t.tgisinternal
                                  AND f.proname IN ('material_certs_guard', 'material_certs_caller', 'material_cert_number', 'record_material_cert', 'confirm_material_cert', 'remove_material_cert')), FALSE)
UNION ALL SELECT 'the company switch is read from organization_settings.hidden_nav, so that column exists',
       coalesce((SELECT count(*) = 1 FROM pg_attribute a WHERE a.attrelid = to_regclass('public.organization_settings') AND a.attname = 'hidden_nav' AND NOT a.attisdropped), FALSE);
