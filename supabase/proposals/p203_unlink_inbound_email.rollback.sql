-- Rolls back p203 (proposal). ONLY with approval. Drops the one function p203 added; e-mails already unlinked stay unlinked, no row is
-- changed, and the app hides its Unlink button again. Safe to run twice.
BEGIN;
SET LOCAL lock_timeout = '5s';
DROP FUNCTION IF EXISTS public.unlink_inbound_email(UUID, TEXT, UUID);
COMMIT;
