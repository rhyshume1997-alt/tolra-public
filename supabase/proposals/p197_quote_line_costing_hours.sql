-- p197 (proposed): keep the costing times on a quote line, so booking a job can start from them.
-- PROPOSAL ONLY. Not applied anywhere, not rehearsed yet: supabase/proposals/p197_quote_line_costing_hours.rehearsal.md says exactly what has and has not been run.
-- Rollback: supabase/proposals/p197_quote_line_costing_hours.rollback.sql.
--
-- WHY: "Price this part" works out a price from a setup time (per batch) and a cycle time (per part), but only the price is copied onto the quote
-- line, so the hours are lost and the Machine Schedule's Book job box can't start from them (INBOX_TO_INVOICE plan item 13, "Book from the quote's costing").
-- INPUTS: the database. OUTPUTS:
--   1. quote_line_items.setup_hours and cycle_hours: NUMERIC(10,4), both nullable (null = the line wasn't costed), each 0 to 10000.
--   2. replace_draft_quote and revise_quote keep the two values (their INSERTs list columns by name, so without this a draft correction or a
--      new version would silently drop them). create_with_lines already writes any column of the line, so a new quote needs no change.
--      replace_draft_quote also KEEPS the stored hours of a line whose JSON has no setup_hours / cycle_hours key (matched by position and the same
--      description), so a re-save from an older open tab, which doesn't know the keys, can't wipe them to NULL. A key that is present, even null, wins.
--      Hours only: no price, total or VAT is read or changed by this.
-- HOW the two functions are changed: NOT by copying their bodies. The installed definition is read (pg_get_functiondef), the one-line anchors
--   (two for revise_quote, three for replace_draft_quote) are each checked to occur EXACTLY ONCE, and the definition is re-created with the new columns. If any anchor is missing or
--   repeated, or the function is not the one expected, it REFUSES and changes nothing. Grants, owner, SECURITY mode and search_path are kept
--   (CREATE OR REPLACE keeps grants; the definition text carries SECURITY and SET lines).
-- GUARD: refuses, changing nothing, unless 068 and 123 are applied (public.quote_line_items, public.quotes.customer_po,
--   replace_draft_quote(uuid, timestamptz, jsonb, jsonb), and 123's revise_quote(uuid) carrying customer_po) AND each unpatched function
--   contains its exact anchor lines once. Safe to run twice: a function already carrying setup_hours and an existing check constraint are left alone.
-- MUST NOT CHANGE: any price, total, VAT, status or number; any existing column, grant, policy or trigger; accept_quote; sales_order_lines.
--   The hours never feed a price (prices come only from costing).
-- LOCKS: two steps, so the table is never locked for a scan. Step 1 (one transaction) adds two nullable columns with no default and the CHECK as
--   NOT VALID: catalogue changes only, no table scan, and it waits at most 5 seconds for its lock (lock_timeout) then fails with nothing changed
--   rather than queueing every quote read and write behind it. Step 2 (after COMMIT, its own statement) is VALIDATE CONSTRAINT: it scans the table
--   under SHARE UPDATE EXCLUSIVE, which lets quotes be read and written meanwhile. New rows are checked from step 1 on. RUN THE FILE AS WRITTEN:
--   a runner that wraps it all in one transaction would put the VALIDATE back under step 1's lock; use psql or the SQL editor, not a wrapped migration.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $p197_guard$
DECLARE
  v_def TEXT;
  v_fn  TEXT;
  v_a1  TEXT;
  v_a2  TEXT;
  v_a3  TEXT;
  v_n   INTEGER;
BEGIN
  IF to_regclass('public.quote_line_items') IS NULL THEN
    RAISE EXCEPTION 'p197: public.quote_line_items not found; nothing was changed';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'quotes' AND column_name = 'customer_po') THEN
    RAISE EXCEPTION 'p197 needs 123 (public.quotes.customer_po) applied first; nothing was changed';
  END IF;
  IF to_regprocedure('public.replace_draft_quote(uuid,timestamptz,jsonb,jsonb)') IS NULL THEN
    RAISE EXCEPTION 'p197: public.replace_draft_quote(uuid, timestamptz, jsonb, jsonb) not found; nothing was changed';
  END IF;
  IF to_regprocedure('public.revise_quote(uuid)') IS NULL THEN
    RAISE EXCEPTION 'p197: public.revise_quote(uuid) not found; nothing was changed';
  END IF;
  v_def := pg_get_functiondef('public.revise_quote(uuid)'::REGPROCEDURE);
  IF position('customer_po' IN v_def) = 0 THEN
    RAISE EXCEPTION 'p197 needs 123''s revise_quote(uuid) (with customer_po) applied first; nothing was changed';
  END IF;
  FOREACH v_fn IN ARRAY ARRAY['public.replace_draft_quote(uuid,timestamptz,jsonb,jsonb)', 'public.revise_quote(uuid)'] LOOP
    v_def := pg_get_functiondef(v_fn::REGPROCEDURE);
    IF position('setup_hours' IN v_def) > 0 OR position('cycle_hours' IN v_def) > 0 THEN
      -- Already mentioning the hours: it must carry this proposal's patch (the new column list, and the snapshot or the copy), not a stray mention.
      IF position('INSERT INTO public.quote_line_items (setup_hours, cycle_hours, organization_id, quote_id, position,' IN v_def) = 0
         OR position(CASE WHEN v_fn LIKE '%replace_draft_quote%' THEN 'p197.kept' ELSE 'SELECT l.setup_hours, l.cycle_hours, v_org, v_new, l.position,' END IN v_def) = 0 THEN
        RAISE EXCEPTION 'p197: incomplete or unexpected costing-hours patch in %; nothing was changed', v_fn;
      END IF;
      CONTINUE;
    END IF;
    v_a1 := 'INSERT INTO public.quote_line_items (organization_id, quote_id, position,';
    v_a2 := CASE WHEN v_fn LIKE '%replace_draft_quote%' THEN 'VALUES (v_org, p_quote, v_idx,' ELSE 'SELECT v_org, v_new, l.position,' END;
    v_a3 := 'DELETE FROM public.quote_line_items WHERE quote_id = p_quote;';
    v_n := (length(v_def) - length(replace(v_def, v_a1, ''))) / length(v_a1);
    IF v_n <> 1 THEN
      RAISE EXCEPTION 'p197: expected the line INSERT of % exactly once, found %; nothing was changed', v_fn, v_n;
    END IF;
    v_n := (length(v_def) - length(replace(v_def, v_a2, ''))) / length(v_a2);
    IF v_n <> 1 THEN
      RAISE EXCEPTION 'p197: expected "%" in % exactly once, found %; nothing was changed', v_a2, v_fn, v_n;
    END IF;
    IF v_fn LIKE '%replace_draft_quote%' THEN
      v_n := (length(v_def) - length(replace(v_def, v_a3, ''))) / length(v_a3);
      IF v_n <> 1 THEN
        RAISE EXCEPTION 'p197: expected the delete of the old lines in % exactly once, found %; nothing was changed', v_fn, v_n;
      END IF;
    END IF;
  END LOOP;
END
$p197_guard$;

ALTER TABLE public.quote_line_items ADD COLUMN IF NOT EXISTS setup_hours NUMERIC(10,4);
ALTER TABLE public.quote_line_items ADD COLUMN IF NOT EXISTS cycle_hours NUMERIC(10,4);
DO $p197_check$
BEGIN
  -- ADD COLUMN IF NOT EXISTS does not check the type: both columns must be plain nullable NUMERIC(10,4) with no default.
  IF (SELECT count(*) FROM pg_attribute WHERE attrelid = 'public.quote_line_items'::regclass AND attname IN ('setup_hours', 'cycle_hours')
        AND attnum > 0 AND NOT attisdropped AND format_type(atttypid, atttypmod) = 'numeric(10,4)'
        AND NOT attnotnull AND NOT atthasdef AND attidentity = '' AND attgenerated = '') <> 2 THEN
    RAISE EXCEPTION 'p197: setup_hours and cycle_hours are not the expected nullable NUMERIC(10,4) columns';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.quote_line_items'::regclass AND conname = 'quote_line_items_costing_hours_check') THEN
    ALTER TABLE public.quote_line_items ADD CONSTRAINT quote_line_items_costing_hours_check
      CHECK ((setup_hours IS NULL OR (setup_hours >= 0 AND setup_hours <= 10000)) AND (cycle_hours IS NULL OR (cycle_hours >= 0 AND cycle_hours <= 10000))) NOT VALID;
  END IF;
  -- A constraint of that name must be this check, compared as the parsed expression (PostgreSQL deparses a reference copy on an empty temp table).
  CREATE TEMP TABLE p197_expected_costing_hours (
    setup_hours NUMERIC(10,4), cycle_hours NUMERIC(10,4),
    CONSTRAINT p197_expected_check CHECK ((setup_hours IS NULL OR (setup_hours >= 0 AND setup_hours <= 10000)) AND (cycle_hours IS NULL OR (cycle_hours >= 0 AND cycle_hours <= 10000)))
  ) ON COMMIT DROP;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint c CROSS JOIN pg_constraint e
    WHERE c.conrelid = 'public.quote_line_items'::regclass AND c.conname = 'quote_line_items_costing_hours_check' AND c.contype = 'c'
      AND e.conrelid = 'pg_temp.p197_expected_costing_hours'::regclass AND e.conname = 'p197_expected_check'
      AND pg_get_expr(c.conbin, c.conrelid) = pg_get_expr(e.conbin, e.conrelid)) THEN
    DROP TABLE pg_temp.p197_expected_costing_hours;
    RAISE EXCEPTION 'p197: quote_line_items_costing_hours_check has an unexpected definition';
  END IF;
  DROP TABLE pg_temp.p197_expected_costing_hours;
