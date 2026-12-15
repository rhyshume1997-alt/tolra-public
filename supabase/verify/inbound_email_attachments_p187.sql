-- NEW, UNREVIEWED verify queries, written 15 Dec 2026, untested on a database; to be proven by the scratch rehearsal of p187.
-- Verifies p187 (supabase/proposals/p187_inbound_email_attachments.sql; rollback p187_inbound_email_attachments.rollback.sql; notes p187_inbound_email_attachments.rehearsal.md)
-- after it is applied. Read only: every row should be TRUE (22).
-- Inputs: none. Outputs: one row per check (check_name, ok). Must not change anything: this file only reads the catalogues (no writes, no calls
-- to any function the proposal adds, no temp tables). p187 adds no function, so there are no function checks. Not asserted because the proposal
-- does not state it: table owner, FORCE row security, the grants of the storage.objects table itself, any service_role right on the bucket.
SELECT 'table inbound_email_attachments exists (ordinary table) with row security on' AS check_name,
       coalesce((SELECT c.relkind = 'r' AND c.relrowsecurity FROM pg_class c WHERE c.oid = to_regclass('public.inbound_email_attachments')), false) AS ok
UNION ALL SELECT 'the eleven columns exist with the proposed types and not-null',
       coalesce((SELECT array_agg(a.attname || ':' || format_type(a.atttypid, a.atttypmod) || ':' || a.attnotnull::text ORDER BY a.attname) = ARRAY[
          'content_type:text:false', 'created_at:timestamp with time zone:true', 'file_name:text:true', 'graph_attachment_id:text:true', 'id:uuid:true',
          'inbound_email_id:uuid:true', 'is_inline:boolean:true', 'organization_id:uuid:true', 'sha256:text:false', 'size_bytes:bigint:true', 'storage_path:text:false']
        FROM pg_attribute a WHERE a.attrelid = to_regclass('public.inbound_email_attachments') AND a.attnum > 0 AND NOT a.attisdropped), false)
UNION ALL SELECT 'defaults: id gen_random_uuid(), is_inline false, created_at now()',
       coalesce((SELECT count(*) = 3 FROM pg_attrdef d JOIN pg_attribute a ON a.attrelid = d.adrelid AND a.attnum = d.adnum
         WHERE d.adrelid = to_regclass('public.inbound_email_attachments')
           AND ((a.attname = 'id' AND pg_get_expr(d.adbin, d.adrelid) LIKE '%gen_random_uuid()%')
             OR (a.attname = 'is_inline' AND pg_get_expr(d.adbin, d.adrelid) = 'false')
             OR (a.attname = 'created_at' AND pg_get_expr(d.adbin, d.adrelid) LIKE '%now()%'))), false)
UNION ALL SELECT 'primary key is id',
       coalesce((SELECT count(*) = 1 FROM pg_constraint k WHERE k.conrelid = to_regclass('public.inbound_email_attachments') AND k.contype = 'p' AND k.conkey = ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid = k.conrelid AND attname = 'id')]), false)
UNION ALL SELECT 'foreign keys: organization_id to organizations and inbound_email_id to inbound_emails, both ON DELETE CASCADE',
       coalesce((SELECT count(*) = 2 FROM pg_constraint k WHERE k.conrelid = to_regclass('public.inbound_email_attachments') AND k.contype = 'f' AND k.confdeltype = 'c'
         AND ((k.confrelid = to_regclass('public.organizations') AND k.conkey = ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid = k.conrelid AND attname = 'organization_id')])
           OR (k.confrelid = to_regclass('public.inbound_emails') AND k.conkey = ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid = k.conrelid AND attname = 'inbound_email_id')]))), false)
UNION ALL SELECT 'unique (inbound_email_id, graph_attachment_id) named inbound_email_attachments_one_per_attachment',
       coalesce((SELECT count(*) = 1 FROM pg_constraint k WHERE k.conrelid = to_regclass('public.inbound_email_attachments') AND k.contype = 'u' AND k.conname = 'inbound_email_attachments_one_per_attachment'
         AND k.conkey = ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid = k.conrelid AND attname = 'inbound_email_id'), (SELECT attnum FROM pg_attribute WHERE attrelid = k.conrelid AND attname = 'graph_attachment_id')]), false)
