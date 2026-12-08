-- Standalone contract fixture for the Track F proposals (p191 onwards), NOT the production schema or an Auth service.
-- It stubs only what the proposals name (tables with the columns they read, and the access helpers with the same signatures), so the
-- proposals' own SQL can be applied unchanged and called as the authenticated role under row security. A test person is chosen per
-- transaction with set_config('test.user' | 'test.aal' | 'test.support' | 'test.read_only' | 'test.sections_hidden').
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE SCHEMA auth;
CREATE SCHEMA security_audit;
GRANT USAGE ON SCHEMA auth, public TO authenticated, anon;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.user', true), '')::uuid $$;
CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT jsonb_build_object('email', 'person@example.test') $$;
-- Supabase Storage, stubbed to the columns p196 names, so its bucket and storage policies are applied and the rollback's drop order is tested
-- (the "delete unregistered" policy reads public.filed_documents, so the policy must go before the table).
CREATE SCHEMA storage;
CREATE TABLE storage.buckets (id text PRIMARY KEY, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
CREATE TABLE storage.objects (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bucket_id text REFERENCES storage.buckets(id), name text);
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
GRANT USAGE ON SCHEMA storage TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON storage.objects TO authenticated;
CREATE FUNCTION storage.foldername(name text) RETURNS text[] LANGUAGE sql IMMUTABLE AS $$ SELECT (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1] $$;

CREATE TABLE public.organizations (id uuid PRIMARY KEY, name text);
CREATE TABLE public.test_members (user_id uuid PRIMARY KEY, organization_id uuid NOT NULL REFERENCES public.organizations(id), role text NOT NULL);
CREATE FUNCTION public.current_user_organization_id() RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER AS $$ SELECT organization_id FROM public.test_members WHERE user_id = auth.uid() $$;
CREATE FUNCTION public.has_org_role(roles text[]) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$ SELECT coalesce((SELECT role = ANY (roles) FROM public.test_members WHERE user_id = auth.uid()), false) $$;
CREATE FUNCTION public.section_allowed(p_section text) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT NOT (p_section = ANY (string_to_array(coalesce(current_setting('test.sections_hidden', true), ''), ','))) $$;
CREATE FUNCTION public.my_session() RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('support', coalesce(current_setting('test.support', true), 'false') = 'true', 'read_only', coalesce(current_setting('test.read_only', true), 'false') = 'true') $$;
CREATE FUNCTION public.assert_privileged_aal() RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF coalesce(current_setting('test.aal', true), 'aal2') <> 'aal2' THEN RAISE EXCEPTION 'Second step required' USING ERRCODE = '42501'; END IF; END $$;
-- The real ones refuse a support or read-only session's writes, and an admin at aal1 when the company requires the second step.
CREATE FUNCTION public.support_readonly_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN IF coalesce(current_setting('test.support', true), 'false') = 'true' OR coalesce(current_setting('test.read_only', true), 'false') = 'true' THEN
  RAISE EXCEPTION 'Read-only session' USING ERRCODE = '42501'; END IF; RETURN NULL; END $$;
CREATE FUNCTION public.require_admin_mfa_guard() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END $$;
-- Same company as the parent row named by (table, column), as 006/015.
CREATE FUNCTION public.enforce_same_org_parent() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE v_id uuid; v_org uuid;
BEGIN
  EXECUTE format('SELECT ($1).%I', TG_ARGV[1]) INTO v_id USING NEW;
  IF v_id IS NULL THEN RETURN NEW; END IF;
  EXECUTE format('SELECT organization_id FROM public.%I WHERE id = $1', TG_ARGV[0]) INTO v_org USING v_id;
  IF v_org IS DISTINCT FROM NEW.organization_id THEN RAISE EXCEPTION 'cross-organisation reference rejected' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END $$;

CREATE TABLE security_audit.audit_log (id bigserial PRIMARY KEY, organization_id uuid, actor_user_id uuid, actor_email text, action text, entity_table text,
  entity_id text, new_data jsonb, metadata jsonb, created_at timestamptz DEFAULT now());
CREATE TABLE public.organization_settings (organization_id uuid PRIMARY KEY, hidden_nav text[] NOT NULL DEFAULT '{}');

CREATE TABLE public.customers (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL REFERENCES public.organizations(id), name text NOT NULL);
CREATE TABLE public.suppliers (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL REFERENCES public.organizations(id), name text NOT NULL,
  supplier_status text NOT NULL DEFAULT 'approved' CHECK (supplier_status IN ('approved', 'conditional', 'blocked')));
CREATE TABLE public.jobs (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL REFERENCES public.organizations(id), job_no text,
  customer text, customer_id uuid REFERENCES public.customers(id), heat_cast_no text, material_cert_no text, finished_at timestamptz, assigned_to uuid);
CREATE TABLE public.purchase_orders (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL REFERENCES public.organizations(id), po_ref text,
  supplier text, items jsonb DEFAULT '[]'::jsonb, total_value numeric(14,2), vat_enabled boolean DEFAULT true,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'issued', 'sent', 'confirmed', 'partial_received', 'received', 'cancelled')),
  received_at timestamptz, job_id uuid REFERENCES public.jobs(id), updated_at timestamptz, updated_by uuid, created_at timestamptz DEFAULT now());
