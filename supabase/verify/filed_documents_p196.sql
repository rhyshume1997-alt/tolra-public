-- NEW, UNREVIEWED verify queries written 15 Dec 2026. Untested on any database: to be proven by the scratch rehearsal of p196.
-- Release 196 post-apply check (supabase/proposals/p196_filed_documents.sql; rollback p196_filed_documents.rollback.sql; plan p196_filed_documents.rehearsal.md).
-- Read only: every row should be TRUE (18).
-- Inputs: none. Outputs: one row per check (check_name, ok). Must not change: this file only reads (catalogue queries only: no function is called, nothing is written).
-- Every check is taken from what the proposal itself writes; a missing object gives FALSE, never NULL. Function bodies, policy expressions and trigger arguments
-- are NOT compared (the behavioural proof is the scratch rehearsal). The storage rows need the Supabase storage schema (storage.buckets, storage.objects).
-- Grants to service_role are not asserted: the proposal does not set any (it revokes only from PUBLIC and anon, and from authenticated where stated).
SELECT 'filed_documents is a table with row security on' AS check_name,
       coalesce((SELECT c.relkind = 'r' AND c.relrowsecurity FROM pg_class c WHERE c.oid = to_regclass('public.filed_documents')), FALSE) AS ok
UNION ALL SELECT 'filed_documents has exactly the ten columns, with the types the proposal gives',
       (SELECT count(*) FROM pg_attribute a WHERE a.attrelid = to_regclass('public.filed_documents') AND a.attnum > 0 AND NOT a.attisdropped) = 10
       AND (SELECT count(*) FROM pg_attribute a WHERE a.attrelid = to_regclass('public.filed_documents') AND a.attnum > 0 AND NOT a.attisdropped
              AND (a.attname::text, format_type(a.atttypid, a.atttypmod)) IN (VALUES ('id', 'uuid'), ('organization_id', 'uuid'), ('kind', 'text'), ('file_name', 'text'),
                   ('storage_path', 'text'), ('mime_type', 'text'), ('size_bytes', 'bigint'), ('inbound_email_id', 'uuid'), ('uploaded_by', 'uuid'),
                   ('created_at', 'timestamp with time zone'))) = 10
UNION ALL SELECT 'the NOT NULL columns are exactly id, organization_id, kind, file_name, storage_path, uploaded_by, created_at',
       (SELECT count(*) FROM pg_attribute a WHERE a.attrelid = to_regclass('public.filed_documents') AND a.attnum > 0 AND NOT a.attisdropped AND a.attnotnull) = 7
       AND (SELECT count(*) FROM pg_attribute a WHERE a.attrelid = to_regclass('public.filed_documents') AND a.attnum > 0 AND NOT a.attisdropped AND a.attnotnull
              AND a.attname IN ('id', 'organization_id', 'kind', 'file_name', 'storage_path', 'uploaded_by', 'created_at')) = 7
UNION ALL SELECT 'column defaults: id gen_random_uuid(), uploaded_by auth.uid(), created_at now()',
       (SELECT count(*) FROM pg_attrdef d JOIN pg_attribute a ON a.attrelid = d.adrelid AND a.attnum = d.adnum
         WHERE d.adrelid = to_regclass('public.filed_documents')
           AND (a.attname::text, pg_get_expr(d.adbin, d.adrelid)) IN (VALUES ('id', 'gen_random_uuid()'), ('uploaded_by', 'auth.uid()'), ('created_at', 'now()'))) = 3
UNION ALL SELECT 'the six named CHECK constraints are there (kind, file_name, path_length, mime, size, in_kind_folder)',
       (SELECT count(*) FROM pg_constraint c WHERE c.conrelid = to_regclass('public.filed_documents') AND c.contype = 'c'
          AND c.conname IN ('filed_documents_kind', 'filed_documents_file_name', 'filed_documents_path_length', 'filed_documents_mime', 'filed_documents_size', 'filed_documents_in_kind_folder')) = 6
