-- Rollback of p197 (supabase/proposals/p197_quote_line_costing_hours.sql): puts replace_draft_quote and revise_quote back to their text before p197,
-- then removes quote_line_items.setup_hours / cycle_hours. DROPPING THE COLUMNS DELETES the costing hours saved on quote lines since p197 (prices, totals
-- and everything else are untouched; the Book job box simply stops offering hours from a costing and asks for them, as before).
-- Guard: refuses, changing nothing, if a function holds p197's text but one of its anchors is not found exactly once. Safe to run twice
-- (a function without setup_hours is left alone; the columns are dropped IF EXISTS). Production only with a separate yes.
BEGIN;
-- Wait at most 5 seconds for the table lock (then fail with nothing changed) rather than queueing every quote read and write behind it.
SET LOCAL lock_timeout = '5s';
LOCK TABLE public.quote_line_items IN ACCESS EXCLUSIVE MODE;

DO $p197_rollback$
DECLARE
  v_def TEXT;
  v_new TEXT;
  v_a1  TEXT;
  v_a2  TEXT;
  v_b1  TEXT;
  v_b2  TEXT;
  v_a3  TEXT;
  v_b3  TEXT;
  v_n   INTEGER;
  v_fn  TEXT;
  -- The same three pieces of text p197 put into replace_draft_quote (see the proposal).
  v_snapshot CONSTANT TEXT := $q$PERFORM set_config('p197.kept', coalesce((SELECT jsonb_object_agg(position::text, jsonb_build_object('d', btrim(description), 's', setup_hours, 'c', cycle_hours)) FROM public.quote_line_items WHERE quote_id = p_quote), '{}'::jsonb)::text, true);
  DELETE FROM public.quote_line_items WHERE quote_id = p_quote;$q$;
  v_setup CONSTANT TEXT := $q$CASE WHEN v_line ? 'setup_hours' THEN nullif(v_line ->> 'setup_hours', '')::NUMERIC WHEN (nullif(current_setting('p197.kept', true), '')::jsonb -> v_idx::text ->> 'd') IS NOT DISTINCT FROM btrim(v_line ->> 'description') THEN (nullif(current_setting('p197.kept', true), '')::jsonb -> v_idx::text ->> 's')::NUMERIC END$q$;
  v_cycle CONSTANT TEXT := $q$CASE WHEN v_line ? 'cycle_hours' THEN nullif(v_line ->> 'cycle_hours', '')::NUMERIC WHEN (nullif(current_setting('p197.kept', true), '')::jsonb -> v_idx::text ->> 'd') IS NOT DISTINCT FROM btrim(v_line ->> 'description') THEN (nullif(current_setting('p197.kept', true), '')::jsonb -> v_idx::text ->> 'c')::NUMERIC END$q$;
BEGIN
  FOREACH v_fn IN ARRAY ARRAY['public.replace_draft_quote(uuid,timestamptz,jsonb,jsonb)', 'public.revise_quote(uuid)'] LOOP
    IF to_regprocedure(v_fn) IS NULL THEN
      RAISE NOTICE 'p197 rollback: % does not exist; nothing to do for it', v_fn;
      CONTINUE;
    END IF;
    v_def := pg_get_functiondef(v_fn::REGPROCEDURE);
    IF position('setup_hours' IN v_def) = 0 THEN
      RAISE NOTICE 'p197 rollback: % has no costing hours; left alone', v_fn;
      CONTINUE;
    END IF;
    v_a1 := 'INSERT INTO public.quote_line_items (setup_hours, cycle_hours, organization_id, quote_id, position,';
    v_b1 := 'INSERT INTO public.quote_line_items (organization_id, quote_id, position,';
    IF v_fn LIKE '%replace_draft_quote%' THEN
      v_a2 := 'VALUES (' || v_setup || ', ' || v_cycle || ', v_org, p_quote, v_idx,';
      v_b2 := 'VALUES (v_org, p_quote, v_idx,';
      v_a3 := v_snapshot;
      v_b3 := 'DELETE FROM public.quote_line_items WHERE quote_id = p_quote;';
    ELSE
      v_a2 := 'SELECT l.setup_hours, l.cycle_hours, v_org, v_new, l.position,';
      v_b2 := 'SELECT v_org, v_new, l.position,';
    END IF;
    v_n := (length(v_def) - length(replace(v_def, v_a1, ''))) / length(v_a1);
    IF v_n <> 1 THEN RAISE EXCEPTION 'p197 rollback: expected p197''s INSERT of % exactly once, found %; nothing was changed', v_fn, v_n; END IF;
    v_n := (length(v_def) - length(replace(v_def, v_a2, ''))) / length(v_a2);
    IF v_n <> 1 THEN RAISE EXCEPTION 'p197 rollback: expected p197''s second anchor of % exactly once, found %; nothing was changed', v_fn, v_n; END IF;
    v_new := replace(replace(v_def, v_a1, v_b1), v_a2, v_b2);
    IF v_fn LIKE '%replace_draft_quote%' THEN
      v_n := (length(v_def) - length(replace(v_def, v_a3, ''))) / length(v_a3);
      IF v_n <> 1 THEN RAISE EXCEPTION 'p197 rollback: expected p197''s hours snapshot of % exactly once, found %; nothing was changed', v_fn, v_n; END IF;
      v_new := replace(v_new, v_a3, v_b3);
    END IF;
    IF position('setup_hours' IN v_new) > 0 THEN
      RAISE EXCEPTION 'p197 rollback: % still mentions setup_hours after the change; nothing was changed', v_fn;
    END IF;
    EXECUTE v_new;
  END LOOP;
END
$p197_rollback$;

ALTER TABLE public.quote_line_items DROP CONSTRAINT IF EXISTS quote_line_items_costing_hours_check;
ALTER TABLE public.quote_line_items DROP COLUMN IF EXISTS setup_hours;
ALTER TABLE public.quote_line_items DROP COLUMN IF EXISTS cycle_hours;
COMMIT;
