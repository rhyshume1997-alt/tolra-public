// Boundary: source pins for proposal p196 (filed documents): one table and one private bucket for supplier and quality paperwork, admin and office,
// never updated or deleted by a browser session, rollback refusals and registration. Must not be loosened.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { FILED_DOCUMENT_KINDS, kindFolder } from "@/lib/filed-documents";

const root = path.resolve(__dirname, "../..");
const read = (f: string) => readFileSync(path.join(root, f), "utf8");
const code = (text: string) => text.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
const body = code(read("supabase/proposals/p196_filed_documents.sql"));
const back = code(read("supabase/proposals/p196_filed_documents.rollback.sql"));

describe("p196", () => {
  it("the table: the five kinds the app uses, the kind folder check, same limits as 067", () => {
    expect(body).toContain("CREATE TABLE IF NOT EXISTS public.filed_documents (");
    expect(body).toContain(`CHECK (kind IN (${FILED_DOCUMENT_KINDS.map((k) => `'${k}'`).join(", ")}))`);
    expect(body).toContain("starts_with(storage_path, organization_id::TEXT || '/' || replace(kind, '_', '-') || '/')");
    expect(body).toContain("size_bytes <= 20971520");
    expect(body).toMatch(/inbound_email_id\s+UUID REFERENCES public\.inbound_emails\(id\) ON DELETE SET NULL/);
  });
  it("row security: select and insert for admin and office only; no update or delete grant", () => {
    expect(body).toContain("REVOKE ALL ON public.filed_documents FROM PUBLIC, anon, authenticated");
    expect(body).toContain("GRANT SELECT, INSERT ON public.filed_documents TO authenticated");
    expect(body).not.toMatch(/GRANT[^;]*(UPDATE|DELETE|TRUNCATE|ALL)[^;]*filed_documents/);
    expect(body.match(/CREATE POLICY "filed_documents rbac (select|insert)"/g)?.length).toBe(2);
    expect(body).toContain("uploaded_by = auth.uid()");
    expect(body.match(/has_org_role\(ARRAY\['admin', 'office'\]\)/g)?.length).toBe(5);
    expect(body).not.toContain("workshop");
  });
  it("the bucket is private; uploads only into the company's kind folders; a registered file is never deleted", () => {
    expect(body).toContain("VALUES ('filed-documents', 'filed-documents', FALSE, 20971520");
    expect(body).toContain(`IN (${FILED_DOCUMENT_KINDS.map((k) => `'${kindFolder(k)}'`).join(", ")})`);
    expect(body).toContain("NOT EXISTS (SELECT 1 FROM public.filed_documents d WHERE d.storage_path = objects.name)");
    expect(body).not.toMatch(/ALTER TABLE public\.(document_attachments|inbound_emails|job_files)/);
  });
  it("every add needs the company switch of its kind and the purchase-orders section; a browser session can't change or delete a registered file", () => {
    expect(body).toContain("CREATE OR REPLACE FUNCTION public.filed_documents_kind_allowed(p_kind TEXT)");
    for (const marker of ["supplier-bills:on", "supplier-quotes:on", "complaints:on"]) expect(body).toContain(`'${marker}'`);
    expect(body).toContain("section_allowed('purchase-orders')");
    expect(body).toContain("(SELECT public.filed_documents_kind_allowed(kind))");
    expect(body).toContain("public.filed_documents_kind_allowed((storage.foldername(name))[2])");
    expect(body).toContain('"filed-documents not changed from the browser" ON storage.objects AS RESTRICTIVE FOR UPDATE');
    expect(body).toContain('"filed-documents registered not deleted from the browser" ON storage.objects AS RESTRICTIVE FOR DELETE');
    expect(body).toContain("p196 self-check failed: the filed-documents bucket or its storage rules are not as written");
  });
  it("rollback never deletes the bucket row by SQL (the Storage API does), and drops the new function and rules", () => {
    expect(back).not.toMatch(/DELETE FROM storage\.buckets/);
    expect(back).toContain("DROP FUNCTION IF EXISTS public.filed_documents_kind_allowed(TEXT)");
    expect(back).toContain('DROP POLICY IF EXISTS "filed-documents not changed from the browser"');
    expect(back).toContain('DROP POLICY IF EXISTS "filed-documents registered not deleted from the browser"');
  });
  it("rollback refuses while any row or stored file exists", () => {
    expect(back).toContain("filed document(s) exist");
    expect(back).toContain("bucket still holds files");
    expect(back).not.toMatch(/DELETE FROM storage\.objects|DELETE FROM public\./);
  });
  it("rollback locks before counting, and drops the storage policies before the table they read (no CASCADE)", () => {
    expect(back.indexOf("LOCK TABLE public.filed_documents IN ACCESS EXCLUSIVE MODE")).toBeLessThan(back.indexOf("SELECT count(*) FROM public.filed_documents"));
    expect(back.indexOf('DROP POLICY IF EXISTS "filed-documents org delete unregistered"')).toBeLessThan(back.indexOf("DROP TABLE IF EXISTS public.filed_documents"));
    expect(back).not.toMatch(/CASCADE/i);
  });
  it("is registered as a proposal", () => {
    const preflight = read("supabase/verify/release_preflight.sql");
    expect(preflight).toContain("'supabase/proposals/p196_filed_documents.sql'");
    expect(preflight).toContain("'supabase/proposals/p196_filed_documents.rollback.sql'");
  });
});
