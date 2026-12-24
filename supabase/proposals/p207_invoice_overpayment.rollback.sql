-- Rollback of p207: drops record_invoice_overpayment. No row changes: payments already recorded with it, and the customer credit they left,
-- stay and stay correct (they are read, applied, refunded and reversed by functions that were there before). The app then refuses more than
-- the balance again. Idempotent; one transaction.
BEGIN;
DROP FUNCTION IF EXISTS public.record_invoice_overpayment(uuid,numeric,date,text,text,uuid,numeric,numeric);
COMMIT;
