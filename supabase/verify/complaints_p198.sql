-- NEW, UNREVIEWED verify queries, written 15 Dec 2026, UNTESTED on any database. To be proven by the scratch rehearsal (supabase/proposals/p198_complaints.rehearsal.md).
-- Post-apply check for p198 (supabase/proposals/p198_complaints.sql; rollback p198_complaints.rollback.sql). p198 does not need p196.
-- Read only: every row should be TRUE (30). A missing object gives FALSE, never NULL.
-- Inputs: none. Outputs: one row per check (check_name, ok). Must not change anything: this file only reads the catalogues, calls none of the new
-- functions and writes nothing. It does not compare function bodies by fingerprint. Grants of service_role are not asserted: p198 does not state them.
-- The row "p198 turned nothing on" checks only what p198 itself writes (no function of it writes organization_settings); it does NOT say no company has
-- the marker complaints:on (a scratch company may already have it). The check constraints on complaints are unnamed in p198, so they are matched by
-- their column names and limits, not by name. The storage policy row is TRUE when there is no storage.objects table, because p198 then skips them.
SELECT 'complaints exists as an ordinary table with row security on' AS check_name,
       coalesce((SELECT count(*) = 1 FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relname = 'complaints' AND c.relkind = 'r' AND c.relrowsecurity), FALSE) AS ok
UNION ALL SELECT 'complaints has its 23 columns with the right types and not-null flags',
       coalesce((SELECT count(*) = 23 FROM (VALUES
         ('id', 'uuid', TRUE), ('organization_id', 'uuid', TRUE), ('kind', 'text', TRUE), ('status', 'text', TRUE), ('description', 'text', TRUE),
         ('customer_email', 'text', FALSE), ('customer_id', 'uuid', FALSE), ('job_id', 'uuid', FALSE), ('invoice_id', 'uuid', FALSE), ('delivery_note_id', 'uuid', FALSE),
         ('qty_affected', 'numeric(14,3)', FALSE), ('return_wanted', 'boolean', TRUE), ('ncr_problem_id', 'uuid', FALSE), ('ncr_raised_by', 'uuid', FALSE),
         ('ncr_raised_at', 'timestamp with time zone', FALSE), ('inbound_email_id', 'uuid', FALSE), ('request_id', 'uuid', TRUE), ('created_by', 'uuid', FALSE),
         ('created_at', 'timestamp with time zone', TRUE), ('updated_at', 'timestamp with time zone', TRUE), ('closed_at', 'timestamp with time zone', FALSE),
         ('closed_by', 'uuid', FALSE), ('close_note', 'text', FALSE)) v(col, typ, nn)
         JOIN pg_attribute a ON a.attrelid = to_regclass('public.complaints') AND a.attname = v.col AND a.attnum > 0 AND NOT a.attisdropped
              AND format_type(a.atttypid, a.atttypmod) = v.typ AND a.attnotnull = v.nn), FALSE)