UNION ALL SELECT 'primary key on id, and storage_path is UNIQUE',
       (SELECT count(*) FROM pg_constraint c WHERE c.conrelid = to_regclass('public.filed_documents') AND c.contype = 'p'
          AND c.conkey = ARRAY[(SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = c.conrelid AND a.attname = 'id')]::int2[]) = 1
       AND (SELECT count(*) FROM pg_constraint c WHERE c.conrelid = to_regclass('public.filed_documents') AND c.contype = 'u'
          AND c.conkey = ARRAY[(SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = c.conrelid AND a.attname = 'storage_path')]::int2[]) = 1
UNION ALL SELECT 'foreign keys: organization_id to organizations; inbound_email_id to inbound_emails ON DELETE SET NULL',
       (SELECT count(*) FROM pg_constraint c WHERE c.conrelid = to_regclass('public.filed_documents') AND c.contype = 'f') = 2
       AND (SELECT count(*) FROM pg_constraint c WHERE c.conrelid = to_regclass('public.filed_documents') AND c.contype = 'f' AND c.confrelid = to_regclass('public.organizations')
              AND c.conkey = ARRAY[(SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = c.conrelid AND a.attname = 'organization_id')]::int2[]) = 1
       AND (SELECT count(*) FROM pg_constraint c WHERE c.conrelid = to_regclass('public.filed_documents') AND c.contype = 'f' AND c.confrelid = to_regclass('public.inbound_emails')
              AND c.confdeltype = 'n' AND c.conkey = ARRAY[(SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = c.conrelid AND a.attname = 'inbound_email_id')]::int2[]) = 1
UNION ALL SELECT 'index idx_filed_documents_org on (organization_id, kind, created_at)',
       coalesce((SELECT i.indexdef LIKE '% ON public.filed_documents USING btree (organization_id, kind, created_at)' AND NOT i.indexdef LIKE 'CREATE UNIQUE%'
                   FROM pg_indexes i WHERE i.schemaname = 'public' AND i.tablename = 'filed_documents' AND i.indexname = 'idx_filed_documents_org'), FALSE)
UNION ALL SELECT 'exactly two policies on filed_documents: rbac select (SELECT) and rbac insert (INSERT), permissive, for authenticated only',
       (SELECT count(*) FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = 'filed_documents') = 2
       AND (SELECT count(*) FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = 'filed_documents' AND p.permissive = 'PERMISSIVE' AND p.roles = ARRAY['authenticated']::name[]
              AND (p.policyname, p.cmd) IN (VALUES ('filed_documents rbac select', 'SELECT'), ('filed_documents rbac insert', 'INSERT'))) = 2
UNION ALL SELECT 'exactly three triggers on filed_documents, all enabled: zz_same_org_inbound_email_id (row, before insert/update), support_read_only and admin_mfa (statement, before insert/update/delete)',
       (SELECT count(*) FROM pg_trigger t WHERE t.tgrelid = to_regclass('public.filed_documents') AND NOT t.tgisinternal) = 3
       AND (SELECT count(*) FROM pg_trigger t JOIN pg_proc f ON f.oid = t.tgfoid
             WHERE t.tgrelid = to_regclass('public.filed_documents') AND NOT t.tgisinternal AND t.tgenabled = 'O'
               AND (t.tgname::text, t.tgtype::int, f.proname::text) IN (VALUES ('zz_same_org_inbound_email_id', 23, 'enforce_same_org_parent'),
                    ('support_read_only', 30, 'support_readonly_guard'), ('admin_mfa', 30, 'require_admin_mfa_guard'))) = 3
