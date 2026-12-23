-- p199 (proposed release 199): every outgoing company e-mail records WHICH provider sent it and FROM WHICH address (Microsoft 365 workstream;
-- Rhys, 8 Dec 2026: "every outgoing e-mail record should accurately identify the actual sending provider, sender mailbox and submission status").
-- Owner: Rhys Hume. PROPOSAL ONLY. Not applied to production or anywhere hosted. Rollback: p199_email_send_provenance.rollback.sql.
-- Needs 106 (reserve_company_email, _company_email_caller) and email_history; refuses, changing nothing, otherwise. Independent of p184.
-- WHY: email_history stored no provider and no sender, so after the fact nobody could prove whether a quote went through Microsoft, Resend or
--   was only drafted. Submission status already exists (drafted / sending / sent_via_system / failed / unknown, and p184's delivery_status).
-- WHAT IT CHANGES: email_history gains sent_via (microsoft, resend, mock, none) and sent_from (the sender address, at most 320 characters,
--   no control characters), both NULL for every e-mail sent before this. New function record_company_email_provenance(p_org, p_user,
--   p_history, p_via, p_from): written ONCE per row (a second call changes nothing), same caller checks as complete_company_email.
-- NOT CHANGED: reserve_company_email, complete_company_email, the ledger, any existing row, policy or grant on email_history.
-- Idempotent, one transaction, self-checked at the end. The app works without it (it logs and sends as before).
BEGIN;

DO $needs$
BEGIN
  IF to_regclass('public.email_history') IS NULL OR to_regprocedure('public._company_email_caller(uuid,uuid)') IS NULL
     OR to_regprocedure('public.reserve_company_email(uuid,uuid,text,text,text,text,text,text,text)') IS NULL THEN
    RAISE EXCEPTION 'p199 needs 106 applied first; nothing was changed';
  END IF;
END
$needs$;

ALTER TABLE public.email_history ADD COLUMN IF NOT EXISTS sent_via TEXT;
ALTER TABLE public.email_history ADD COLUMN IF NOT EXISTS sent_from TEXT;
ALTER TABLE public.email_history DROP CONSTRAINT IF EXISTS email_history_sent_via_check;
ALTER TABLE public.email_history ADD CONSTRAINT email_history_sent_via_check CHECK (sent_via IS NULL OR sent_via IN ('microsoft', 'resend', 'mock', 'none'));
ALTER TABLE public.email_history DROP CONSTRAINT IF EXISTS email_history_sent_from_check;
ALTER TABLE public.email_history ADD CONSTRAINT email_history_sent_from_check CHECK (sent_from IS NULL OR (char_length(sent_from) BETWEEN 1 AND 320 AND sent_from !~ '[[:cntrl:]]'));

CREATE OR REPLACE FUNCTION public.record_company_email_provenance(p_org UUID, p_user UUID, p_history UUID, p_via TEXT, p_from TEXT)
RETURNS VOID
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  PERFORM public._company_email_caller(p_org, p_user);
  IF p_via IS NULL OR p_via NOT IN ('microsoft', 'resend', 'mock', 'none') THEN
    RAISE EXCEPTION 'Unknown provider' USING ERRCODE = '22023';
  END IF;
  UPDATE public.email_history
     SET sent_via = p_via, sent_from = nullif(left(btrim(coalesce(p_from, '')), 320), '')
   WHERE id = p_history AND organization_id = p_org AND sent_via IS NULL;
END
$$;
REVOKE ALL ON FUNCTION public.record_company_email_provenance(UUID, UUID, UUID, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_company_email_provenance(UUID, UUID, UUID, TEXT, TEXT) TO authenticated, service_role;

DO $check$
BEGIN
  IF (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'email_history' AND column_name IN ('sent_via', 'sent_from')) <> 2
     OR to_regprocedure('public.record_company_email_provenance(uuid,uuid,uuid,text,text)') IS NULL
     OR has_function_privilege('anon', 'public.record_company_email_provenance(uuid,uuid,uuid,text,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'p199 self-check failed; rolled back';
  END IF;
END
$check$;
COMMIT;
