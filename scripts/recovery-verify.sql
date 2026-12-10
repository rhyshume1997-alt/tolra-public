-- READ ONLY. Fingerprints of everything that is about who may do what, taken on the source and on the restored copy and
-- compared line by line (scripts/recovery-rehearsal.sh). One "name<TAB>md5<TAB>count" line per item. No values leave the database.
-- Function bodies are compared with CR removed (the stored bodies are CRLF; documented in the release evidence) and without lines that START
-- with "--": `supabase db dump` deletes those lines everywhere, also inside a function body (found by the rehearsal: a column-0 comment line
-- in reserve_job_photo). scripts/recovery-rehearsal.sh reports how many functions that touches. An empty ACL is the owner-only default.
SELECT 'table_acl_and_rls', md5(coalesce(string_agg(c.relname || '|' || c.relkind::text || '|' || coalesce(coalesce(c.relacl, acldefault((CASE c.relkind WHEN 'S' THEN 's' ELSE 'r' END)::"char", c.relowner))::text, '') || '|' || c.relrowsecurity || '|' || c.relforcerowsecurity, ',' ORDER BY c.relname), '')), count(*)
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'S');
SELECT 'column_acl', md5(coalesce(string_agg(c.relname || '.' || a.attname || '|' || a.attacl::text, ',' ORDER BY c.relname, a.attname), '')), count(*)
  FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = 'public' AND a.attacl IS NOT NULL AND NOT a.attisdropped;
SELECT 'public_policies', md5(coalesce(string_agg(tablename || '|' || policyname || '|' || cmd || '|' || permissive || '|' || roles::text || '|' || coalesce(qual, '') || '|' || coalesce(with_check, ''), ',' ORDER BY tablename, policyname), '')), count(*)
  FROM pg_policies WHERE schemaname = 'public';
SELECT 'public_triggers', md5(coalesce(string_agg(c.relname || '|' || t.tgname || '|' || t.tgenabled::text || '|' || replace(pg_get_triggerdef(t.oid), E'\r', ''), ',' ORDER BY c.relname, t.tgname), '')), count(*)
  FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND NOT t.tgisinternal;
SELECT 'public_functions', md5(coalesce(string_agg(p.oid::regprocedure::text || '|' || p.prosecdef || '|' || coalesce(coalesce(p.proacl, acldefault('f'::"char", p.proowner))::text, '') || '|' || coalesce(p.proconfig::text, '') || '|' || md5(coalesce((SELECT string_agg(l, E'\n' ORDER BY n) FROM unnest(string_to_array(replace(p.prosrc, E'\r', ''), E'\n')) WITH ORDINALITY t(l, n) WHERE l !~ '^--'), '')), ',' ORDER BY p.oid::regprocedure::text), '')), count(*)
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public';
SELECT 'schema_privileges', md5(coalesce(string_agg(nspname || '|' || coalesce(nspacl::text, ''), ',' ORDER BY nspname), '')), count(*)
  FROM pg_namespace WHERE nspname IN ('public', 'security_audit');
SELECT 'app_roles', md5(coalesce(string_agg(rolname || '|' || rolsuper || '|' || rolinherit || '|' || rolcreaterole || '|' || rolcreatedb || '|' || rolcanlogin || '|' || rolbypassrls, ',' ORDER BY rolname), '')), count(*)
  FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'authenticator', 'service_role');
SELECT 'role_settings', md5(coalesce(string_agg(r.rolname || '|' || coalesce(d.setconfig::text, ''), ',' ORDER BY r.rolname), '')), count(*)
  FROM pg_db_role_setting d JOIN pg_roles r ON r.oid = d.setrole WHERE r.rolname IN ('anon', 'authenticated', 'authenticator', 'service_role');