UNION ALL SELECT 'check inbound_email_attachments_in_company_folder keeps storage_path in the company folder',
       coalesce((SELECT count(*) = 1 FROM pg_constraint k WHERE k.conrelid = to_regclass('public.inbound_email_attachments') AND k.contype = 'c' AND k.conname = 'inbound_email_attachments_in_company_folder'
         AND pg_get_constraintdef(k.oid) LIKE '%split_part(storage_path%organization_id%'), false)
UNION ALL SELECT 'column checks exist: size 0..31457280, sha256 64 hex, name and attachment id lengths, path length, type length (six checks besides the folder one)',
       coalesce((SELECT count(*) FILTER (WHERE pg_get_constraintdef(k.oid) LIKE '%31457280%') = 1
                    AND count(*) FILTER (WHERE pg_get_constraintdef(k.oid) LIKE '%^[0-9a-f]{64}$%') = 1
                    AND count(*) FILTER (WHERE pg_get_constraintdef(k.oid) LIKE '%graph_attachment_id%1024%') = 1
                    AND count(*) FILTER (WHERE pg_get_constraintdef(k.oid) LIKE '%file_name%255%') = 1
                    AND count(*) FILTER (WHERE pg_get_constraintdef(k.oid) LIKE '%storage_path%500%') = 1
                    AND count(*) FILTER (WHERE pg_get_constraintdef(k.oid) LIKE '%content_type%255%') = 1
         FROM pg_constraint k WHERE k.conrelid = to_regclass('public.inbound_email_attachments') AND k.contype = 'c'), false)
UNION ALL SELECT 'index idx_inbound_email_attachments_org_email on (organization_id, inbound_email_id)',
       coalesce((SELECT count(*) = 1 FROM pg_indexes i WHERE i.schemaname = 'public' AND i.tablename = 'inbound_email_attachments' AND i.indexname = 'idx_inbound_email_attachments_org_email'
         AND i.indexdef LIKE '%(organization_id, inbound_email_id)'), false)
UNION ALL SELECT 'trigger zz_same_org_inbound_email_id: enabled, row level, BEFORE INSERT OR UPDATE only, runs enforce_same_org_parent(''inbound_emails'', ''inbound_email_id'')',
       coalesce((SELECT count(*) = 1 FROM pg_trigger t WHERE t.tgrelid = to_regclass('public.inbound_email_attachments') AND NOT t.tgisinternal AND t.tgname = 'zz_same_org_inbound_email_id'
         AND t.tgenabled = 'O' AND (t.tgtype & 1) = 1 AND (t.tgtype & 2) = 2 AND (t.tgtype & 4) = 4 AND (t.tgtype & 16) = 16 AND (t.tgtype & (8 | 32 | 64)) = 0
         AND t.tgfoid = to_regprocedure('public.enforce_same_org_parent()')
         AND pg_get_triggerdef(t.oid) LIKE '%enforce_same_org_parent(''inbound_emails'', ''inbound_email_id'')'
         AND pg_get_triggerdef(t.oid) LIKE '%UPDATE OF %inbound_email_id%' AND pg_get_triggerdef(t.oid) LIKE '%UPDATE OF %organization_id%'), false)
UNION ALL SELECT 'browser roles can read but not insert, update, delete, truncate, reference or trigger (authenticated: SELECT only)',
       coalesce(has_table_privilege('authenticated', to_regclass('public.inbound_email_attachments'), 'SELECT')
         AND NOT (has_table_privilege('authenticated', to_regclass('public.inbound_email_attachments'), 'INSERT') OR has_table_privilege('authenticated', to_regclass('public.inbound_email_attachments'), 'UPDATE')
               OR has_table_privilege('authenticated', to_regclass('public.inbound_email_attachments'), 'DELETE') OR has_table_privilege('authenticated', to_regclass('public.inbound_email_attachments'), 'TRUNCATE')
               OR has_table_privilege('authenticated', to_regclass('public.inbound_email_attachments'), 'REFERENCES') OR has_table_privilege('authenticated', to_regclass('public.inbound_email_attachments'), 'TRIGGER')), false)
