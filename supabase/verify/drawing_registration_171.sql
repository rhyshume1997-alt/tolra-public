-- CR-002 verification. Input: the Storage policy catalogue. Output: installed policy check and UTC cutoff.
-- Read only. Confirms the installed policy matches release 171 and the verified quoteflow-prod cutoff 2026-10-14T11:19:53Z.
WITH installed AS (
  SELECT substring(qual FROM 'created_at < ''([^'']+)''::timestamp with time zone')::timestamptz AS cutoff,
         permissive = 'RESTRICTIVE' AND cmd = 'SELECT' AND roles = ARRAY['authenticated']::name[]
      AND with_check IS NULL
      AND md5(regexp_replace(replace(qual, 'public.', ''),
            'created_at < ''[^'']+''::timestamp with time zone', 'created_at < CUTOFF')) = '50ac03900843b8e1587f77400a84d478' AS matches
  FROM pg_policies
  WHERE schemaname = 'storage' AND tablename = 'objects'
      AND policyname = 'job drawings require registration'
)
SELECT '171 drawing read policy matches the release and verified cutoff 2026-10-14T11:19:53Z' AS check_name,
       coalesce((SELECT matches AND cutoff = '2026-10-14T11:19:53Z'::timestamptz AND cutoff < statement_timestamp() FROM installed), false) AS ok,
       (SELECT cutoff AT TIME ZONE 'UTC' FROM installed) AS legacy_before_utc;