CREATE TABLE public.invoices (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL REFERENCES public.organizations(id), invoice_ref text,
  customer_id uuid REFERENCES public.customers(id));
CREATE TABLE public.delivery_notes (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL REFERENCES public.organizations(id), dn_number text,
  customer_id uuid REFERENCES public.customers(id));
CREATE TABLE public.document_attachments (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL REFERENCES public.organizations(id),
  purchase_order_id uuid REFERENCES public.purchase_orders(id) ON DELETE CASCADE, delivery_note_id uuid, file_name text, storage_path text);
CREATE TABLE public.inbound_emails (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL REFERENCES public.organizations(id), subject text);
CREATE TABLE public.job_files (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL REFERENCES public.organizations(id),
  job_id uuid NOT NULL REFERENCES public.jobs(id) ON DELETE CASCADE, kind text NOT NULL, storage_path text);
CREATE TABLE public.job_problems (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL, job_id uuid NOT NULL REFERENCES public.jobs(id),
  reason text NOT NULL, note text, reported_by uuid, request_id uuid, status text NOT NULL DEFAULT 'open');
-- 117's report_job_problem, shortened to the rules a caller relies on (admin, office, workshop; reason list; idempotent by request id).
CREATE FUNCTION public.report_job_problem(p_job uuid, p_reason text, p_note text, p_request_id uuid) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE v_org uuid := public.current_user_organization_id(); v_id uuid;
BEGIN
  PERFORM public.assert_privileged_aal();
  IF v_org IS NULL OR auth.uid() IS NULL OR NOT public.has_org_role(ARRAY['admin', 'office', 'workshop']) THEN RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501'; END IF;
  IF p_reason NOT IN ('material', 'drawing', 'machine', 'quality', 'tooling', 'other') OR length(coalesce(p_note, '')) > 500 THEN RAISE EXCEPTION 'Invalid problem report' USING ERRCODE = '22023'; END IF;
  SELECT id INTO v_id FROM public.job_problems WHERE organization_id = v_org AND request_id = p_request_id;
  IF FOUND THEN RETURN v_id; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.jobs WHERE id = p_job AND organization_id = v_org) THEN RAISE EXCEPTION 'Job not found' USING ERRCODE = 'P0002'; END IF;
  INSERT INTO public.job_problems (organization_id, job_id, reason, note, reported_by, request_id) VALUES (v_org, p_job, p_reason, nullif(btrim(p_note), ''), auth.uid(), p_request_id) RETURNING id INTO v_id;
  RETURN v_id;
END $$;
GRANT EXECUTE ON FUNCTION public.report_job_problem(uuid, text, text, uuid) TO authenticated;
-- Browser roles read the business tables as the app does (row security on the new tables is what is under test).
GRANT SELECT ON ALL TABLES IN SCHEMA public TO authenticated;
