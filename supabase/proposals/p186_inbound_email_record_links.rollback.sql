-- p186 rollback (inbound e-mail links to any record). ROLLBACK ONLY: never forward release input. Owner: Rhys Hume.
-- Drops exactly what p186 added: the link table (its rows, i.e. every e-mail-to-record link a person made or the server suggested, are
-- lost) and its six functions (with the same-company trigger's). Nothing of 031, 125 or p184 is touched: their link columns and functions stay. Safe to run twice.
-- ORDER: roll back p186 BEFORE p184. p186's functions call p184's inbox_flow_on; with p184 rolled back first they fail when called.
BEGIN;
SET LOCAL lock_timeout = '5s';

DROP FUNCTION IF EXISTS public.suggest_inbound_email_record(UUID, UUID, TEXT, UUID);
DROP FUNCTION IF EXISTS public.unlink_inbound_email_record(UUID);
DROP FUNCTION IF EXISTS public.link_inbound_email_record(UUID, TEXT, UUID);
DROP FUNCTION IF EXISTS public.inbound_email_record_exists(UUID, TEXT, UUID);
DROP FUNCTION IF EXISTS public.inbound_email_record_target(TEXT);
DROP TABLE IF EXISTS public.inbound_email_record_links;
DROP FUNCTION IF EXISTS public.inbound_email_record_same_org();

DO $check$
BEGIN
  IF to_regclass('public.inbound_email_record_links') IS NOT NULL OR to_regprocedure('public.link_inbound_email_record(uuid,text,uuid)') IS NOT NULL THEN
    RAISE EXCEPTION 'p186 rollback self-check: something was left behind';
  END IF;
END
$check$;

COMMIT;
