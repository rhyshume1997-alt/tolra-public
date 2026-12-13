# p183 rehearsal record

Status: in-memory rehearsal DONE (7 Dec 2026, PGlite on a developer machine, no hosted database touched). **Not** rehearsed on a Supabase scratch project yet. Not applied anywhere hosted. Nothing switched on.

## What p183 does
Replaces two of release 167's functions (`CREATE OR REPLACE`, same signatures, SECURITY DEFINER, search_path and grants):

- `platform_rollout_apply`: still accepts 167's six markers with the same effect, and now also the switch key `'ui-v2:all'` ("New design (all screens)"), which stands for the 25 `ui-<screen>-v2:on` markers of `UI_V2_SKIN_ROUTES` (`components/ui/ui-v2-skin.tsx`). ON appends the ones a company lacks; OFF removes all 25. One log row per call. A single `ui-<screen>-v2:on` marker is not a switch on its own.
- `platform_rollout_overview`: a company's `on` list also shows which of the 25 it has, so the screen can say On, Partly on or Off. A new top-level key `switches` lists the switch keys the database accepts (the six and `ui-v2:all`). The screen offers "New design" only when `switches` names it, so before p183 (167 sends no `switches`) it is not offered and no authenticator code is asked for a switch the database would refuse.

It never turns `reports:on` on: the Reports screen's new design shows only where Reports is also on.

## In-memory rehearsal
Database: PGlite (Postgres 17 in WebAssembly). Stubs stood in for Supabase: roles `anon`, `authenticated`, `service_role`; `auth.uid()` read from a session setting; `security_audit.platform_admins`; `is_platform_admin()`, `assert_platform_aal()` (no-op), `session_read_only()` (false); minimal `organizations` and `organization_settings` (`hidden_nav TEXT[] NOT NULL DEFAULT '{}'`). The committed p167 proposal text was applied, then p183, then the rollback, all as committed.

Synthetic data: Alpha (active, settings `['reports:on','quotes']`), Bravo (active, no settings row), Charlie (suspended), one platform owner.

Result: **32 checks, 32 pass** (re-run 7 Dec after the review fixes: `switches` key, named companies in the rollback NOTICE, 167's verify and preflight accepting p183).

| Case | Result |
|---|---|
| p183 with no 167 | refused, nothing changed |
| 167 apply with `ui-v2:all` (before p183) | refused `22023 / unknown_switch` |
| p183 applied, then again | bodies fingerprint `6da2d1bb...` both times |
| signed-in session calls apply | refused `42501 / service_only` |
| `ui-v2:all` ON for Alpha and Bravo | changed 2; Alpha keeps `reports:on`, `quotes` and gets the 25 appended in order; Bravo gets exactly the 25 |
| same again | changed 0 |
| Alpha missing one marker, ON again | changed 1; only the missing marker appended |
| `reports:on` ON / ON again / OFF | changed 1 / 0 / 1, one marker each time (167 behaviour) |
| ON for suspended Charlie | refused `22023 / company_not_active` |
| `ui-jobs-v2:on` alone, `sales-orders:on` | refused `unknown_switch` |
| unknown company | refused `P0002 / company_not_found` |
| overview `switches` | the six and `ui-v2:all`, in catalogue order |
| 167's verify file (`roadmap_rollouts_167.sql`) after p183, and after the rollback | 10 of 10 rows true both times |
| release_preflight.sql's "post-144 marker 167 roadmap_rollouts" expression | false before 167; applied after 167, after p183 and after the rollback |
| overview as the owner | Alpha's list: `reports:on` plus the 25, not `quotes` |
| `ui-v2:all` OFF for all three | changed 2; Alpha back to `['reports:on','quotes']` |
| log | one row per accepted call (7), the four new-design rows named `ui-v2:all`; refused calls write none |
| rollback NOTICE | names each company still on, as `name (id)` |
| rollback | bodies back to 167's `ec318b0a...`; company markers left as they were; runs twice; `ui-v2:all` refused again |
| p183 after rollback | applies again |
| one rollout function changed by hand | p183 and its rollback both refuse |

**Not covered here, check on a Supabase scratch project before production:** the real `organization_settings_guard_nav` trigger and policies (167's apply already relies on them accepting service-role writes; p183 writes the same way), real `has_function_privilege` results under Supabase's role setup, and the self-check fingerprint of every other function.

## Verify after apply (read only; every row true)
```sql
SELECT 'rollout functions are 167''s five and p183''s two' AS check_name,
       (SELECT md5(string_agg(md5(regexp_replace(p.prosrc, '\s', '', 'g')), '' ORDER BY p.proname)) FROM pg_catalog.pg_proc p
         WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('platform_rollout_log_guard','_platform_owner_check','platform_roadmap_list','platform_roadmap_save','platform_roadmap_move','platform_rollout_overview','platform_rollout_apply')) = '6da2d1bb8cd228ed9c43a3985e8a5ac2' AS ok
UNION ALL SELECT 'apply is service role only',
       has_function_privilege('service_role', 'public.platform_rollout_apply(uuid,text,text,uuid[],boolean,text)', 'EXECUTE')
       AND NOT has_function_privilege('authenticated', 'public.platform_rollout_apply(uuid,text,text,uuid[],boolean,text)', 'EXECUTE')
       AND NOT has_function_privilege('anon', 'public.platform_rollout_apply(uuid,text,text,uuid[],boolean,text)', 'EXECUTE')
UNION ALL SELECT 'overview is signed-in only',
       has_function_privilege('authenticated', 'public.platform_rollout_overview()', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.platform_rollout_overview()', 'EXECUTE')
UNION ALL SELECT 'nothing switched on by the release itself (no company has a new-design marker unless a rollout set it)',
       NOT EXISTS (SELECT 1 FROM public.organization_settings s WHERE EXISTS (SELECT 1 FROM unnest(s.hidden_nav) m WHERE m LIKE 'ui-%-v2:on'))
       OR EXISTS (SELECT 1 FROM public.platform_rollout_log l WHERE l.switch_marker = 'ui-v2:all');
```
167's own verify row "function bodies are 167's" and release_preflight.sql's 167 marker accept either 167's fingerprint or p183's (as 121 did for 119), so 167 still reads applied after p183. The rows above check p183 itself.

## Step before applying: Supabase scratch rehearsal (OUTSTANDING)
Before p183 goes near production, run p183, the verify block above, the rollback and p183 again on a Supabase scratch project that has release 167 (never production). Prove there: the real `organization_settings_guard_nav` trigger and policies accept the service-role apply for both the bundle and a single switch, the real grants (self-check passes), and the preflight's 167 marker still reads applied. Record the result here.

## Clearing the new-design markers by hand (only after the rollback, if the screen can no longer do it)
The rollback's NOTICE names every company still on. To clear the 25 markers for one of them (a company-settings change: Rhys's yes first, service role, in a transaction):
```sql
UPDATE public.organization_settings SET hidden_nav = ARRAY(SELECT m FROM unnest(hidden_nav) WITH ORDINALITY u(m, i) WHERE m IS NULL OR m NOT LIKE 'ui-%-v2:on' ORDER BY i) WHERE organization_id = '<company id from the NOTICE>';
```