UNION ALL SELECT 'the column defaults are as written (kind complaint, status open, return_wanted false, ids and dates)',
       coalesce((SELECT count(*) = 6 FROM (VALUES
         ('kind', '''complaint''::text'), ('status', '''open''::text'), ('return_wanted', 'false'), ('id', 'gen_random_uuid()'), ('created_at', 'now()'), ('updated_at', 'now()')) v(col, frag)
         JOIN pg_attribute a ON a.attrelid = to_regclass('public.complaints') AND a.attname = v.col AND NOT a.attisdropped
         JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum AND pg_get_expr(d.adbin, d.adrelid) = v.frag), FALSE)
UNION ALL SELECT 'complaints has a primary key on id',
       coalesce((SELECT count(*) = 1 FROM pg_constraint c WHERE c.conrelid = to_regclass('public.complaints') AND c.contype = 'p' AND pg_get_constraintdef(c.oid) = 'PRIMARY KEY (id)'), FALSE)
UNION ALL SELECT 'the three named constraints exist and are validated (one per company and request id; closed fits; ncr fits)',
       coalesce((SELECT count(*) = 3 FROM (VALUES
         ('complaints_request_unique', 'u', 'UNIQUE (organization_id, request_id)'), ('complaints_closed_fits', 'c', 'CHECK'), ('complaints_ncr_fits', 'c', 'CHECK')) v(n, t, frag)
         JOIN pg_constraint c ON c.conrelid = to_regclass('public.complaints') AND c.conname = v.n AND c.contype::TEXT = v.t AND c.convalidated
              AND position(v.frag IN pg_get_constraintdef(c.oid)) > 0), FALSE)
UNION ALL SELECT 'the six unnamed column checks exist (kind, status, description 4000, customer_email 254, qty_affected 1000000, close_note 1000)',
       coalesce((SELECT count(*) = 6 FROM (VALUES
         ('%kind%''complaint''%''return''%'), ('%status%''open''%''investigating''%''resolved''%''closed''%'), ('%description%4000%'),
         ('%customer_email%254%'), ('%qty_affected%1000000%'), ('%close_note%1000%')) v(pat)
         WHERE EXISTS (SELECT 1 FROM pg_constraint c WHERE c.conrelid = to_regclass('public.complaints') AND c.contype = 'c' AND c.convalidated
                       AND c.conname NOT IN ('complaints_closed_fits', 'complaints_ncr_fits') AND pg_get_constraintdef(c.oid) LIKE v.pat)), FALSE)
UNION ALL SELECT 'the 10 foreign keys point where p198 says (ON DELETE SET NULL on every link, NO ACTION on the company)',
       coalesce((SELECT count(*) = 10 FROM (VALUES
         ('organization_id', 'public.organizations', 'a'), ('customer_id', 'public.customers', 'n'), ('job_id', 'public.jobs', 'n'), ('invoice_id', 'public.invoices', 'n'),
         ('delivery_note_id', 'public.delivery_notes', 'n'), ('ncr_problem_id', 'public.job_problems', 'n'), ('ncr_raised_by', 'auth.users', 'n'),
         ('inbound_email_id', 'public.inbound_emails', 'n'), ('created_by', 'auth.users', 'n'), ('closed_by', 'auth.users', 'n')) v(col, ref, del)
         JOIN pg_attribute a ON a.attrelid = to_regclass('public.complaints') AND a.attname = v.col AND NOT a.attisdropped
         JOIN pg_constraint c ON c.conrelid = a.attrelid AND c.contype = 'f' AND c.conkey = ARRAY[a.attnum] AND c.confrelid = to_regclass(v.ref) AND c.confdeltype::TEXT = v.del), FALSE)
UNION ALL SELECT 'the six indexes exist (five ordinary and the unique one-complaint-per-inbox-email index), the partial ones with their WHERE',
       coalesce((SELECT count(*) = 7 FROM (VALUES
         ('idx_complaints_org_created', '(organization_id, created_at DESC)'), ('idx_complaints_org_status', '(organization_id, status)'),
         ('idx_complaints_customer', 'WHERE (customer_id IS NOT NULL)'), ('idx_complaints_job', 'WHERE (job_id IS NOT NULL)'),
         ('idx_complaints_delivery_note', 'WHERE (delivery_note_id IS NOT NULL)'),
         ('uq_complaints_inbound_email', 'CREATE UNIQUE INDEX uq_complaints_inbound_email ON public.complaints'),
         ('uq_complaints_inbound_email', 'WHERE (inbound_email_id IS NOT NULL)')) v(n, frag)
         JOIN pg_indexes i ON i.schemaname = 'public' AND i.tablename = 'complaints' AND i.indexname = v.n AND position(v.frag IN i.indexdef) > 0), FALSE)
UNION ALL SELECT 'complaints has exactly one policy: a permissive select for authenticated that checks company and admin or office role',
       (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'complaints') = 1
       AND coalesce((SELECT count(*) = 1 FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = 'complaints' AND p.policyname = 'complaints rbac select' AND p.cmd = 'SELECT'
                     AND p.permissive = 'PERMISSIVE' AND p.roles = ARRAY['authenticated']::NAME[] AND p.qual LIKE '%current_user_organization_id%' AND p.qual LIKE '%has_org_role%'), FALSE)
UNION ALL SELECT 'authenticated can read complaints and has no other table privilege on it',
       coalesce(has_table_privilege('authenticated', to_regclass('public.complaints')::OID, 'SELECT')
                AND NOT has_table_privilege('authenticated', to_regclass('public.complaints')::OID, 'INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER'), FALSE)
UNION ALL SELECT 'anon and PUBLIC have no privilege at all on complaints',
       coalesce(NOT (has_table_privilege('anon', to_regclass('public.complaints')::OID, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
                     OR has_table_privilege('public', to_regclass('public.complaints')::OID, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')), FALSE)
UNION ALL SELECT 'the 10 triggers on complaints exist, enabled, with the right function and timing (row guard 23, same-org 23, audit 29, statement guards 30)',
       coalesce((SELECT count(*) = 10 FROM (VALUES
         ('complaints_guard', 'public.complaints_guard()', 23), ('zz_same_org_customer_id', 'public.enforce_same_org_parent()', 23), ('zz_same_org_job_id', 'public.enforce_same_org_parent()', 23),
         ('zz_same_org_invoice_id', 'public.enforce_same_org_parent()', 23), ('zz_same_org_delivery_note_id', 'public.enforce_same_org_parent()', 23),
         ('zz_same_org_ncr_problem_id', 'public.enforce_same_org_parent()', 23), ('zz_same_org_inbound_email_id', 'public.enforce_same_org_parent()', 23),
         ('audit_complaints_changes', 'security_audit.log_row_change()', 29), ('support_read_only', 'public.support_readonly_guard()', 30),
         ('admin_mfa', 'public.require_admin_mfa_guard()', 30)) v(trg, fn, ty)
         JOIN pg_trigger t ON t.tgrelid = to_regclass('public.complaints') AND t.tgname = v.trg AND NOT t.tgisinternal AND t.tgenabled = 'O' AND t.tgtype::INT = v.ty
              AND t.tgfoid = to_regprocedure(v.fn)::OID), FALSE)
UNION ALL SELECT 'no other trigger sits on complaints, and each same-company trigger is given the right parent table and column',
       (SELECT count(*) FROM pg_trigger t WHERE t.tgrelid = to_regclass('public.complaints') AND NOT t.tgisinternal) = 10
       AND coalesce((SELECT count(*) = 6 FROM (VALUES
         ('zz_same_org_customer_id', 'customers', 'customer_id'), ('zz_same_org_job_id', 'jobs', 'job_id'), ('zz_same_org_invoice_id', 'invoices', 'invoice_id'),
         ('zz_same_org_delivery_note_id', 'delivery_notes', 'delivery_note_id'), ('zz_same_org_ncr_problem_id', 'job_problems', 'ncr_problem_id'),
         ('zz_same_org_inbound_email_id', 'inbound_emails', 'inbound_email_id')) v(trg, parent, col)
         JOIN pg_trigger t ON t.tgrelid = to_regclass('public.complaints') AND t.tgname = v.trg AND NOT t.tgisinternal
              AND position(('(''' || v.parent || ''', ''' || v.col || ''')') IN pg_get_triggerdef(t.oid)) > 0), FALSE)
UNION ALL SELECT 'the eleven functions exist, exactly one of each name',
       (SELECT count(*) = 11 AND count(DISTINCT p.proname) = 11 FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
         AND p.proname IN ('complaints_on', 'complaints_guard', 'complaints_caller', 'complaints_check_links', 'create_complaint', 'update_complaint', 'set_complaint_status',
                           'close_complaint', 'reopen_complaint', 'raise_complaint_ncr', 'complaint_files_kept_when_closed'))
UNION ALL SELECT 'each function has the signature, return type and language p198 gives it',
       coalesce((SELECT count(*) = 11 FROM (VALUES
         ('public.complaints_on()', 'boolean', 'sql'), ('public.complaints_guard()', 'trigger', 'plpgsql'), ('public.complaints_caller()', 'uuid', 'plpgsql'),
         ('public.complaints_check_links(uuid,uuid,uuid,uuid,uuid,numeric)', 'void', 'plpgsql'),
         ('public.create_complaint(text,text,text,uuid,uuid,uuid,uuid,numeric,boolean,uuid,uuid)', 'jsonb', 'plpgsql'),
         ('public.update_complaint(uuid,uuid,uuid,uuid,uuid,numeric,boolean)', 'void', 'plpgsql'), ('public.set_complaint_status(uuid,text)', 'void', 'plpgsql'),
         ('public.close_complaint(uuid,text)', 'jsonb', 'plpgsql'), ('public.reopen_complaint(uuid)', 'void', 'plpgsql'), ('public.raise_complaint_ncr(uuid,uuid)', 'uuid', 'plpgsql'),
         ('public.complaint_files_kept_when_closed()', 'trigger', 'plpgsql')) v(sig, ret, lang)
         JOIN pg_proc p ON p.oid = to_regprocedure(v.sig)::OID AND format_type(p.prorettype, NULL) = v.ret AND p.prolang = (SELECT l.oid FROM pg_language l WHERE l.lanname = v.lang)), FALSE)
UNION ALL SELECT 'ten functions are SECURITY DEFINER; the row guard complaints_guard is SECURITY INVOKER',
       coalesce((SELECT count(*) = 11 FROM (VALUES
         ('public.complaints_on()', TRUE), ('public.complaints_guard()', FALSE), ('public.complaints_caller()', TRUE), ('public.complaints_check_links(uuid,uuid,uuid,uuid,uuid,numeric)', TRUE),
         ('public.create_complaint(text,text,text,uuid,uuid,uuid,uuid,numeric,boolean,uuid,uuid)', TRUE), ('public.update_complaint(uuid,uuid,uuid,uuid,uuid,numeric,boolean)', TRUE),
         ('public.set_complaint_status(uuid,text)', TRUE), ('public.close_complaint(uuid,text)', TRUE), ('public.reopen_complaint(uuid)', TRUE),
         ('public.raise_complaint_ncr(uuid,uuid)', TRUE), ('public.complaint_files_kept_when_closed()', TRUE)) v(sig, secdef)
         JOIN pg_proc p ON p.oid = to_regprocedure(v.sig)::OID AND p.prosecdef = v.secdef), FALSE)
UNION ALL SELECT 'all eleven functions have search_path set to pg_catalog, public',
       coalesce((SELECT count(*) = 11 AND bool_and(p.proconfig = ARRAY['search_path=pg_catalog, public']) FROM pg_proc p WHERE p.oid IN (
         to_regprocedure('public.complaints_on()')::OID, to_regprocedure('public.complaints_guard()')::OID, to_regprocedure('public.complaints_caller()')::OID,
         to_regprocedure('public.complaints_check_links(uuid,uuid,uuid,uuid,uuid,numeric)')::OID,
         to_regprocedure('public.create_complaint(text,text,text,uuid,uuid,uuid,uuid,numeric,boolean,uuid,uuid)')::OID,
         to_regprocedure('public.update_complaint(uuid,uuid,uuid,uuid,uuid,numeric,boolean)')::OID, to_regprocedure('public.set_complaint_status(uuid,text)')::OID,
         to_regprocedure('public.close_complaint(uuid,text)')::OID, to_regprocedure('public.reopen_complaint(uuid)')::OID, to_regprocedure('public.raise_complaint_ncr(uuid,uuid)')::OID,
         to_regprocedure('public.complaint_files_kept_when_closed()')::OID)), FALSE)
UNION ALL SELECT 'volatility is as written: switch reader and links check STABLE, caller STABLE, the six writers VOLATILE',
       coalesce((SELECT count(*) = 9 FROM (VALUES
         ('public.complaints_on()', 's'), ('public.complaints_caller()', 's'), ('public.complaints_check_links(uuid,uuid,uuid,uuid,uuid,numeric)', 's'),
         ('public.create_complaint(text,text,text,uuid,uuid,uuid,uuid,numeric,boolean,uuid,uuid)', 'v'), ('public.update_complaint(uuid,uuid,uuid,uuid,uuid,numeric,boolean)', 'v'),
         ('public.set_complaint_status(uuid,text)', 'v'), ('public.close_complaint(uuid,text)', 'v'), ('public.reopen_complaint(uuid)', 'v'), ('public.raise_complaint_ncr(uuid,uuid)', 'v')) v(sig, vol)
         JOIN pg_proc p ON p.oid = to_regprocedure(v.sig)::OID AND p.provolatile::TEXT = v.vol), FALSE)
UNION ALL SELECT 'signed-in users can run complaints_on and the six browser functions',
       coalesce((SELECT count(*) = 7 AND bool_and(has_function_privilege('authenticated', f.o, 'EXECUTE')) FROM (SELECT to_regprocedure(s)::OID AS o FROM unnest(ARRAY[
         'public.complaints_on()', 'public.create_complaint(text,text,text,uuid,uuid,uuid,uuid,numeric,boolean,uuid,uuid)',
         'public.update_complaint(uuid,uuid,uuid,uuid,uuid,numeric,boolean)', 'public.set_complaint_status(uuid,text)', 'public.close_complaint(uuid,text)',
         'public.reopen_complaint(uuid)', 'public.raise_complaint_ncr(uuid,uuid)']) s) f WHERE f.o IS NOT NULL), FALSE)
UNION ALL SELECT 'anon and PUBLIC cannot run complaints_on or any of the six browser functions',
       coalesce((SELECT count(*) = 7 AND NOT bool_or(has_function_privilege('anon', f.o, 'EXECUTE') OR has_function_privilege('public', f.o, 'EXECUTE')) FROM (SELECT to_regprocedure(s)::OID AS o FROM unnest(ARRAY[
         'public.complaints_on()', 'public.create_complaint(text,text,text,uuid,uuid,uuid,uuid,numeric,boolean,uuid,uuid)',
         'public.update_complaint(uuid,uuid,uuid,uuid,uuid,numeric,boolean)', 'public.set_complaint_status(uuid,text)', 'public.close_complaint(uuid,text)',
         'public.reopen_complaint(uuid)', 'public.raise_complaint_ncr(uuid,uuid)']) s) f WHERE f.o IS NOT NULL), FALSE)
UNION ALL SELECT 'the four internal functions have no API caller (not authenticated, anon or PUBLIC)',
       coalesce((SELECT count(*) = 4 AND NOT bool_or(has_function_privilege('authenticated', f.o, 'EXECUTE') OR has_function_privilege('anon', f.o, 'EXECUTE') OR has_function_privilege('public', f.o, 'EXECUTE'))
                 FROM (SELECT to_regprocedure(s)::OID AS o FROM unnest(ARRAY['public.complaints_guard()', 'public.complaints_caller()',
                   'public.complaints_check_links(uuid,uuid,uuid,uuid,uuid,numeric)', 'public.complaint_files_kept_when_closed()']) s) f WHERE f.o IS NOT NULL), FALSE)
UNION ALL SELECT 'the caller guard refuses while the company switch complaints:on is off (its body reads that marker and raises switch_off)',
       coalesce((SELECT p.prosrc LIKE '%complaints:on%' AND p.prosrc LIKE '%switch_off%' FROM pg_proc p WHERE p.oid = to_regprocedure('public.complaints_caller()')::OID), FALSE)
UNION ALL SELECT 'p198 turned nothing on: none of its functions inserts into, updates or deletes from organization_settings, and none is a trigger on any table but complaints and document_attachments',
       coalesce((SELECT count(*) = 11 AND NOT bool_or(p.prosrc ~* '(insert\s+into|update|delete\s+from)\s+(public\.)?organization_settings') FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
         AND p.proname IN ('complaints_on', 'complaints_guard', 'complaints_caller', 'complaints_check_links', 'create_complaint', 'update_complaint', 'set_complaint_status',
                           'close_complaint', 'reopen_complaint', 'raise_complaint_ncr', 'complaint_files_kept_when_closed')), FALSE)
       AND (SELECT count(*) FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid WHERE NOT t.tgisinternal AND p.pronamespace = 'public'::regnamespace
              AND p.proname IN ('complaints_guard', 'complaint_files_kept_when_closed') AND t.tgrelid NOT IN (to_regclass('public.complaints'), to_regclass('public.document_attachments'))) = 0
UNION ALL SELECT 'document_attachments has complaint_id (uuid, nullable) pointing at complaints with ON DELETE CASCADE, and its partial index',
       coalesce((SELECT a.atttypid = 'uuid'::regtype AND NOT a.attnotnull FROM pg_attribute a WHERE a.attrelid = to_regclass('public.document_attachments') AND a.attname = 'complaint_id' AND NOT a.attisdropped), FALSE)
       AND coalesce((SELECT count(*) = 1 FROM pg_attribute a JOIN pg_constraint c ON c.conrelid = a.attrelid AND c.contype = 'f' AND c.conkey = ARRAY[a.attnum]
                     AND c.confrelid = to_regclass('public.complaints') AND c.confdeltype = 'c'
                     WHERE a.attrelid = to_regclass('public.document_attachments') AND a.attname = 'complaint_id'), FALSE)
       AND coalesce((SELECT count(*) = 1 FROM pg_indexes i WHERE i.schemaname = 'public' AND i.tablename = 'document_attachments' AND i.indexname = 'idx_document_attachments_complaint'
                     AND position('(complaint_id, created_at) WHERE (complaint_id IS NOT NULL)' IN i.indexdef) > 0), FALSE)
UNION ALL SELECT 'the two document_attachments checks are the new ones and validated (one parent among three; complaint files under the complaints folder)',
       coalesce((SELECT count(*) = 2 FROM (VALUES
         ('document_attachments_one_parent', 'complaint_id'), ('document_attachments_in_parent_folder', '/complaints/')) v(n, frag)
         JOIN pg_constraint c ON c.conrelid = to_regclass('public.document_attachments') AND c.conname = v.n AND c.contype = 'c' AND c.convalidated
              AND position(v.frag IN pg_get_constraintdef(c.oid)) > 0), FALSE)
UNION ALL SELECT 'the three complaint-file policies on document_attachments exist (select, insert, delete), permissive, for authenticated, and no other policy has that name prefix',
       (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'document_attachments' AND policyname LIKE 'document_attachments complaint %') = 3
       AND coalesce((SELECT count(*) = 3 FROM (VALUES
         ('document_attachments complaint select', 'SELECT', 'complaint_id IS NOT NULL'), ('document_attachments complaint insert', 'INSERT', 'complaints_on'),
         ('document_attachments complaint delete', 'DELETE', 'closed')) v(pol, cmd, frag)
         JOIN pg_policies p ON p.schemaname = 'public' AND p.tablename = 'document_attachments' AND p.policyname = v.pol AND p.cmd = v.cmd AND p.permissive = 'PERMISSIVE'
              AND p.roles = ARRAY['authenticated']::NAME[] AND position(v.frag IN coalesce(p.qual, p.with_check)) > 0), FALSE)
UNION ALL SELECT 'the same-company trigger for complaint_id and the closed-complaint file guard (before delete, only when complaint_id is set) are on document_attachments',
       coalesce((SELECT count(*) = 1 FROM pg_trigger t WHERE t.tgrelid = to_regclass('public.document_attachments') AND t.tgname = 'zz_same_org_complaint_id' AND NOT t.tgisinternal AND t.tgenabled = 'O'
                 AND t.tgtype::INT = 23 AND t.tgfoid = to_regprocedure('public.enforce_same_org_parent()')::OID AND position('(''complaints'', ''complaint_id'')' IN pg_get_triggerdef(t.oid)) > 0), FALSE)
       AND coalesce((SELECT count(*) = 1 FROM pg_trigger t WHERE t.tgrelid = to_regclass('public.document_attachments') AND t.tgname = 'zz_complaint_files_kept_when_closed' AND NOT t.tgisinternal AND t.tgenabled = 'O'
                     AND t.tgtype::INT = 11 AND t.tgqual IS NOT NULL AND position('complaint_id' IN pg_get_triggerdef(t.oid)) > 0
                     AND t.tgfoid = to_regprocedure('public.complaint_files_kept_when_closed()')::OID), FALSE)
UNION ALL SELECT 'the four storage policies for the complaints folder exist (select, insert, delete, and the restrictive no-support policy for all commands), or storage.objects is absent',
       to_regclass('storage.objects') IS NULL
       OR coalesce((SELECT count(*) = 4 FROM (VALUES
         ('document-attachments complaints select', 'SELECT', 'PERMISSIVE'), ('document-attachments complaints insert', 'INSERT', 'PERMISSIVE'),
         ('document-attachments complaints delete', 'DELETE', 'PERMISSIVE'), ('document-attachments complaints no support', 'ALL', 'RESTRICTIVE')) v(pol, cmd, perm)
         JOIN pg_policies p ON p.schemaname = 'storage' AND p.tablename = 'objects' AND p.policyname = v.pol AND p.cmd = v.cmd AND p.permissive = v.perm
              AND p.roles = ARRAY['authenticated']::NAME[] AND coalesce(p.qual, p.with_check) LIKE '%document-attachments%' AND coalesce(p.qual, p.with_check) LIKE '%complaints%'), FALSE)
UNION ALL SELECT 'the tables p198 needs exist (customers, jobs, invoices, delivery_notes, inbound_emails, job_problems, document_attachments, organization_settings, organizations, auth.users)',
       to_regclass('public.customers') IS NOT NULL AND to_regclass('public.jobs') IS NOT NULL AND to_regclass('public.invoices') IS NOT NULL
       AND to_regclass('public.delivery_notes') IS NOT NULL AND to_regclass('public.inbound_emails') IS NOT NULL AND to_regclass('public.job_problems') IS NOT NULL
       AND to_regclass('public.document_attachments') IS NOT NULL AND to_regclass('public.organization_settings') IS NOT NULL
       AND to_regclass('public.organizations') IS NOT NULL AND to_regclass('auth.users') IS NOT NULL
UNION ALL SELECT 'the helpers p198 calls exist (report_job_problem, the three trigger helpers, log_row_change, the aal, session and role helpers) and organization_settings.hidden_nav exists',
       to_regprocedure('public.report_job_problem(uuid,text,text,uuid)') IS NOT NULL AND to_regprocedure('public.enforce_same_org_parent()') IS NOT NULL
       AND to_regprocedure('public.support_readonly_guard()') IS NOT NULL AND to_regprocedure('public.require_admin_mfa_guard()') IS NOT NULL
       AND to_regprocedure('security_audit.log_row_change()') IS NOT NULL AND to_regprocedure('public.assert_privileged_aal()') IS NOT NULL
       AND to_regprocedure('public.session_read_only()') IS NOT NULL AND to_regprocedure('public.my_session()') IS NOT NULL
       AND to_regprocedure('public.current_user_organization_id()') IS NOT NULL AND to_regprocedure('public.has_org_role(text[])') IS NOT NULL
       AND coalesce((SELECT count(*) = 1 FROM pg_attribute a WHERE a.attrelid = to_regclass('public.organization_settings') AND a.attname = 'hidden_nav' AND a.attnum > 0 AND NOT a.attisdropped), FALSE);