END
$p197_check$;
COMMENT ON COLUMN public.quote_line_items.setup_hours IS 'p197: setup time per batch (hours) the line''s price was costed from; null = not costed. Never feeds a price.';
COMMENT ON COLUMN public.quote_line_items.cycle_hours IS 'p197: cycle time per part (hours) the line''s price was costed from; null = not costed. Never feeds a price.';

DO $p197_patch$
DECLARE
  v_def TEXT;
  v_new TEXT;
  v_a1  TEXT;
  v_a2  TEXT;
  v_a3  TEXT;
  v_n   INTEGER;
  v_fn  TEXT;
  v_oid REGPROCEDURE;
  -- replace_draft_quote only: before the old lines are deleted, remember each one's description and hours by position (a transaction-local setting),
  -- and give a new line whose JSON has no hours key the remembered hours of the same position and description.
  v_snapshot CONSTANT TEXT := $q$PERFORM set_config('p197.kept', coalesce((SELECT jsonb_object_agg(position::text, jsonb_build_object('d', btrim(description), 's', setup_hours, 'c', cycle_hours)) FROM public.quote_line_items WHERE quote_id = p_quote), '{}'::jsonb)::text, true);
  DELETE FROM public.quote_line_items WHERE quote_id = p_quote;$q$;
  v_setup CONSTANT TEXT := $q$CASE WHEN v_line ? 'setup_hours' THEN nullif(v_line ->> 'setup_hours', '')::NUMERIC WHEN (nullif(current_setting('p197.kept', true), '')::jsonb -> v_idx::text ->> 'd') IS NOT DISTINCT FROM btrim(v_line ->> 'description') THEN (nullif(current_setting('p197.kept', true), '')::jsonb -> v_idx::text ->> 's')::NUMERIC END$q$;
  v_cycle CONSTANT TEXT := $q$CASE WHEN v_line ? 'cycle_hours' THEN nullif(v_line ->> 'cycle_hours', '')::NUMERIC WHEN (nullif(current_setting('p197.kept', true), '')::jsonb -> v_idx::text ->> 'd') IS NOT DISTINCT FROM btrim(v_line ->> 'description') THEN (nullif(current_setting('p197.kept', true), '')::jsonb -> v_idx::text ->> 'c')::NUMERIC END$q$;
