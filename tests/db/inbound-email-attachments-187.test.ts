/**
 * Proposal p187 (supabase/proposals/p187_inbound_email_attachments.sql): attachments of stored inbox e-mails kept in Tolra, proved on the
 * disposable stack below PostgREST. Inputs: TEST_DATABASE_URL (isolation-checked by verifyBackendIdentity). Everything runs inside ONE
 * transaction that is rolled back: the proposal is applied in it, synthetic companies (slug t-p187-...) are made in it, nothing survives.
 * Proves: apply twice; the server (this connection, as the owner, like the service role) writes a row; the browser role can't insert,
 * update or delete; office of the company reads its own rows; another company's office, a workshop user and a support session read
 * nothing; the same-company trigger, the company-folder check and one row per attachment; the bucket is private with four rules; the
 * rollback twice and a re-apply.
 * Not proved here: the Storage service's own upload checks (hosted scratch rehearsal), the app's routes (tests/unit/email-attachments*.test.ts).
 * Must not change: this file proves; it never edits the proposal or rollback to make itself pass.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { Client } from "pg";
import { expect, it } from "vitest";

import { verifyBackendIdentity, withDb } from "../support/fixtures";

const root = path.resolve(__dirname, "../..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");
/** A proposal without its own BEGIN / COMMIT, to run inside the test's transaction. */
const body = (file: string) => read(file).replace(/^BEGIN;$/m, "").replace(/^COMMIT;$/m, "");
const PROPOSAL = body("supabase/proposals/p187_inbound_email_attachments.sql");
const ROLLBACK = body("supabase/proposals/p187_inbound_email_attachments.rollback.sql");

type Person = { id: string; email: string; session: string };

async function company(db: Client, label: string) {
  const org = randomUUID();
  await db.query("INSERT INTO public.organizations(id,name,slug,status) VALUES($1,$2,$3,'active')", [org, `p187 ${label}`, `t-p187-${label}-${org.slice(0, 8)}`]);
  return org;
}

async function member(db: Client, org: string, role: string, support = false): Promise<Person> {
  const p = { id: randomUUID(), email: `${role}-${randomUUID().slice(0, 8)}@example.test`, session: randomUUID() };
  await db.query("INSERT INTO auth.users(id,email) VALUES($1,$2)", [p.id, p.email]);
  await db.query("INSERT INTO public.user_profiles(id,email,full_name,role,organization_id,active,must_change_password) VALUES($1,$2,'Synthetic',$3,$4,true,false)",
    [p.id, p.email, support ? "admin" : role, org]);
  let grant: string | null = null;
  if (support) {
    grant = randomUUID();
    await db.query("INSERT INTO security_audit.platform_admins(user_id) VALUES($1)", [p.id]);
    await db.query("INSERT INTO public.organization_members(user_id,organization_id,role,active,support,expires_at,support_grant) VALUES($1,$2,'admin',true,true,now()+interval '2 hours',$3)", [p.id, org, grant]);
  } else {
    await db.query("INSERT INTO public.organization_members(user_id,organization_id,role,active) VALUES($1,$2,$3,true)", [p.id, org, role]);
  }
  await db.query("INSERT INTO auth.sessions(id,user_id) VALUES($1,$2)", [p.session, p.id]);
  await db.query("INSERT INTO security_audit.session_company(session_id,user_id,organization_id,grant_id) VALUES($1,$2,$3,$4)", [p.session, p.id, org, grant]);
  return p;
}

async function email(db: Client, org: string) {
  const { rows } = await db.query<{ id: string }>("INSERT INTO public.inbound_emails(organization_id,graph_message_id,from_address,subject,received_at) VALUES($1,$2,'buyer@acme.example','RFQ',now()) RETURNING id",
    [org, `AAMk-${randomUUID()}`]);
  return rows[0].id;
}

/** Runs `sql` as the person (role authenticated with their claims), inside a savepoint: rows, or the SQLSTATE. */
async function as(db: Client, p: Person, sql: string, params: unknown[] = []): Promise<{ rows: Record<string, unknown>[] } | { code: string }> {
  await db.query("SAVEPOINT p187_as");
  try {
    await db.query("SELECT set_config('request.jwt.claims',$1,true), set_config('request.jwt.claim.sub',$2,true)",
      [JSON.stringify({ sub: p.id, role: "authenticated", aud: "authenticated", aal: "aal2", email: p.email, session_id: p.session }), p.id]);
    await db.query("SET LOCAL ROLE authenticated");
    const { rows } = await db.query(sql, params);
    await db.query("RESET ROLE");
    await db.query("RELEASE SAVEPOINT p187_as");
    return { rows };
  } catch (err) {
    await db.query("ROLLBACK TO SAVEPOINT p187_as");
    await db.query("RESET ROLE");
    return { code: (err as { code?: string }).code ?? "error" };
  }
}