UNION ALL SELECT 'anon and PUBLIC have no right at all on the table',
       coalesce(NOT (has_table_privilege('anon', to_regclass('public.inbound_email_attachments'), 'SELECT') OR has_table_privilege('anon', to_regclass('public.inbound_email_attachments'), 'INSERT') OR has_table_privilege('anon', to_regclass('public.inbound_email_attachments'), 'UPDATE')
                  OR has_table_privilege('anon', to_regclass('public.inbound_email_attachments'), 'DELETE') OR has_table_privilege('anon', to_regclass('public.inbound_email_attachments'), 'TRUNCATE') OR has_table_privilege('anon', to_regclass('public.inbound_email_attachments'), 'REFERENCES')
                  OR has_table_privilege('anon', to_regclass('public.inbound_email_attachments'), 'TRIGGER')
                  OR has_table_privilege('public', to_regclass('public.inbound_email_attachments'), 'SELECT') OR has_table_privilege('public', to_regclass('public.inbound_email_attachments'), 'INSERT') OR has_table_privilege('public', to_regclass('public.inbound_email_attachments'), 'UPDATE')
                  OR has_table_privilege('public', to_regclass('public.inbound_email_attachments'), 'DELETE') OR has_table_privilege('public', to_regclass('public.inbound_email_attachments'), 'TRUNCATE') OR has_table_privilege('public', to_regclass('public.inbound_email_attachments'), 'REFERENCES')
                  OR has_table_privilege('public', to_regclass('public.inbound_email_attachments'), 'TRIGGER')), false)
UNION ALL SELECT 'service_role has ALL on the table',
       coalesce(has_table_privilege('service_role', to_regclass('public.inbound_email_attachments'), 'SELECT') AND has_table_privilege('service_role', to_regclass('public.inbound_email_attachments'), 'INSERT')
         AND has_table_privilege('service_role', to_regclass('public.inbound_email_attachments'), 'UPDATE') AND has_table_privilege('service_role', to_regclass('public.inbound_email_attachments'), 'DELETE')
         AND has_table_privilege('service_role', to_regclass('public.inbound_email_attachments'), 'TRUNCATE') AND has_table_privilege('service_role', to_regclass('public.inbound_email_attachments'), 'REFERENCES')
         AND has_table_privilege('service_role', to_regclass('public.inbound_email_attachments'), 'TRIGGER'), false)
UNION ALL SELECT 'the table has exactly one policy: "inbound email attachments read", permissive SELECT for authenticated only',
       coalesce((SELECT count(*) = 1 AND count(*) FILTER (WHERE p.policyname = 'inbound email attachments read' AND p.cmd = 'SELECT' AND p.permissive = 'PERMISSIVE' AND p.roles = '{authenticated}'::name[]) = 1
         FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = 'inbound_email_attachments'), false)
UNION ALL SELECT 'the read policy tests own company, admin or office role, and the support session',
       coalesce((SELECT p.qual LIKE '%organization_id%current_user_organization_id%' AND p.qual LIKE '%has_org_role%' AND p.qual LIKE '%admin%' AND p.qual LIKE '%office%' AND p.qual LIKE '%my_session%' AND p.qual LIKE '%support%' AND p.with_check IS NULL
         FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = 'inbound_email_attachments' AND p.policyname = 'inbound email attachments read'), false)
UNION ALL SELECT 'table comment starts p187:',
       coalesce(obj_description(to_regclass('public.inbound_email_attachments'), 'pg_class') LIKE 'p187:%', false)
UNION ALL SELECT 'bucket inbound-email-attachments exists: id = name, private, 31457280 byte limit, any mime type (NULL)',
       EXISTS (SELECT 1 FROM storage.buckets b WHERE b.id = 'inbound-email-attachments' AND b.name = 'inbound-email-attachments' AND b.public = false AND b.file_size_limit = 31457280 AND b.allowed_mime_types IS NULL)
