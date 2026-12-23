-- READ-ONLY. Our objects that live INSIDE Supabase-managed schemas (auth, storage), which `supabase db dump` leaves out
-- (CLI reference: "exclude Supabase managed schemas ... auth, storage"). Prints one SQL statement per line, in the order to replay
-- them AFTER schema.sql and data.sql on a restored project: row security flags, policies on storage.*, our triggers on auth.* / storage.*.
-- Run: psql "$DB_URL" -X -At -f scripts/backup-managed-schema-objects.sql > managed-schema-objects.sql   (never prints data rows or secrets)
-- Only objects whose function is in schema public (ours) are listed for triggers. Policies on auth.* / storage.* are all listed.
SELECT '-- 1 row security flags (listed as comments: Supabase already enables them and the postgres login does not own auth/storage tables, so ALTER TABLE would fail)';
SELECT format('-- RLS enabled on %I.%I', n.nspname, c.relname)
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname IN ('auth', 'storage') AND c.relkind = 'r' AND c.relrowsecurity ORDER BY 1;
SELECT '-- 2 policies';
SELECT format('CREATE POLICY %I ON %I.%I AS %s FOR %s TO %s%s%s;', policyname, schemaname, tablename, permissive, cmd,
              array_to_string(roles, ', '), CASE WHEN qual IS NOT NULL THEN ' USING (' || qual || ')' ELSE '' END,
              CASE WHEN with_check IS NOT NULL THEN ' WITH CHECK (' || with_check || ')' ELSE '' END)
FROM pg_policies WHERE schemaname IN ('auth', 'storage') ORDER BY schemaname, tablename, policyname;
SELECT '-- 3 our triggers (function in public)';
SELECT pg_get_triggerdef(t.oid) || ';'
FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
JOIN pg_proc p ON p.oid = t.tgfoid JOIN pg_namespace pn ON pn.oid = p.pronamespace
WHERE NOT t.tgisinternal AND n.nspname IN ('auth', 'storage') AND pn.nspname = 'public' ORDER BY n.nspname, c.relname, t.tgname;
SELECT '-- 4 bucket settings (names, limits; the bucket ROWS are also in data.sql)';
SELECT format('-- bucket %s public=%s limit=%s', id, public, coalesce(file_size_limit::text, 'none')) FROM storage.buckets ORDER BY id;
