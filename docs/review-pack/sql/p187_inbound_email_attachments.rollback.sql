-- p187 rollback: removes what p187 added (supabase/proposals/p187_inbound_email_attachments.sql). Safe to run twice. Never forward input.
-- The kept copies' rows go with the table. The bucket itself is LEFT in place (private, with no browser rule left on it): the Storage
-- service keeps files outside SQL, so empty it through the Storage API or dashboard first, then delete the bucket there. With no rule the
-- browser roles can't read, list or write it. After rollback the app reads every attachment live from Microsoft again, as before p187.
-- Nothing else changes: inbound_emails, the other buckets and their rules are untouched.
BEGIN;

DO $rules$
BEGIN
  IF to_regclass('storage.objects') IS NOT NULL THEN
    DROP POLICY IF EXISTS "inbound email attachments: own company folder read" ON storage.objects;
    DROP POLICY IF EXISTS "inbound email attachments: not uploaded from the browser" ON storage.objects;
    DROP POLICY IF EXISTS "inbound email attachments: not changed from the browser" ON storage.objects;
    DROP POLICY IF EXISTS "inbound email attachments: not deleted from the browser" ON storage.objects;
  END IF;
END
$rules$;

DROP TABLE IF EXISTS public.inbound_email_attachments;

DO $check$
BEGIN
  IF to_regclass('public.inbound_email_attachments') IS NOT NULL THEN
    RAISE EXCEPTION 'p187 rollback: the table is still there';
  END IF;
  IF to_regclass('storage.objects') IS NOT NULL
     AND EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname LIKE 'inbound email attachments:%') THEN
    RAISE EXCEPTION 'p187 rollback: a bucket rule is still there';
  END IF;
END
$check$;

COMMIT;
