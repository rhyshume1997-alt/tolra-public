// Boundary: source pins for proposal p187 (inbound e-mail attachments kept in Tolra). Reads the proposal, its rollback and the release registration
// only; it runs no SQL (tests/db/inbound-email-attachments-187.test.ts proves the behaviour on the disposable stack). Must not be loosened to get a
// change through.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "../..");
const read = (f: string) => readFileSync(path.join(root, f), "utf8");
const sql = read("supabase/proposals/p187_inbound_email_attachments.sql");
const back = read("supabase/proposals/p187_inbound_email_attachments.rollback.sql");
const code = (text: string) => text.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");

describe("p187: inbound e-mail attachments (proposal only)", () => {
  it("is one transaction with a guard and a self-check, and changes no existing table, function or bucket", () => {
    expect(sql.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(sql.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(sql).toContain("p187 needs 015 and 031 applied first; nothing was changed");
    expect(sql).toContain("p187 self-check");
    expect(code(sql)).not.toMatch(/ALTER TABLE public\.(inbound_emails|quote_attachments|job_files)/);
    expect(code(sql)).not.toMatch(/CREATE OR REPLACE FUNCTION/);
    expect(code(sql)).not.toMatch(/'(quote-attachments|job-drawings)'/);
    expect(code(sql)).not.toMatch(/\bDROP (TABLE|COLUMN|FUNCTION)\b/);
  });

  it("the browser roles only read, and only admin and office of their own company, never a support session", () => {
    expect(sql).toContain("REVOKE ALL ON public.inbound_email_attachments FROM PUBLIC, anon, authenticated;");
    expect(sql).toContain("GRANT SELECT ON public.inbound_email_attachments TO authenticated;");
    expect(code(sql)).not.toMatch(/GRANT (INSERT|UPDATE|DELETE|ALL) ON public\.inbound_email_attachments TO (authenticated|anon)/);
    expect(code(sql).match(/CREATE POLICY [^\n]+ ON public\.inbound_email_attachments/g)).toHaveLength(1);
    expect(sql).toMatch(/FOR SELECT TO authenticated\s+USING \(organization_id = \(SELECT public\.current_user_organization_id\(\)\)\s+AND \(SELECT public\.has_org_role\(ARRAY\['admin', 'office'\]\)\)/);
    expect(sql).toContain("NOT coalesce((public.my_session() ->> 'support')::BOOLEAN, FALSE)");
    expect(sql).toContain("enforce_same_org_parent('inbound_emails', 'inbound_email_id')");
    expect(sql).toContain("split_part(storage_path, '/', 1) = organization_id::TEXT");
  });

  it("the bucket is private and the browser can't write it, whatever rule is added later", () => {
    expect(sql).toContain("VALUES ('inbound-email-attachments', 'inbound-email-attachments', FALSE, 31457280, NULL)");
    expect(sql).toContain("ON CONFLICT (id) DO UPDATE SET public = FALSE");
    for (const op of ["INSERT", "UPDATE", "DELETE"]) {
      expect(sql).toMatch(new RegExp(`AS RESTRICTIVE FOR ${op} TO authenticated`));
    }
    expect(sql).toMatch(/own company folder read" ON storage\.objects FOR SELECT TO authenticated\s+USING \(bucket_id = 'inbound-email-attachments'\s+AND \(storage\.foldername\(name\)\)\[1\] = public\.current_user_organization_id\(\)::TEXT/);
  });

  it("the rollback removes the table and every bucket rule, twice safely, and touches nothing else", () => {
    expect(back.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(back).toContain("DROP TABLE IF EXISTS public.inbound_email_attachments;");
    expect(code(back).match(/DROP POLICY IF EXISTS "inbound email attachments:/g)).toHaveLength(4);
    expect(code(back)).not.toMatch(/DELETE FROM storage\./);
    expect(code(back)).not.toMatch(/inbound_emails\b(?!_)/);
  });

  it("is registered as a proposal in the release plan and preflight, not as a numbered phase", () => {
    const plan = JSON.parse(read("supabase/release-plan.json")) as { phases: Array<{ source: string }>; other_proposals: Array<{ source: string }> };
    for (const file of ["supabase/proposals/p187_inbound_email_attachments.sql", "supabase/proposals/p187_inbound_email_attachments.rollback.sql"]) {
      expect(plan.other_proposals.some((p) => p.source === file)).toBe(true);
      expect(plan.phases.some((p) => p.source === file)).toBe(false);
      expect(read("supabase/verify/release_preflight.sql")).toContain(`'${file}'`);
    }
  });
});