UNION ALL SELECT 'storage.objects has exactly four rules named "inbound email attachments: ..." and the four expected names',
       coalesce((SELECT count(*) = 4 AND count(DISTINCT p.policyname) FILTER (WHERE p.policyname IN ('inbound email attachments: own company folder read', 'inbound email attachments: not uploaded from the browser',
                 'inbound email attachments: not changed from the browser', 'inbound email attachments: not deleted from the browser')) = 4
         FROM pg_policies p WHERE p.schemaname = 'storage' AND p.tablename = 'objects' AND p.policyname LIKE 'inbound email attachments:%'), false)
UNION ALL SELECT 'bucket read rule: PERMISSIVE SELECT for authenticated, on this bucket, own company folder, admin or office, not a support session',
       coalesce((SELECT count(*) = 1 FROM pg_policies p WHERE p.schemaname = 'storage' AND p.tablename = 'objects' AND p.policyname = 'inbound email attachments: own company folder read'
         AND p.cmd = 'SELECT' AND p.permissive = 'PERMISSIVE' AND p.roles = '{authenticated}'::name[]
         AND p.qual LIKE '%inbound-email-attachments%' AND p.qual LIKE '%foldername%' AND p.qual LIKE '%current_user_organization_id%' AND p.qual LIKE '%has_org_role%' AND p.qual LIKE '%admin%' AND p.qual LIKE '%office%' AND p.qual LIKE '%support%'), false)
UNION ALL SELECT 'bucket write rules: RESTRICTIVE INSERT, UPDATE and DELETE for authenticated, each naming this bucket (UPDATE has USING and WITH CHECK)',
       coalesce((SELECT count(*) FILTER (WHERE p.policyname = 'inbound email attachments: not uploaded from the browser' AND p.cmd = 'INSERT' AND p.qual IS NULL AND p.with_check LIKE '%inbound-email-attachments%') = 1
                    AND count(*) FILTER (WHERE p.policyname = 'inbound email attachments: not changed from the browser' AND p.cmd = 'UPDATE' AND p.qual LIKE '%inbound-email-attachments%' AND p.with_check LIKE '%inbound-email-attachments%') = 1
                    AND count(*) FILTER (WHERE p.policyname = 'inbound email attachments: not deleted from the browser' AND p.cmd = 'DELETE' AND p.qual LIKE '%inbound-email-attachments%' AND p.with_check IS NULL) = 1
                    AND count(*) FILTER (WHERE p.permissive = 'RESTRICTIVE' AND p.roles = '{authenticated}'::name[]) = 3
         FROM pg_policies p WHERE p.schemaname = 'storage' AND p.tablename = 'objects' AND p.policyname LIKE 'inbound email attachments: not %'), false)
UNION ALL SELECT 'p187 on its own opened nothing to the public: bucket is private, and none of its four storage rules is for anon or PUBLIC',
       coalesce((SELECT NOT b.public FROM storage.buckets b WHERE b.id = 'inbound-email-attachments'), false)
       AND NOT EXISTS (SELECT 1 FROM pg_policies p WHERE p.schemaname = 'storage' AND p.tablename = 'objects' AND p.policyname LIKE 'inbound email attachments:%' AND p.roles <> '{authenticated}'::name[])
UNION ALL SELECT 'the functions p187 relies on exist: enforce_same_org_parent(), current_user_organization_id(), has_org_role(text[]), my_session(); and inbound_emails, organizations',
       to_regprocedure('public.enforce_same_org_parent()') IS NOT NULL AND to_regprocedure('public.current_user_organization_id()') IS NOT NULL AND to_regprocedure('public.has_org_role(text[])') IS NOT NULL
       AND to_regprocedure('public.my_session()') IS NOT NULL AND to_regclass('public.inbound_emails') IS NOT NULL AND to_regclass('public.organizations') IS NOT NULL;
