-- Rollback for p198 (complaints and returns). PROPOSAL ONLY; never forward release input. Owner: Rhys Hume.
-- Removes exactly what p198 added and puts 067's two document_attachments constraints back as 067 wrote them. DATA IS LOST: every complaint,
-- and the document_attachments rows of complaint files (the stored files stay in the bucket under <company>/complaints/ and can be removed by
-- the platform owner afterwards). NCRs raised from complaints stay in job_problems (they are 117's records). Safe to run twice; one transaction.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $storage$
BEGIN
  IF to_regclass('storage.objects') IS NOT NULL THEN
    DROP POLICY IF EXISTS "document-attachments complaints select" ON storage.objects;
    DROP POLICY IF EXISTS "document-attachments complaints insert" ON storage.objects;
    DROP POLICY IF EXISTS "document-attachments complaints delete" ON storage.objects;
    DROP POLICY IF EXISTS "document-attachments complaints no support" ON storage.objects;
  END IF;
END
$storage$;

DO $files$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_schema = 'public' AND table_name = 'document_attachments' AND column_name = 'complaint_id') THEN
    -- The closed-complaint trigger goes first: it would refuse to remove a closed complaint's file rows, and this removes them all.
    DROP TRIGGER IF EXISTS zz_complaint_files_kept_when_closed ON public.document_attachments;
    DELETE FROM public.document_attachments WHERE complaint_id IS NOT NULL;
    DROP POLICY IF EXISTS "document_attachments complaint select" ON public.document_attachments;
    DROP POLICY IF EXISTS "document_attachments complaint insert" ON public.document_attachments;
    DROP POLICY IF EXISTS "document_attachments complaint delete" ON public.document_attachments;
    DROP TRIGGER IF EXISTS zz_same_org_complaint_id ON public.document_attachments;
    DROP INDEX IF EXISTS public.idx_document_attachments_complaint;
    ALTER TABLE public.document_attachments DROP CONSTRAINT IF EXISTS document_attachments_one_parent;
    ALTER TABLE public.document_attachments DROP CONSTRAINT IF EXISTS document_attachments_in_parent_folder;
    ALTER TABLE public.document_attachments DROP COLUMN complaint_id;
    ALTER TABLE public.document_attachments ADD CONSTRAINT document_attachments_one_parent
      CHECK ((delivery_note_id IS NULL) <> (purchase_order_id IS NULL));
    ALTER TABLE public.document_attachments ADD CONSTRAINT document_attachments_in_parent_folder CHECK (
      (delivery_note_id IS NOT NULL AND starts_with(storage_path, organization_id::TEXT || '/delivery-notes/' || delivery_note_id::TEXT || '/')
         AND length(storage_path) > length(organization_id::TEXT || '/delivery-notes/' || delivery_note_id::TEXT || '/'))
      OR (purchase_order_id IS NOT NULL AND starts_with(storage_path, organization_id::TEXT || '/purchase-orders/' || purchase_order_id::TEXT || '/')
         AND length(storage_path) > length(organization_id::TEXT || '/purchase-orders/' || purchase_order_id::TEXT || '/')));
  END IF;
END
$files$;

DROP FUNCTION IF EXISTS public.complaint_files_kept_when_closed();
DROP FUNCTION IF EXISTS public.raise_complaint_ncr(UUID, UUID);
DROP FUNCTION IF EXISTS public.reopen_complaint(UUID);
DROP FUNCTION IF EXISTS public.close_complaint(UUID, TEXT);
DROP FUNCTION IF EXISTS public.set_complaint_status(UUID, TEXT);
DROP FUNCTION IF EXISTS public.update_complaint(UUID, UUID, UUID, UUID, UUID, NUMERIC, BOOLEAN);
DROP FUNCTION IF EXISTS public.create_complaint(TEXT, TEXT, TEXT, UUID, UUID, UUID, UUID, NUMERIC, BOOLEAN, UUID, UUID);
DROP FUNCTION IF EXISTS public.complaints_check_links(UUID, UUID, UUID, UUID, UUID, NUMERIC);
DROP FUNCTION IF EXISTS public.complaints_caller();
-- The table goes with every column p198 gave it (delivery_note_id, qty_affected, return_wanted, ncr_raised_*, inbound_email_id, request_id,
-- closed_at, closed_by, close_note) and its triggers, indexes and policy.
DROP TABLE IF EXISTS public.complaints;
DROP FUNCTION IF EXISTS public.complaints_guard();
DROP FUNCTION IF EXISTS public.complaints_on();

DO $check$
BEGIN
  IF to_regclass('public.complaints') IS NOT NULL OR to_regprocedure('public.complaints_on()') IS NOT NULL
     OR to_regprocedure('public.raise_complaint_ncr(uuid,uuid)') IS NOT NULL OR to_regprocedure('public.reopen_complaint(uuid)') IS NOT NULL
     OR to_regprocedure('public.close_complaint(uuid,text)') IS NOT NULL OR to_regprocedure('public.set_complaint_status(uuid,text)') IS NOT NULL
     OR to_regprocedure('public.update_complaint(uuid,uuid,uuid,uuid,uuid,numeric,boolean)') IS NOT NULL
     OR to_regprocedure('public.create_complaint(text,text,text,uuid,uuid,uuid,uuid,numeric,boolean,uuid,uuid)') IS NOT NULL
     OR to_regprocedure('public.complaints_check_links(uuid,uuid,uuid,uuid,uuid,numeric)') IS NOT NULL
     OR to_regprocedure('public.complaints_caller()') IS NOT NULL
     OR to_regprocedure('public.complaint_files_kept_when_closed()') IS NOT NULL
     OR EXISTS (SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'public' AND table_name = 'document_attachments' AND column_name = 'complaint_id') THEN
    RAISE EXCEPTION 'p198 rollback self-check: something p198 added is still there';
  END IF;
END
$check$;

COMMIT;