UNION ALL SELECT 'filed_documents grants: authenticated has SELECT and INSERT only; anon and PUBLIC have nothing',
       coalesce(has_table_privilege('authenticated', to_regclass('public.filed_documents'), 'SELECT') AND has_table_privilege('authenticated', to_regclass('public.filed_documents'), 'INSERT')
                AND NOT has_table_privilege('authenticated', to_regclass('public.filed_documents'), 'UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
                AND NOT has_table_privilege('anon', to_regclass('public.filed_documents'), 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
                AND NOT has_table_privilege('public', to_regclass('public.filed_documents'), 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER'), FALSE)
UNION ALL SELECT 'filed_documents_kind_allowed(text): one function of that name, boolean, SQL, STABLE, SECURITY DEFINER, search_path = pg_catalog, public',
       (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'filed_documents_kind_allowed') = 1
       AND coalesce((SELECT p.prorettype = 'boolean'::regtype AND p.prosecdef AND p.provolatile = 's' AND p.proconfig = ARRAY['search_path=pg_catalog, public']
                            AND p.prolang = (SELECT l.oid FROM pg_language l WHERE l.lanname = 'sql')
                       FROM pg_proc p WHERE p.oid = to_regprocedure('public.filed_documents_kind_allowed(text)')), FALSE)
UNION ALL SELECT 'filed_documents_kind_allowed(text): authenticated can run it; anon and PUBLIC cannot',
       coalesce(has_function_privilege('authenticated', to_regprocedure('public.filed_documents_kind_allowed(text)'), 'EXECUTE')
                AND NOT has_function_privilege('anon', to_regprocedure('public.filed_documents_kind_allowed(text)'), 'EXECUTE')
                AND NOT has_function_privilege('public', to_regprocedure('public.filed_documents_kind_allowed(text)'), 'EXECUTE'), FALSE)
UNION ALL SELECT 'bucket filed-documents exists, private, 20 MB limit, allowed types pdf/png/jpeg/webp',
       coalesce((SELECT NOT b.public AND b.file_size_limit = 20971520 AND b.name = 'filed-documents'
                        AND b.allowed_mime_types <@ ARRAY['application/pdf', 'image/png', 'image/jpeg', 'image/webp']::text[]
                        AND b.allowed_mime_types @> ARRAY['application/pdf', 'image/png', 'image/jpeg', 'image/webp']::text[]
                   FROM storage.buckets b WHERE b.id = 'filed-documents'), FALSE)
UNION ALL SELECT 'storage: three permissive policies for authenticated (org select SELECT, org insert INSERT, org delete unregistered DELETE)',
       (SELECT count(*) FROM pg_policies p WHERE p.schemaname = 'storage' AND p.tablename = 'objects' AND p.permissive = 'PERMISSIVE' AND p.roles = ARRAY['authenticated']::name[]
          AND (p.policyname, p.cmd) IN (VALUES ('filed-documents org select', 'SELECT'), ('filed-documents org insert', 'INSERT'), ('filed-documents org delete unregistered', 'DELETE'))) = 3
UNION ALL SELECT 'storage: three RESTRICTIVE policies for authenticated (not changed UPDATE, registered not deleted DELETE, no support ALL)',
       (SELECT count(*) FROM pg_policies p WHERE p.schemaname = 'storage' AND p.tablename = 'objects' AND p.permissive = 'RESTRICTIVE' AND p.roles = ARRAY['authenticated']::name[]
          AND (p.policyname, p.cmd) IN (VALUES ('filed-documents not changed from the browser', 'UPDATE'), ('filed-documents registered not deleted from the browser', 'DELETE'),
                                                ('filed-documents no support', 'ALL'))) = 3
UNION ALL SELECT 'storage: exactly six policies on storage.objects start with filed-documents (no extra rule for the bucket)',
       (SELECT count(*) FROM pg_policies p WHERE p.schemaname = 'storage' AND p.tablename = 'objects' AND p.policyname LIKE 'filed-documents%') = 6
UNION ALL SELECT 'the proposal alone turned nothing on: its only function is STABLE (read only; it reads hidden_nav, never writes it) and is not wired as a trigger anywhere',
       coalesce((SELECT p.provolatile = 's' FROM pg_proc p WHERE p.oid = to_regprocedure('public.filed_documents_kind_allowed(text)')), FALSE)
       AND (SELECT count(*) FROM pg_trigger t WHERE t.tgfoid = to_regprocedure('public.filed_documents_kind_allowed(text)')) = 0;