async function refusal(db: Client, sql: string, params: unknown[]) {
  await db.query("SAVEPOINT p187_try");
  try {
    await db.query(sql, params);
    await db.query("RELEASE SAVEPOINT p187_try");
    return null;
  } catch (err) {
    await db.query("ROLLBACK TO SAVEPOINT p187_try");
    return (err as { code?: string }).code ?? "error";
  }
}

const INSERT = "INSERT INTO public.inbound_email_attachments(organization_id,inbound_email_id,graph_attachment_id,file_name,content_type,size_bytes,storage_path,sha256) VALUES($1,$2,$3,$4,'application/pdf',1024,$5,$6) RETURNING id";

it("p187: kept attachments, read by the company's admin and office only, written by the server only; rollback", async () => {
  await verifyBackendIdentity();
  await withDb(async (db) => {
    await db.query("BEGIN");
    try {
      await db.query(PROPOSAL);
      await db.query(PROPOSAL); // idempotent
      const A = await company(db, "a");
      const B = await company(db, "b");
      const officeA = await member(db, A, "office");
      const workshopA = await member(db, A, "workshop");
      const supportA = await member(db, A, "admin", true);
      const officeB = await member(db, B, "office");
      const mailA = await email(db, A);
      const mailB = await email(db, B);

      // The server writes (this connection is the owner, as the service role is).
      const path = `${A}/${mailA}/abc-drawing.pdf`;
      const sha = "a".repeat(64);
      const row = (await db.query(INSERT, [A, mailA, "AAMkATT1", "Drawing Rev B.pdf", path, sha])).rows[0].id as string;
      expect(row).toBeTruthy();

      // One row per attachment; the folder must be the company's; the e-mail must be the company's.
      expect(await refusal(db, INSERT, [A, mailA, "AAMkATT1", "again.pdf", path, sha])).toBe("23505");
      expect(await refusal(db, INSERT, [A, mailA, "AAMkATT2", "x.pdf", `${B}/x.pdf`, sha])).toBe("23514");
      expect(await refusal(db, INSERT, [A, mailB, "AAMkATT3", "x.pdf", `${A}/x.pdf`, sha])).not.toBeNull();

      // Office of A reads its own; B's office, A's workshop user and a support session read nothing.
      const select = "SELECT id FROM public.inbound_email_attachments";
      expect(await as(db, officeA, select)).toEqual({ rows: [{ id: row }] });
      expect(await as(db, officeB, select)).toEqual({ rows: [] });
      expect(await as(db, workshopA, select)).toEqual({ rows: [] });
      expect(await as(db, supportA, select)).toEqual({ rows: [] });

      // The browser role can't write at all.
      expect(await as(db, officeA, INSERT, [A, mailA, "AAMkATT9", "y.pdf", `${A}/y.pdf`, sha])).toEqual({ code: "42501" });
      expect(await as(db, officeA, "UPDATE public.inbound_email_attachments SET file_name='z.pdf' RETURNING id")).toEqual({ code: "42501" });
      expect(await as(db, officeA, "DELETE FROM public.inbound_email_attachments RETURNING id")).toEqual({ code: "42501" });

      // The bucket: private, 30 MB, its four rules.
      expect((await db.query("SELECT public, file_size_limit::int AS file_size_limit FROM storage.buckets WHERE id='inbound-email-attachments'")).rows[0]).toEqual({ public: false, file_size_limit: 31457280 });
      expect((await db.query("SELECT count(*)::int AS n FROM pg_policies WHERE schemaname='storage' AND tablename='objects' AND policyname LIKE 'inbound email attachments:%'")).rows[0].n).toBe(4);
      expect((await db.query("SELECT count(*)::int AS n FROM pg_policies WHERE schemaname='storage' AND tablename='objects' AND policyname LIKE 'inbound email attachments:%' AND permissive='RESTRICTIVE'")).rows[0].n).toBe(3);

      // Rollback twice, then apply again.
      await db.query(ROLLBACK);
      await db.query(ROLLBACK);
      expect((await db.query("SELECT to_regclass('public.inbound_email_attachments') IS NULL AS gone")).rows[0].gone).toBe(true);
      expect((await db.query("SELECT count(*)::int AS n FROM pg_policies WHERE schemaname='storage' AND tablename='objects' AND policyname LIKE 'inbound email attachments:%'")).rows[0].n).toBe(0);
      await db.query(PROPOSAL);
      expect((await db.query("SELECT count(*)::int AS n FROM public.inbound_email_attachments")).rows[0].n).toBe(0);
    } finally {
      await db.query("ROLLBACK");
    }
  });
}, 120_000);
