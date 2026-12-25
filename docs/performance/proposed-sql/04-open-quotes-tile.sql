-- PROPOSAL, NOT APPLIED. Nothing here has been run on the hosted database. It needs the owner's yes, then a numbered release of its own.
--
-- What: the Open quotes tile's function adds quotes up by status first, then applies the spelling rules to those few groups. Same answer, same rights,
--       same signature, still limited to the signed-in person's own company by row level security.
-- Why:  it works out the status rules once for every quote the company ever made, on every opening of the dashboard.
-- Measured on the made-up local database, milliseconds: 100,000 quotes 460 to 53; 1,600 quotes 6.9 to 2.2 (7.6 to 3.3 on a small made-up database).
-- Checked: the same answer for all 23 companies on two dates, including up to 175 quotes changed on purpose to hold no status, capitals, spaces round the
--       status, an unknown status, no value or no valid-until date.
-- When applied, tests/db/catalogue.snapshot.json changes with it (it lists the database's objects).
-- Writes: none. Disk: none.

CREATE OR REPLACE FUNCTION public.dashboard_open_quotes(p_today date)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  -- One group per stored status and "past its date", so the spelling rules run on a handful of groups, not on every quote.
  WITH g AS (
    SELECT x.status, x.valid_until < p_today AS past, count(*) AS n, sum(round(coalesce(x.total_value, 0) * 100)::BIGINT) AS pence
    FROM public.quotes x
    GROUP BY 1, 2
  ),
  s AS (
    SELECT CASE WHEN lower(coalesce(g.status, 'draft')) IN ('draft', 'sent', 'accepted', 'rejected', 'expired', 'superseded')
                THEN lower(coalesce(g.status, 'draft')) ELSE 'draft' END AS stored, g.past, g.n, g.pence
    FROM g
  ),
  q AS (SELECT CASE WHEN s.stored IN ('sent', 'draft') AND s.past THEN 'expired' ELSE s.stored END AS status, s.n, s.pence FROM s)
  SELECT jsonb_build_object(
    'open_count', coalesce(sum(q.n) FILTER (WHERE q.status = 'sent'), 0),
    'open_pence', coalesce(sum(q.pence) FILTER (WHERE q.status = 'sent'), 0),
    'accepted_count', coalesce(sum(q.n) FILTER (WHERE q.status = 'accepted'), 0))
  FROM q
$function$;

-- ROLLBACK: the function as it is now.
-- CREATE OR REPLACE FUNCTION public.dashboard_open_quotes(p_today date)
--  RETURNS jsonb
--  LANGUAGE sql
--  STABLE
--  SET search_path TO 'pg_catalog', 'public'
-- AS $function$
--   WITH s AS (
--     SELECT CASE WHEN lower(coalesce(x.status, 'draft')) IN ('draft', 'sent', 'accepted', 'rejected', 'expired', 'superseded')
--                 THEN lower(coalesce(x.status, 'draft')) ELSE 'draft' END AS stored,
--            x.valid_until, round(coalesce(x.total_value, 0) * 100)::BIGINT AS pence
--     FROM public.quotes x
--   ),
--   q AS (SELECT CASE WHEN s.stored IN ('sent', 'draft') AND s.valid_until < p_today THEN 'expired' ELSE s.stored END AS status, s.pence FROM s)
--   SELECT jsonb_build_object(
--     'open_count', count(*) FILTER (WHERE q.status = 'sent'),
--     'open_pence', coalesce(sum(q.pence) FILTER (WHERE q.status = 'sent'), 0),
--     'accepted_count', count(*) FILTER (WHERE q.status = 'accepted'))
--   FROM q
-- $function$;