BEGIN
  FOREACH v_fn IN ARRAY ARRAY['public.replace_draft_quote(uuid,timestamptz,jsonb,jsonb)', 'public.revise_quote(uuid)'] LOOP
    v_oid := v_fn::REGPROCEDURE;
    v_def := pg_get_functiondef(v_oid);
    IF position('setup_hours' IN v_def) > 0 THEN
      RAISE NOTICE 'p197: % already keeps the costing hours; left alone', v_fn;
      CONTINUE;
    END IF;
    -- Anchor 1 (both functions): the start of the line INSERT's column list.
    v_a1 := 'INSERT INTO public.quote_line_items (organization_id, quote_id, position,';
    -- Anchor 2: the first values of that INSERT (replace_draft_quote) or the first items of its SELECT (revise_quote).
    v_a2 := CASE WHEN v_fn LIKE '%replace_draft_quote%' THEN 'VALUES (v_org, p_quote, v_idx,' ELSE 'SELECT v_org, v_new, l.position,' END;
    -- Anchor 3 (replace_draft_quote only): the delete of the old lines.
    v_a3 := 'DELETE FROM public.quote_line_items WHERE quote_id = p_quote;';
    v_n := (length(v_def) - length(replace(v_def, v_a1, ''))) / length(v_a1);
    IF v_n <> 1 THEN
      RAISE EXCEPTION 'p197: expected the line INSERT of % exactly once, found %; nothing was changed', v_fn, v_n;
    END IF;
    v_n := (length(v_def) - length(replace(v_def, v_a2, ''))) / length(v_a2);
    IF v_n <> 1 THEN
      RAISE EXCEPTION 'p197: expected "%" in % exactly once, found %; nothing was changed', v_a2, v_fn, v_n;
    END IF;
    v_new := replace(v_def, v_a1, 'INSERT INTO public.quote_line_items (setup_hours, cycle_hours, organization_id, quote_id, position,');
    IF v_fn LIKE '%replace_draft_quote%' THEN
      v_n := (length(v_def) - length(replace(v_def, v_a3, ''))) / length(v_a3);
      IF v_n <> 1 THEN
        RAISE EXCEPTION 'p197: expected the delete of the old lines in % exactly once, found %; nothing was changed', v_fn, v_n;
      END IF;
      v_new := replace(v_new, v_a2, 'VALUES (' || v_setup || ', ' || v_cycle || ', v_org, p_quote, v_idx,');
      v_new := replace(v_new, v_a3, v_snapshot);
    ELSE
      v_new := replace(v_new, v_a2, 'SELECT l.setup_hours, l.cycle_hours, v_org, v_new, l.position,');
    END IF;
    EXECUTE v_new;
  END LOOP;
END
$p197_patch$;

COMMIT;

-- Step 2: check the rows that already exist (all of them are NULL in these two new columns, so this cannot fail on existing data). Its own statement.
SET lock_timeout = '5s';
ALTER TABLE public.quote_line_items VALIDATE CONSTRAINT quote_line_items_costing_hours_check;
RESET lock_timeout;
