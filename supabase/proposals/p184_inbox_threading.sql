-- p184 (proposed release 184): inbox threading and triage (Integrations, module 6; plan "email to invoice, never leave the app", approved by
-- Rhys 7 Dec 2026). Owner: Rhys Hume. PROPOSAL ONLY. Not applied to production or anywhere hosted. Rehearsal record:
-- supabase/proposals/p184_inbox_threading.rehearsal.md. Rollback: supabase/proposals/p184_inbox_threading.rollback.sql.
-- Needs 031 (inbound_emails), 106 (email_history via reserve_company_email), 125 (inbound e-mail links) and 127 (mailbox_record_inbound,
-- mailbox_sync_due) already applied; refuses, changing nothing, if any is missing.
--
-- WHY: 127's mailbox_record_inbound turns EVERY stored inbox message into an RFQ: bounces ("Undeliverable: Invoice INV-0001"), out-of-office
--   replies, Microsoft system mail and a customer's reply to a quote all became new RFQs in the live test (7 Dec). And a sent document e-mail
--   keeps no message or thread id, so a reply, a PO or a bounce can't be tied back to the quote or invoice it answers.
-- WHAT IT ADDS (nothing existing is changed or removed; every existing row keeps its values; the new columns start empty):
--   a. public.inbound_emails gains: kind (what the app's triage decided; the fixed list in lib/integrations/microsoft/inbox-kinds.ts: rfq,
--      reply, customer_po, acceptance, chaser, complaint, drawing_revision, remittance, supplier_quote, supplier_invoice,
--      supplier_delivery_note, material_cert, supplier, bounce, auto_reply, system, unsure), sort_status (to_sort, sorted, ignored), conversation_id, in_reply_to, reference_ids (at most 50), has_attachments,
--      matched_customer_id (the one customer whose e-mail is the sender's), answers_history_id (the sent e-mail it answers) and linked_invoice_id
--      (beside 125's quote and order links; at most one of the three). Same-company triggers on the three new links (015's form).
--   b. public.email_history gains: internet_message_id, conversation_id, sent_message_id (the ids of a sent e-mail), delivery_status
--      (NULL or 'not_delivered'), delivery_reason (at most 200 characters) and bounce_email_id (the bounce that said so). The browser roles can
--      still update email_history as before (its RLS is unchanged), but a guard trigger refuses any change to these six columns by them:
--      only this file's server functions write them.
--   c. public.mailbox_record_inbound_v2(...): 127's mailbox_record_inbound with the triage fields. Same guard (the company's mailbox must be
--      readable: mailbox_sync_due), same idempotency (031's UNIQUE), service role only. It finds the sent e-mail the message belongs to, in
--      this order (review #772 M1 / N1):
--        1. In-Reply-To (the direct parent);  2. References, the newest first;  3. for a bounce, the original Message-ID or Tolra's own
--        X-Tolra-Ref read from the bounce report (a bounce tries these BEFORE its References, review #772 S2, and then only the LAST
--        References id, the failed e-mail's own: an earlier id is an earlier, delivered e-mail and is never used);  4. the conversation id, but
--        ONLY when the sender is an address the sent e-mail went to (Exchange can group same-subject mail from different customers; review
--        #772 S1);  5. the same subject sent in the last 60 days, but ONLY when the sent e-mail went to the address this came from (for a
--        bounce: the failed recipient). No address agreement = no conversation or subject match.
--      Else an earlier linked message of the same conversation, ONLY when the sender agrees (the same sender, the RFQ's own e-mail, or an
--      address the sent e-mail it answered went to). A conversation match whose address doesn't agree links nothing and makes no RFQ: the
--      message goes to sort for a person. Then:
--        rfq        and no known thread: an RFQ as 127 makes it (named after the matched customer when exactly one customer has the sender's
--                   e-mail), sorted (today's 127 behaviour, kept: decided 7 Dec 2026);
--        any other kind in a known thread: NO RFQ; linked to the thread's RFQ, quote, invoice or purchase order
--                   (link_status 'auto': a reply in Tolra's own thread; a person's link is never overwritten), sorted;
--        any other kind with no known thread (PO, acceptance, chaser, complaint, remittance, supplier mail, unsure ...): NO RFQ, to_sort
--                   (the "Inbox to sort" list, where a person confirms the suggested action);
--        bounce     the ONE automatic flag (decided 7 Dec 2026, review #772 M5): the sent e-mail is marked not_delivered only for a PERMANENT
--                   failure (a real 5.x.x DSN code, 5.0.x to 5.7.x, review #772 S3) matched by message id (steps 1 to 3: In-Reply-To, the last References id, original Message-ID) or by the
--                   X-Tolra-Ref header; sorted. Never by the conversation or the subject alone: then it goes to sort for a person. No thread:
--                   ignored. The mark is a warning only: it never sends, never changes money or a document's status, and a person clears
--                   it in one click (f. clear_not_delivered);
--        auto_reply/system: NO RFQ, ignored (kept, never shown as work).
--   d. public.record_sent_ids(p_org, p_history, ...): stores a sent e-mail's ids (service role; that company's row only; never overwrites;
--      nothing with the company's switch off).
--   e. public.sort_inbound_email(p_email, p_action): a person's Make RFQ / Ignore / Back to sort on one stored message (admin or office of the
--      company, second step first, support sessions refused, audited). Linking to a quote or order stays 125's link_inbound_email.
--   f. public.clear_not_delivered(p_history): a person's "Clear: it was delivered" on a sent e-mail marked not_delivered (admin or office of
--      the company, second step first, support sessions refused, audited). Works with the switch off too, so a mark can always be cleared.
--   g. A trigger so 125's link_inbound_email still works on an e-mail p184 linked to an invoice: a person's (or 125's) quote or order link
--      replaces the automatic invoice link instead of failing the one-link CHECK (review #772 M2).
-- NOT CHANGED: 127's mailbox_record_inbound (kept for a company whose switch is off and as the fallback), 031's record_inbound_email, 125's
--   link_inbound_email and constraints, any policy, grant or existing row. No e-mail is sent, nothing in a mailbox changes. The app decides the
--   kind (lib/integrations/microsoft/inbox-triage.ts) and calls v2 only when the company's switch 'inbox-flow:on' is on; v2 also checks it.
-- Post-COMMIT section: 9 VALIDATE CONSTRAINT and 6 indexes (idx_inbound_emails_conversation, idx_inbound_emails_to_sort,
--   idx_inbound_emails_linked_invoice, idx_inbound_emails_answers, idx_email_history_internet_id, idx_email_history_conversation).
--   Recovery: if any VALIDATE or CREATE INDEX fails after COMMIT, fix the cause and re-run the post-COMMIT section; the constraints stay
--   NOT VALID but still enforce new writes. Run it in a quiet window: the index builds hold a SHARE lock (writes wait) while they run.
-- Idempotent (apply twice = same result), one transaction, self-checked at the end. lock_timeout 5 s: a busy table fails the apply fast
-- instead of queueing the inbox behind it. INPUTS: the database. OUTPUTS: the columns, triggers and functions above.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- ---- 0. Needs 031, 106, 125 and 127, plus the 033/035/036 helpers and integration_connections (084/107) it checks (refuses, changing nothing, otherwise)
DO $needs$
BEGIN
  IF to_regclass('public.inbound_emails') IS NULL OR to_regclass('public.email_history') IS NULL OR to_regclass('public.rfqs') IS NULL
     OR to_regclass('public.organization_settings') IS NULL OR to_regclass('public.invoices') IS NULL OR to_regclass('public.customers') IS NULL
     OR to_regclass('public.integration_connections') IS NULL
     OR to_regprocedure('public.mailbox_record_inbound(uuid,text,text,text,text,text,timestamp with time zone,text,text)') IS NULL
     OR to_regprocedure('public.mailbox_sync_due(uuid)') IS NULL
     OR to_regprocedure('public.link_inbound_email(uuid,text,uuid,text,text)') IS NULL
     OR to_regprocedure('public.enforce_same_org_parent()') IS NULL OR to_regprocedure('public.assert_privileged_aal()') IS NULL
     OR to_regprocedure('public._session_membership()') IS NULL OR to_regprocedure('public.section_allowed(text)') IS NULL
     OR to_regprocedure('security_audit.log_named_event(uuid,text,text,text,jsonb)') IS NULL THEN
    RAISE EXCEPTION 'p184 needs 031, 106, 125 and 127 applied first; nothing was changed';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'inbound_emails' AND column_name = 'link_status') THEN
    RAISE EXCEPTION 'p184 needs 125 (inbound_emails.link_status) applied first; nothing was changed';
  END IF;
END
$needs$;

-- ---- 1. Columns first on BOTH tables (metadata-only ACCESS EXCLUSIVE in a fixed order, no lock-upgrade deadlock on email_history) ---------
ALTER TABLE public.inbound_emails ADD COLUMN IF NOT EXISTS kind TEXT;
ALTER TABLE public.inbound_emails ADD COLUMN IF NOT EXISTS sort_status TEXT;
ALTER TABLE public.inbound_emails ADD COLUMN IF NOT EXISTS conversation_id TEXT;
ALTER TABLE public.inbound_emails ADD COLUMN IF NOT EXISTS in_reply_to TEXT;
ALTER TABLE public.inbound_emails ADD COLUMN IF NOT EXISTS reference_ids TEXT[];
ALTER TABLE public.inbound_emails ADD COLUMN IF NOT EXISTS has_attachments BOOLEAN;
ALTER TABLE public.inbound_emails ADD COLUMN IF NOT EXISTS matched_customer_id UUID;
ALTER TABLE public.inbound_emails ADD COLUMN IF NOT EXISTS answers_history_id UUID;
ALTER TABLE public.inbound_emails ADD COLUMN IF NOT EXISTS linked_invoice_id UUID;

ALTER TABLE public.email_history ADD COLUMN IF NOT EXISTS internet_message_id TEXT;
ALTER TABLE public.email_history ADD COLUMN IF NOT EXISTS conversation_id TEXT;
ALTER TABLE public.email_history ADD COLUMN IF NOT EXISTS sent_message_id TEXT;
ALTER TABLE public.email_history ADD COLUMN IF NOT EXISTS delivery_status TEXT;
ALTER TABLE public.email_history ADD COLUMN IF NOT EXISTS delivery_reason TEXT;
ALTER TABLE public.email_history ADD COLUMN IF NOT EXISTS bounce_email_id UUID;

-- Constraints (CHECK + FK) added NOT VALID inside the tx (metadata-only; no heap scan under ACCESS EXCLUSIVE) and validated after COMMIT.
DO $constraints$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.inbound_emails'::regclass AND conname = 'inbound_emails_matched_customer_id_fkey') THEN
    ALTER TABLE public.inbound_emails ADD CONSTRAINT inbound_emails_matched_customer_id_fkey
      FOREIGN KEY (matched_customer_id) REFERENCES public.customers(id) ON DELETE SET NULL NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.inbound_emails'::regclass AND conname = 'inbound_emails_answers_history_id_fkey') THEN
    ALTER TABLE public.inbound_emails ADD CONSTRAINT inbound_emails_answers_history_id_fkey
      FOREIGN KEY (answers_history_id) REFERENCES public.email_history(id) ON DELETE SET NULL NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.inbound_emails'::regclass AND conname = 'inbound_emails_linked_invoice_id_fkey') THEN
    ALTER TABLE public.inbound_emails ADD CONSTRAINT inbound_emails_linked_invoice_id_fkey
      FOREIGN KEY (linked_invoice_id) REFERENCES public.invoices(id) ON DELETE SET NULL NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.email_history'::regclass AND conname = 'email_history_bounce_email_id_fkey') THEN
    ALTER TABLE public.email_history ADD CONSTRAINT email_history_bounce_email_id_fkey
      FOREIGN KEY (bounce_email_id) REFERENCES public.inbound_emails(id) ON DELETE SET NULL NOT VALID;
  END IF;
END
$constraints$;

ALTER TABLE public.inbound_emails DROP CONSTRAINT IF EXISTS inbound_emails_kind_check;
ALTER TABLE public.inbound_emails ADD CONSTRAINT inbound_emails_kind_check
  CHECK (kind IS NULL OR kind IN ('rfq', 'reply', 'customer_po', 'acceptance', 'chaser', 'complaint', 'drawing_revision', 'remittance', 'supplier_quote', 'supplier_invoice', 'supplier_delivery_note', 'material_cert', 'supplier', 'bounce', 'auto_reply', 'system', 'unsure')) NOT VALID;
ALTER TABLE public.inbound_emails DROP CONSTRAINT IF EXISTS inbound_emails_sort_status_check;
ALTER TABLE public.inbound_emails ADD CONSTRAINT inbound_emails_sort_status_check
  CHECK (sort_status IS NULL OR sort_status IN ('to_sort', 'sorted', 'ignored')) NOT VALID;
ALTER TABLE public.inbound_emails DROP CONSTRAINT IF EXISTS inbound_emails_thread_ids_check;
ALTER TABLE public.inbound_emails ADD CONSTRAINT inbound_emails_thread_ids_check
  CHECK ((conversation_id IS NULL OR char_length(conversation_id) <= 512) AND (in_reply_to IS NULL OR char_length(in_reply_to) <= 998)
         AND (reference_ids IS NULL OR cardinality(reference_ids) <= 50)) NOT VALID;
-- At most one document link: 125's quote / order, or the invoice.
ALTER TABLE public.inbound_emails DROP CONSTRAINT IF EXISTS inbound_emails_invoice_link_check;
ALTER TABLE public.inbound_emails ADD CONSTRAINT inbound_emails_invoice_link_check
  CHECK (linked_invoice_id IS NULL OR (linked_quote_id IS NULL AND linked_purchase_order_id IS NULL AND link_status IN ('manual', 'auto'))) NOT VALID;

DROP TRIGGER IF EXISTS zz_same_org_matched_customer_id ON public.inbound_emails;
CREATE TRIGGER zz_same_org_matched_customer_id BEFORE INSERT OR UPDATE OF matched_customer_id, organization_id ON public.inbound_emails
  FOR EACH ROW EXECUTE FUNCTION public.enforce_same_org_parent('customers', 'matched_customer_id');
DROP TRIGGER IF EXISTS zz_same_org_answers_history_id ON public.inbound_emails;
CREATE TRIGGER zz_same_org_answers_history_id BEFORE INSERT OR UPDATE OF answers_history_id, organization_id ON public.inbound_emails
  FOR EACH ROW EXECUTE FUNCTION public.enforce_same_org_parent('email_history', 'answers_history_id');
DROP TRIGGER IF EXISTS zz_same_org_linked_invoice_id ON public.inbound_emails;
CREATE TRIGGER zz_same_org_linked_invoice_id BEFORE INSERT OR UPDATE OF linked_invoice_id, organization_id ON public.inbound_emails
  FOR EACH ROW EXECUTE FUNCTION public.enforce_same_org_parent('invoices', 'linked_invoice_id');

-- 125's link_inbound_email sets a quote or order link without knowing linked_invoice_id: the newer quote or order link replaces the invoice
-- link (only when this same update did not set the invoice itself), so the one-link CHECK above never refuses a person's link.
CREATE OR REPLACE FUNCTION public.inbound_email_link_replaces_invoice()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NEW.linked_invoice_id IS NOT NULL AND NEW.linked_invoice_id IS NOT DISTINCT FROM OLD.linked_invoice_id
     AND ((NEW.linked_quote_id IS NOT NULL AND NEW.linked_quote_id IS DISTINCT FROM OLD.linked_quote_id)
          OR (NEW.linked_purchase_order_id IS NOT NULL AND NEW.linked_purchase_order_id IS DISTINCT FROM OLD.linked_purchase_order_id)) THEN
    NEW.linked_invoice_id := NULL;
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION public.inbound_email_link_replaces_invoice() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS zy_inbound_email_link_replaces_invoice ON public.inbound_emails;
CREATE TRIGGER zy_inbound_email_link_replaces_invoice BEFORE UPDATE OF linked_quote_id, linked_purchase_order_id ON public.inbound_emails
  FOR EACH ROW EXECUTE FUNCTION public.inbound_email_link_replaces_invoice();

-- ---- 2. email_history: delivery check, same-company bounce trigger, and browser guard ----------------------------------------------------
ALTER TABLE public.email_history DROP CONSTRAINT IF EXISTS email_history_delivery_check;
ALTER TABLE public.email_history ADD CONSTRAINT email_history_delivery_check
  CHECK ((delivery_status IS NULL OR delivery_status = 'not_delivered') AND (delivery_reason IS NULL OR char_length(delivery_reason) <= 200)
         AND (internet_message_id IS NULL OR char_length(internet_message_id) <= 998) AND (conversation_id IS NULL OR char_length(conversation_id) <= 512)
         AND (sent_message_id IS NULL OR char_length(sent_message_id) <= 512)) NOT VALID;

DROP TRIGGER IF EXISTS zz_same_org_bounce_email_id ON public.email_history;
CREATE TRIGGER zz_same_org_bounce_email_id BEFORE INSERT OR UPDATE OF bounce_email_id, organization_id ON public.email_history
  FOR EACH ROW EXECUTE FUNCTION public.enforce_same_org_parent('inbound_emails', 'bounce_email_id');

-- The browser roles keep 033's update rights on email_history, but never on these six columns: only this file's functions write them.
CREATE OR REPLACE FUNCTION public.email_history_thread_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF current_user IN ('anon', 'authenticated') AND (
       (TG_OP = 'INSERT' AND (NEW.internet_message_id IS NOT NULL OR NEW.conversation_id IS NOT NULL OR NEW.sent_message_id IS NOT NULL
                              OR NEW.delivery_status IS NOT NULL OR NEW.delivery_reason IS NOT NULL OR NEW.bounce_email_id IS NOT NULL))
    OR (TG_OP = 'UPDATE' AND (NEW.internet_message_id IS DISTINCT FROM OLD.internet_message_id OR NEW.conversation_id IS DISTINCT FROM OLD.conversation_id
                              OR NEW.sent_message_id IS DISTINCT FROM OLD.sent_message_id OR NEW.delivery_status IS DISTINCT FROM OLD.delivery_status
                              OR NEW.delivery_reason IS DISTINCT FROM OLD.delivery_reason OR NEW.bounce_email_id IS DISTINCT FROM OLD.bounce_email_id))) THEN
    RAISE EXCEPTION 'These e-mail fields are set by Tolra only' USING ERRCODE = '42501', HINT = 'thread_fields';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION public.email_history_thread_guard() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS zz_email_history_thread_guard ON public.email_history;
CREATE TRIGGER zz_email_history_thread_guard BEFORE INSERT OR UPDATE ON public.email_history
  FOR EACH ROW EXECUTE FUNCTION public.email_history_thread_guard();

-- ---- 3. The company switch, read the way p165 / p180 read theirs -------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.inbox_flow_on(p_org UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT coalesce((SELECT 'inbox-flow:on' = ANY (s.hidden_nav) FROM public.organization_settings s WHERE s.organization_id = p_org), FALSE)
$$;
REVOKE ALL ON FUNCTION public.inbox_flow_on(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.inbox_flow_on(UUID) TO service_role;

-- ---- 4. Store one message with what triage decided (the server's inbox check, one company) -----------------------------------------------
CREATE OR REPLACE FUNCTION public.mailbox_record_inbound_v2(p_org UUID, p_graph_message_id TEXT, p_internet_message_id TEXT, p_from_address TEXT,
                                                            p_from_name TEXT, p_subject TEXT, p_received_at TIMESTAMPTZ, p_body_preview TEXT,
                                                            p_body_text TEXT, p_kind TEXT, p_conversation_id TEXT, p_in_reply_to TEXT,
                                                            p_reference_ids TEXT[], p_has_attachments BOOLEAN, p_thread_subject TEXT,
                                                            p_bounce_reason TEXT, p_failed_recipient TEXT, p_original_message_id TEXT,
                                                            p_tolra_ref TEXT, p_bounce_status TEXT)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_user     UUID;
  v_inbound  UUID;
  v_rfq      UUID;
  v_kind     TEXT := p_kind;
  v_sort     TEXT;
  -- The References ids in their order (oldest first), each once, the newest 50 kept.
  v_refs     TEXT[] := (SELECT array_agg(y.ref ORDER BY y.pos) FROM (
                          SELECT x.ref, x.pos FROM (
                            SELECT DISTINCT ON (left(btrim(t.ref), 998)) left(btrim(t.ref), 998) AS ref, t.pos
                            FROM unnest(coalesce(p_reference_ids, ARRAY[]::TEXT[])) WITH ORDINALITY AS t(ref, pos)
                            WHERE btrim(t.ref) <> '' ORDER BY left(btrim(t.ref), 998), t.pos DESC) x
                          ORDER BY x.pos DESC LIMIT 50) y);
  v_irt      TEXT := left(nullif(btrim(coalesce(p_in_reply_to, '')), ''), 998);
  v_orig     TEXT := left(nullif(btrim(coalesce(p_original_message_id, '')), ''), 998);
  v_conv     TEXT := left(nullif(btrim(coalesce(p_conversation_id, '')), ''), 512); -- the column's CHECK limit: never refuse the message
  -- The address a sent e-mail must have gone to for a subject match: the sender of a reply, the failed recipient of a bounce.
  v_rcpt     TEXT := lower(nullif(btrim(coalesce(CASE WHEN p_kind = 'bounce' THEN p_failed_recipient ELSE p_from_address END, '')), ''));
  v_from     TEXT := lower(nullif(btrim(coalesce(p_from_address, '')), ''));
  v_unverified BOOLEAN := FALSE; -- a conversation thread was found but the sender's address doesn't agree with it (review #772 S1)
  v_match    TEXT; -- how the sent e-mail was found: message_id, header, conversation or subject
  v_hist     public.email_history%ROWTYPE;
  v_prev     public.inbound_emails%ROWTYPE;
  v_customer UUID;
  v_name     TEXT;
  v_doc_type TEXT;
  v_doc      UUID;
  v_quote    UUID;
  v_invoice  UUID;
  v_order    UUID;
BEGIN
  IF p_org IS NULL OR NOT EXISTS (SELECT 1 FROM public.mailbox_sync_due(p_org)) THEN
    RAISE EXCEPTION 'This company''s mailbox can''t be read.' USING ERRCODE = '42501', HINT = 'mailbox_not_readable';
  END IF;
  IF NOT public.inbox_flow_on(p_org) THEN
    RAISE EXCEPTION 'The inbox flow is switched off for this company' USING ERRCODE = '42501', HINT = 'switch_off';
  END IF;
  IF coalesce(p_graph_message_id, '') = '' OR p_received_at IS NULL THEN
    RAISE EXCEPTION 'message id and received time are required' USING ERRCODE = '22023';
  END IF;
  IF v_kind IS NULL OR v_kind NOT IN ('rfq', 'reply', 'customer_po', 'acceptance', 'chaser', 'complaint', 'drawing_revision', 'remittance', 'supplier_quote', 'supplier_invoice', 'supplier_delivery_note', 'material_cert', 'supplier', 'bounce', 'auto_reply', 'system', 'unsure') THEN
    RAISE EXCEPTION 'unknown message kind' USING ERRCODE = '22023';
  END IF;
  SELECT u.id INTO v_user FROM public.integration_connections c JOIN auth.users u ON u.id = c.connected_by
  WHERE c.organization_id = p_org AND c.provider = 'microsoft';

  INSERT INTO public.inbound_emails (organization_id, graph_message_id, internet_message_id, from_address, from_name, subject, received_at,
                                     body_preview, body_text, kind, conversation_id, in_reply_to, reference_ids, has_attachments)
  VALUES (p_org, p_graph_message_id, p_internet_message_id, p_from_address, p_from_name, p_subject, p_received_at, p_body_preview, p_body_text,
          v_kind, v_conv, v_irt, v_refs, p_has_attachments)
  ON CONFLICT (organization_id, graph_message_id) DO NOTHING
  RETURNING id INTO v_inbound;
  IF v_inbound IS NULL THEN
    RETURN jsonb_build_object('inserted', FALSE, 'inbound_email_id', NULL, 'rfq_id', NULL, 'kind', NULL, 'sort_status', NULL, 'thread_history_id', NULL);
  END IF;

  -- The thread: the sent e-mail this answers (see the header for the order), else an earlier stored message of the same conversation.
  IF v_irt IS NOT NULL THEN -- 1. In-Reply-To: the direct parent wins over anything in References
    SELECT h.* INTO v_hist FROM public.email_history h
    WHERE h.organization_id = p_org AND h.internet_message_id = v_irt ORDER BY h.sent_at DESC NULLS LAST LIMIT 1;
    IF v_hist.id IS NOT NULL THEN v_match := 'message_id'; END IF;
  END IF;
  IF v_hist.id IS NULL AND v_refs IS NOT NULL AND v_kind <> 'bounce' THEN -- 2. References, the newest (last) first
    SELECT h.* INTO v_hist FROM public.email_history h JOIN unnest(v_refs) WITH ORDINALITY AS r(ref, pos) ON h.internet_message_id = r.ref
    WHERE h.organization_id = p_org ORDER BY r.pos DESC, h.sent_at DESC NULLS LAST LIMIT 1;
    IF v_hist.id IS NOT NULL THEN v_match := 'message_id'; END IF;
  END IF;
  -- A bounce: the report's own ids (3a, 3b) come before References, which some servers copy from the failed e-mail's earlier chain
  -- (review #772 S2: an earlier, delivered e-mail must never be the one marked).
  IF v_hist.id IS NULL AND v_kind = 'bounce' AND v_orig IS NOT NULL THEN -- 3a. the original Message-ID in the bounce report
    SELECT h.* INTO v_hist FROM public.email_history h
    WHERE h.organization_id = p_org AND h.internet_message_id = v_orig ORDER BY h.sent_at DESC NULLS LAST LIMIT 1;
    IF v_hist.id IS NOT NULL THEN v_match := 'message_id'; END IF;
  END IF;
  IF v_hist.id IS NULL AND v_kind = 'bounce' AND btrim(coalesce(p_tolra_ref, '')) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    -- 3b. Tolra's own X-Tolra-Ref (the e-mail history id it sent with) in the bounce report
    SELECT h.* INTO v_hist FROM public.email_history h WHERE h.organization_id = p_org AND h.id = btrim(p_tolra_ref)::UUID;
    IF v_hist.id IS NOT NULL THEN v_match := 'header'; END IF;
  END IF;
  IF v_hist.id IS NULL AND v_refs IS NOT NULL AND v_kind = 'bounce' THEN
    -- 3c. a bounce's References, after its own ids: ONLY the last id, the failed e-mail's own (review #772, ChatGPT 2). An earlier id is
    -- an earlier e-mail of the chain, which was delivered: if the last id isn't one of ours, nothing is found here and nothing is marked.
    SELECT h.* INTO v_hist FROM public.email_history h
    WHERE h.organization_id = p_org AND h.internet_message_id = v_refs[array_upper(v_refs, 1)] ORDER BY h.sent_at DESC NULLS LAST LIMIT 1;
    IF v_hist.id IS NOT NULL THEN v_match := 'message_id'; END IF;
  END IF;
  IF v_hist.id IS NULL AND v_conv IS NOT NULL THEN -- 4. the conversation id
    -- Exchange can group same-subject mail from different senders into one conversation (review #772 S1). So, except for a bounce (which a
    -- conversation match only ever sends to a person), the sender must be an address the sent e-mail went to; otherwise nothing is linked
    -- and a person sorts it (v_unverified).
    SELECT h.* INTO v_hist FROM public.email_history h
    WHERE h.organization_id = p_org AND h.conversation_id = v_conv ORDER BY h.sent_at DESC NULLS LAST LIMIT 1;
    IF v_hist.id IS NOT NULL AND v_kind <> 'bounce' AND (v_from IS NULL OR v_from NOT IN (
         SELECT lower(m[1]) FROM regexp_matches(coalesce(v_hist.to_email, ''), '([^<>,;"[:space:]]+@[^<>,;"[:space:]]+)', 'g') AS m)) THEN
      v_hist := NULL;
      v_unverified := TRUE;
    END IF;
    IF v_hist.id IS NOT NULL THEN v_match := 'conversation'; END IF;
  END IF;
  IF v_hist.id IS NULL AND v_rcpt IS NOT NULL AND nullif(btrim(coalesce(p_thread_subject, '')), '') IS NOT NULL THEN
    -- 5. the same subject, only to the same address (a repeated template subject sent to someone else never matches)
    SELECT h.* INTO v_hist FROM public.email_history h
    WHERE h.organization_id = p_org AND lower(btrim(h.subject)) = lower(btrim(p_thread_subject))
      AND h.status IN ('sent_via_system', 'sent_manually') AND h.sent_at >= now() - INTERVAL '60 days'
      AND h.related_to_type IN ('quote', 'invoice', 'purchase_order', 'delivery_note', 'sales_order', 'rfq')
      AND v_rcpt IN (SELECT lower(m[1]) FROM regexp_matches(coalesce(h.to_email, ''), '([^<>,;"[:space:]]+@[^<>,;"[:space:]]+)', 'g') AS m)
    ORDER BY h.sent_at DESC NULLS LAST LIMIT 1;
    IF v_hist.id IS NOT NULL THEN v_match := 'subject'; END IF;
  END IF;
  IF v_conv IS NOT NULL AND v_hist.id IS NULL THEN
    -- An earlier stored message of the same conversation that is linked: inherited only when the sender agrees (review #772 S1): the same
    -- sender, the RFQ's own e-mail, or an address the sent e-mail that earlier message answered went to. Otherwise a person sorts it.
    SELECT e.* INTO v_prev FROM public.inbound_emails e
    WHERE e.organization_id = p_org AND e.conversation_id = v_conv AND e.id <> v_inbound
      AND (e.rfq_id IS NOT NULL OR e.linked_quote_id IS NOT NULL OR e.linked_invoice_id IS NOT NULL OR e.linked_purchase_order_id IS NOT NULL)
    ORDER BY e.received_at DESC LIMIT 1;
    IF v_prev.id IS NOT NULL AND v_kind <> 'bounce' AND NOT (v_from IS NOT NULL AND (
         lower(btrim(coalesce(v_prev.from_address, ''))) = v_from
         OR EXISTS (SELECT 1 FROM public.rfqs r WHERE r.id = v_prev.rfq_id AND r.organization_id = p_org AND lower(btrim(coalesce(r.email, ''))) = v_from)
         OR EXISTS (SELECT 1 FROM public.email_history h WHERE h.id = v_prev.answers_history_id AND h.organization_id = p_org
                      AND v_from IN (SELECT lower(m[1]) FROM regexp_matches(coalesce(h.to_email, ''), '([^<>,;"[:space:]]+@[^<>,;"[:space:]]+)', 'g') AS m)))) THEN
      v_prev := NULL;
      v_unverified := TRUE;
    END IF;
  END IF;

  -- What the thread is about (only this company's records; a related id that is not a uuid or not this company's is ignored).
  IF v_hist.id IS NOT NULL AND v_hist.related_to_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    v_doc_type := v_hist.related_to_type;
    v_doc := v_hist.related_to_id::UUID;
    IF v_doc_type = 'quote' THEN SELECT q.id INTO v_quote FROM public.quotes q WHERE q.id = v_doc AND q.organization_id = p_org;
    ELSIF v_doc_type = 'invoice' THEN SELECT i.id INTO v_invoice FROM public.invoices i WHERE i.id = v_doc AND i.organization_id = p_org;
    ELSIF v_doc_type = 'purchase_order' THEN SELECT o.id INTO v_order FROM public.purchase_orders o WHERE o.id = v_doc AND o.organization_id = p_org;
    ELSIF v_doc_type = 'rfq' THEN SELECT r.id INTO v_rfq FROM public.rfqs r WHERE r.id = v_doc AND r.organization_id = p_org;
    END IF;
  ELSIF v_prev.id IS NOT NULL THEN
    v_rfq := v_prev.rfq_id;
    v_quote := v_prev.linked_quote_id;
    v_invoice := v_prev.linked_invoice_id;
    v_order := v_prev.linked_purchase_order_id;
  END IF;

  -- The one customer whose e-mail is the sender's (none, or two or more, = no match).
  IF nullif(btrim(coalesce(p_from_address, '')), '') IS NOT NULL THEN
    SELECT min(c.id::TEXT)::UUID, min(c.name) INTO v_customer, v_name FROM public.customers c
    WHERE c.organization_id = p_org AND lower(btrim(c.email)) = lower(btrim(p_from_address))
    HAVING count(*) = 1;
  END IF;

  IF v_kind IN ('auto_reply', 'system') THEN
    v_sort := 'ignored';
  ELSIF v_kind = 'bounce' THEN
    -- The one automatic flag: a permanent failure (5.x.x) of a sent e-mail found by message id or by Tolra's header. A warning only, which a
    -- person clears with clear_not_delivered. Found by the conversation or the subject alone, or no permanent status: a person looks (to_sort).
    -- A real DSN code only (RFC 3463: the subject digit is 0 to 7), so "5.12.34" taken from an IP address never counts (review #772 S3).
    IF v_hist.id IS NOT NULL AND v_match IN ('message_id', 'header') AND btrim(coalesce(p_bounce_status, '')) ~ '^5\.[0-7]\.[0-9]{1,3}$' THEN
      UPDATE public.email_history SET delivery_status = 'not_delivered', delivery_reason = left(nullif(btrim(coalesce(p_bounce_reason, '')), ''), 200),
                                      bounce_email_id = v_inbound
      WHERE id = v_hist.id;
      v_sort := 'sorted';
    ELSIF v_hist.id IS NOT NULL THEN
      v_sort := 'to_sort';
    ELSE
      v_sort := 'ignored';
    END IF;
  ELSIF v_hist.id IS NOT NULL OR v_prev.id IS NOT NULL THEN
    v_sort := 'sorted'; -- a message in a thread Tolra knows: linked below, never a new RFQ
  ELSIF v_unverified THEN
    v_sort := 'to_sort'; -- in a known conversation but from an address that doesn't agree: nothing linked, no RFQ, a person decides
  ELSIF v_kind = 'rfq' THEN
    INSERT INTO public.rfqs (organization_id, customer, email, description, status, created_by, updated_by)
    VALUES (p_org,
            coalesce(v_name, nullif(trim(p_from_name), ''), nullif(trim(p_from_address), ''), 'Unknown sender'),
            nullif(trim(p_from_address), ''),
            left(trim(concat_ws(E'\n', nullif(trim(p_subject), ''), nullif(trim(p_body_preview), ''))), 2000),
            'new', v_user, v_user)
    RETURNING id INTO v_rfq;
    v_sort := 'sorted';
  ELSE
    v_sort := 'to_sort';
  END IF;

  UPDATE public.inbound_emails e SET
    sort_status = v_sort,
    matched_customer_id = v_customer,
    answers_history_id = CASE WHEN v_kind IN ('auto_reply', 'system') THEN NULL ELSE v_hist.id END,
    rfq_id = CASE WHEN v_kind IN ('auto_reply', 'system', 'bounce') THEN NULL ELSE v_rfq END,
    linked_quote_id = CASE WHEN v_kind IN ('auto_reply', 'system', 'bounce') OR v_invoice IS NOT NULL THEN NULL ELSE v_quote END,
    linked_purchase_order_id = CASE WHEN v_kind IN ('auto_reply', 'system', 'bounce') OR v_invoice IS NOT NULL OR v_quote IS NOT NULL THEN NULL ELSE v_order END,
    linked_invoice_id = CASE WHEN v_kind IN ('auto_reply', 'system', 'bounce') THEN NULL ELSE v_invoice END,
    link_status = CASE WHEN v_kind NOT IN ('auto_reply', 'system', 'bounce') AND (v_quote IS NOT NULL OR v_invoice IS NOT NULL OR v_order IS NOT NULL)
                       THEN 'auto' ELSE e.link_status END
  WHERE e.id = v_inbound;

  RETURN jsonb_build_object('inserted', TRUE, 'inbound_email_id', v_inbound, 'rfq_id', CASE WHEN v_kind IN ('auto_reply', 'system', 'bounce') THEN NULL ELSE v_rfq END,
                            'kind', v_kind, 'sort_status', v_sort, 'thread_history_id', v_hist.id, 'thread_match', v_match);
END
$$;
REVOKE ALL ON FUNCTION public.mailbox_record_inbound_v2(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT[], BOOLEAN, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mailbox_record_inbound_v2(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT[], BOOLEAN, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT)
  TO service_role;

-- ---- 5. A sent e-mail's ids (the company mailer, after Microsoft accepted it) -------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.record_sent_ids(p_org UUID, p_history UUID, p_internet_message_id TEXT, p_conversation_id TEXT, p_sent_message_id TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_n INTEGER;
BEGIN
  IF p_org IS NULL OR p_history IS NULL THEN
    RAISE EXCEPTION 'a company and an e-mail are required' USING ERRCODE = '22023';
  END IF;
  IF NOT public.inbox_flow_on(p_org) THEN
    RETURN FALSE; -- the company's switch is off: nothing is stored
  END IF;
  UPDATE public.email_history h SET
    internet_message_id = coalesce(h.internet_message_id, left(nullif(btrim(coalesce(p_internet_message_id, '')), ''), 998)),
    conversation_id = coalesce(h.conversation_id, left(nullif(btrim(coalesce(p_conversation_id, '')), ''), 512)),
    sent_message_id = coalesce(h.sent_message_id, left(nullif(btrim(coalesce(p_sent_message_id, '')), ''), 512))
  WHERE h.id = p_history AND h.organization_id = p_org;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n = 1;
END
$$;
REVOKE ALL ON FUNCTION public.record_sent_ids(UUID, UUID, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_sent_ids(UUID, UUID, TEXT, TEXT, TEXT) TO service_role;

-- ---- 6. A person sorts one message: Make RFQ, Ignore, or Back to sort --------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.sort_inbound_email(p_email UUID, p_action TEXT)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org  UUID := public.current_user_organization_id();
  v_user UUID := auth.uid();
  v_mail public.inbound_emails%ROWTYPE;
  v_rfq  UUID;
  v_name TEXT;
BEGIN
  PERFORM public.assert_privileged_aal();
  IF v_org IS NULL OR v_user IS NULL OR NOT public.has_org_role(ARRAY['admin', 'office']) OR NOT public.section_allowed('rfq') THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  IF coalesce((SELECT s.is_support FROM public._session_membership() s LIMIT 1), FALSE) THEN
    RAISE EXCEPTION 'Support access can''t sort e-mails.' USING ERRCODE = '42501', HINT = 'support_refused';
  END IF;
  IF NOT public.inbox_flow_on(v_org) THEN
    RAISE EXCEPTION 'The inbox flow is switched off for this company' USING ERRCODE = '42501', HINT = 'switch_off';
  END IF;
  IF p_email IS NULL OR p_action IS NULL OR p_action NOT IN ('make_rfq', 'ignore', 'to_sort') THEN
    RAISE EXCEPTION 'Invalid sort action' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_mail FROM public.inbound_emails e WHERE e.id = p_email AND e.organization_id = v_org FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'E-mail not found' USING ERRCODE = 'P0002';
  END IF;

  IF p_action = 'make_rfq' THEN
    IF v_mail.rfq_id IS NOT NULL THEN
      v_rfq := v_mail.rfq_id; -- already an RFQ: nothing new is made
    ELSE
      SELECT c.name INTO v_name FROM public.customers c WHERE c.id = v_mail.matched_customer_id AND c.organization_id = v_org;
      INSERT INTO public.rfqs (organization_id, customer, email, description, status, created_by, updated_by)
      VALUES (v_org,
              coalesce(v_name, nullif(trim(v_mail.from_name), ''), nullif(trim(v_mail.from_address), ''), 'Unknown sender'),
              nullif(trim(v_mail.from_address), ''),
              left(trim(concat_ws(E'\n', nullif(trim(v_mail.subject), ''), nullif(trim(v_mail.body_preview), ''))), 2000),
              'new', v_user, v_user)
      RETURNING id INTO v_rfq;
    END IF;
    UPDATE public.inbound_emails SET rfq_id = v_rfq, sort_status = 'sorted' WHERE id = p_email;
  ELSIF p_action = 'ignore' THEN
    UPDATE public.inbound_emails SET sort_status = 'ignored' WHERE id = p_email;
  ELSE
    UPDATE public.inbound_emails SET sort_status = 'to_sort' WHERE id = p_email;
  END IF;

  PERFORM security_audit.log_named_event(v_org, 'SORT_INBOUND_EMAIL', 'inbound_emails', p_email::TEXT,
                                         jsonb_build_object('action', p_action, 'previous', v_mail.sort_status, 'rfq_id', v_rfq));
  RETURN jsonb_build_object('inbound_email_id', p_email, 'sort_status', CASE p_action WHEN 'make_rfq' THEN 'sorted' WHEN 'ignore' THEN 'ignored' ELSE 'to_sort' END,
                            'rfq_id', v_rfq);
END
$$;
REVOKE ALL ON FUNCTION public.sort_inbound_email(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sort_inbound_email(UUID, TEXT) TO authenticated;

-- ---- 7. A person clears a "Not delivered" mark: "Clear: it was delivered" ----------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.clear_not_delivered(p_history UUID)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org UUID := public.current_user_organization_id();
  v_row public.email_history%ROWTYPE;
BEGIN
  PERFORM public.assert_privileged_aal();
  IF v_org IS NULL OR auth.uid() IS NULL OR NOT public.has_org_role(ARRAY['admin', 'office']) THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  IF coalesce((SELECT s.is_support FROM public._session_membership() s LIMIT 1), FALSE) THEN
    RAISE EXCEPTION 'Support access can''t change e-mails.' USING ERRCODE = '42501', HINT = 'support_refused';
  END IF;
  IF p_history IS NULL THEN
    RAISE EXCEPTION 'An e-mail is required' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_row FROM public.email_history h WHERE h.id = p_history AND h.organization_id = v_org FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'E-mail not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_row.delivery_status IS NULL THEN
    RETURN jsonb_build_object('history_id', p_history, 'changed', FALSE);
  END IF;
  UPDATE public.email_history SET delivery_status = NULL, delivery_reason = NULL, bounce_email_id = NULL WHERE id = p_history;
  PERFORM security_audit.log_named_event(v_org, 'CLEAR_NOT_DELIVERED', 'email_history', p_history::TEXT,
                                         jsonb_build_object('previous_reason', v_row.delivery_reason, 'bounce_email_id', v_row.bounce_email_id));
  RETURN jsonb_build_object('history_id', p_history, 'changed', TRUE);
END
$$;
REVOKE ALL ON FUNCTION public.clear_not_delivered(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.clear_not_delivered(UUID) TO authenticated;

-- ---- 8. Self-check ---------------------------------------------------------------------------------------------------------------------------
DO $check$
BEGIN
  IF to_regprocedure('public.mailbox_record_inbound_v2(uuid,text,text,text,text,text,timestamp with time zone,text,text,text,text,text,text[],boolean,text,text,text,text,text,text)') IS NULL
     OR to_regprocedure('public.record_sent_ids(uuid,uuid,text,text,text)') IS NULL OR to_regprocedure('public.sort_inbound_email(uuid,text)') IS NULL
     OR to_regprocedure('public.inbox_flow_on(uuid)') IS NULL OR to_regprocedure('public.clear_not_delivered(uuid)') IS NULL
     OR to_regprocedure('public.mailbox_record_inbound(uuid,text,text,text,text,text,timestamp with time zone,text,text)') IS NULL THEN
    RAISE EXCEPTION 'p184 self-check: a function is missing';
  END IF;
  IF has_function_privilege('authenticated', 'public.mailbox_record_inbound_v2(uuid,text,text,text,text,text,timestamp with time zone,text,text,text,text,text,text[],boolean,text,text,text,text,text,text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.record_sent_ids(uuid,uuid,text,text,text)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.sort_inbound_email(uuid,text)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.clear_not_delivered(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'p184 self-check: a browser role can run a server-only function';
  END IF;
  IF (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'inbound_emails'
        AND column_name IN ('kind', 'sort_status', 'conversation_id', 'in_reply_to', 'reference_ids', 'has_attachments', 'matched_customer_id',
                            'answers_history_id', 'linked_invoice_id')) <> 9
     OR (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'email_history'
        AND column_name IN ('internet_message_id', 'conversation_id', 'sent_message_id', 'delivery_status', 'delivery_reason', 'bounce_email_id')) <> 6 THEN
    RAISE EXCEPTION 'p184 self-check: a column is missing';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'zy_inbound_email_link_replaces_invoice' AND tgrelid = 'public.inbound_emails'::regclass AND NOT tgisinternal)
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'zz_same_org_bounce_email_id' AND tgrelid = 'public.email_history'::regclass AND NOT tgisinternal) THEN
    RAISE EXCEPTION 'p184 self-check: a trigger is missing';
  END IF;
END
$check$;

COMMIT;

-- Step 2 (post-COMMIT): validate CHECK and FK constraints with SHARE UPDATE EXCLUSIVE (concurrent reads/writes continue) and build partial
-- indexes under SHARE (concurrent reads continue; CREATE INDEX CONCURRENTLY cannot be used here because tests/db/inbox-threading-184.test.ts
-- strips BEGIN/COMMIT and executes this file inside a single transaction block, where CONCURRENTLY raises 25001). Safe to run twice.
SET lock_timeout = '5s';
ALTER TABLE public.inbound_emails VALIDATE CONSTRAINT inbound_emails_matched_customer_id_fkey;
ALTER TABLE public.inbound_emails VALIDATE CONSTRAINT inbound_emails_answers_history_id_fkey;
ALTER TABLE public.inbound_emails VALIDATE CONSTRAINT inbound_emails_linked_invoice_id_fkey;
ALTER TABLE public.email_history VALIDATE CONSTRAINT email_history_bounce_email_id_fkey;
ALTER TABLE public.inbound_emails VALIDATE CONSTRAINT inbound_emails_kind_check;
ALTER TABLE public.inbound_emails VALIDATE CONSTRAINT inbound_emails_sort_status_check;
ALTER TABLE public.inbound_emails VALIDATE CONSTRAINT inbound_emails_thread_ids_check;
ALTER TABLE public.inbound_emails VALIDATE CONSTRAINT inbound_emails_invoice_link_check;
ALTER TABLE public.email_history VALIDATE CONSTRAINT email_history_delivery_check;
CREATE INDEX IF NOT EXISTS idx_inbound_emails_conversation ON public.inbound_emails (organization_id, conversation_id) WHERE conversation_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_inbound_emails_to_sort ON public.inbound_emails (organization_id, received_at DESC) WHERE sort_status = 'to_sort';
CREATE INDEX IF NOT EXISTS idx_inbound_emails_linked_invoice ON public.inbound_emails (linked_invoice_id) WHERE linked_invoice_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_inbound_emails_answers ON public.inbound_emails (answers_history_id) WHERE answers_history_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_email_history_internet_id ON public.email_history (organization_id, internet_message_id) WHERE internet_message_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_email_history_conversation ON public.email_history (organization_id, conversation_id) WHERE conversation_id IS NOT NULL;
RESET lock_timeout;
