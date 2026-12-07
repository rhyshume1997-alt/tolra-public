/**
 * Proposal p186 (supabase/proposals/p186_inbound_email_record_links.sql): an inbound e-mail linked to any record, proved on the disposable
 * stack below PostgREST. Inputs: TEST_DATABASE_URL (isolation-checked by verifyBackendIdentity). Everything runs inside ONE transaction that
 * is rolled back: p184 and p186 are applied in it, synthetic companies (slug t-p186-...) are made in it, and nothing survives the test.
 * Proves: switch off refuses; a person (admin, second step) links an e-mail to a job and to an NCR, once per pair; a server suggestion never
 * overwrites a person's link and becomes manual when a person links it; another company's e-mail or record is refused, by the functions and
 * by the database itself on a direct insert or update (review #774 M1); a hidden section is
 * refused; unlink removes only that company's link; the browser roles can't write the table or run the server functions; rollback twice,
 * then re-apply. Not proved here: the panel (app code), PostgREST error mapping, hosted grants.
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
const P184 = body("supabase/proposals/p184_inbox_threading.sql");
const PROPOSAL = body("supabase/proposals/p186_inbound_email_record_links.sql");
const ROLLBACK = body("supabase/proposals/p186_inbound_email_record_links.rollback.sql");

type Person = { id: string; email: string; session: string };
type Co = { org: string; admin: Person; email: string; job: string; ncr: string };

async function company(db: Client, label: string, switchOn: boolean): Promise<Co> {
  const org = randomUUID();
  const admin: Person = { id: randomUUID(), email: `p186-${label}-${org.slice(0, 8)}@example.test`, session: randomUUID() };
  await db.query("INSERT INTO public.organizations(id,name,slug,status) VALUES($1,$2,$3,'active')", [org, `p186 ${label}`, `t-p186-${label}-${org.slice(0, 8)}`]);
  await db.query("INSERT INTO auth.users(id,email) VALUES($1,$2)", [admin.id, admin.email]);
  await db.query("INSERT INTO public.user_profiles(id,email,full_name,role,organization_id,active,must_change_password) VALUES($1,$2,'Synthetic','admin',$3,true,false)", [admin.id, admin.email, org]);
  await db.query("INSERT INTO public.organization_members(user_id,organization_id,role,active) VALUES($1,$2,'admin',true)", [admin.id, org]);
  await db.query("INSERT INTO auth.sessions(id,user_id) VALUES($1,$2)", [admin.session, admin.id]);
  await db.query("INSERT INTO security_audit.session_company(session_id,user_id,organization_id) VALUES($1,$2,$3)", [admin.session, admin.id, org]);
  await db.query("INSERT INTO public.organization_settings(organization_id,hidden_nav) VALUES($1,$2) ON CONFLICT (organization_id) DO UPDATE SET hidden_nav = EXCLUDED.hidden_nav",
    [org, switchOn ? ["inbox-flow:on"] : []]);
  const email = (await db.query<{ id: string }>(
    "INSERT INTO public.inbound_emails(organization_id,graph_message_id,from_address,subject,received_at) VALUES($1,$2,'buyer@acme.example','Parts out of tolerance',now()) RETURNING id",
    [org, randomUUID()])).rows[0].id;
  const job = (await db.query<{ id: string }>("INSERT INTO public.jobs(organization_id,job_no,customer) VALUES($1,'JOB-P186','Acme Test Customer Ltd') RETURNING id", [org])).rows[0].id;
  const ncr = (await db.query<{ id: string }>(
    "INSERT INTO public.job_rework(organization_id,job_id,reason,instructions,affects_all) VALUES($1,$2,'Bore out of tolerance','Re-bore',true) RETURNING id", [org, job])).rows[0].id;
  return { org, admin, email, job, ncr };
}

type Outcome = { ok: true; value: Record<string, unknown> } | { ok: false; code?: string; hint?: string };

/** One call as the person (role authenticated, second step), inside the test's transaction; any change it makes is kept, a failure is undone. */
async function as(db: Client, p: Person, sql: string, params: unknown[] = []): Promise<Outcome> {
  await db.query("SAVEPOINT p186_as");
  try {
    await db.query("SET LOCAL ROLE authenticated");
    await db.query("SELECT set_config('request.jwt.claims',$1,TRUE), set_config('request.jwt.claim.sub',$2,TRUE)",
      [JSON.stringify({ sub: p.id, role: "authenticated", aud: "authenticated", aal: "aal2", email: p.email, session_id: p.session }), p.id]);
    const r = await db.query(sql, params);
    await db.query("RESET ROLE");
    await db.query("RELEASE SAVEPOINT p186_as");
    return { ok: true, value: (r.rows[0]?.v ?? {}) as Record<string, unknown> };
  } catch (err) {
    await db.query("ROLLBACK TO SAVEPOINT p186_as");
    await db.query("RESET ROLE");
    const e = err as { code?: string; hint?: string };
    return { ok: false, code: e.code, hint: e.hint };
  }
}

const link = (db: Client, co: Co, email: string, type: string, record: string) =>
  as(db, co.admin, "SELECT public.link_inbound_email_record($1,$2,$3) AS v", [email, type, record]);

it("p186: e-mail links to any record, the switch, suggestions, isolation and the rollback", async () => {
  await verifyBackendIdentity();
  await withDb(async (db) => {
    await db.query("BEGIN");
    try {
      await db.query(P184);
      await db.query(PROPOSAL);
      await db.query(PROPOSAL); // idempotent
      const A = await company(db, "a", true);
      const B = await company(db, "b", true);
      const OFF = await company(db, "off", false);
      const links = async (co: Co) => (await db.query("SELECT record_type, record_id, link_status FROM public.inbound_email_record_links WHERE organization_id=$1 ORDER BY record_type", [co.org])).rows;

      // Switch off: refused, nothing stored.
      expect(await link(db, OFF, OFF.email, "job", OFF.job)).toMatchObject({ ok: false, code: "42501", hint: "switch_off" });
      expect(await links(OFF)).toEqual([]);

      // A person links the complaint to the job and to its NCR; linking twice keeps one row.
      expect(await link(db, A, A.email, "job", A.job)).toMatchObject({ ok: true, value: { link_status: "manual" } });
      expect(await link(db, A, A.email, "ncr", A.ncr)).toMatchObject({ ok: true });
      expect(await link(db, A, A.email, "job", A.job)).toMatchObject({ ok: true });
      expect(await links(A)).toEqual([{ record_type: "job", record_id: A.job, link_status: "manual" }, { record_type: "ncr", record_id: A.ncr, link_status: "manual" }]);
      expect((await db.query("SELECT count(*)::int AS n FROM security_audit.audit_log WHERE organization_id=$1 AND action='LINK_INBOUND_EMAIL_RECORD'", [A.org])).rows[0].n).toBe(3);

      // Unknown record type, another company's record or e-mail: refused.
      expect(await link(db, A, A.email, "machine", A.job)).toMatchObject({ ok: false, code: "22023" });
      expect(await link(db, A, A.email, "job", B.job)).toMatchObject({ ok: false, code: "P0002" });
      expect(await link(db, A, B.email, "job", A.job)).toMatchObject({ ok: false, code: "P0002" });
      expect(await link(db, A, A.email, "ncr", A.job)).toMatchObject({ ok: false, code: "P0002" }); // a job id is not an NCR

      // A hidden section is refused.
      await db.query("UPDATE public.organization_members SET hidden_sections = ARRAY['suppliers'] WHERE user_id=$1", [A.admin.id]);
      const supplier = (await db.query<{ id: string }>("INSERT INTO public.suppliers(organization_id,name) VALUES($1,'Steel Test Ltd') RETURNING id", [A.org])).rows[0].id;
      expect(await link(db, A, A.email, "supplier", supplier)).toMatchObject({ ok: false, code: "42501" });
      await db.query("UPDATE public.organization_members SET hidden_sections = '{}' WHERE user_id=$1", [A.admin.id]);

      // The server's suggestion: never overwrites a person's link; becomes manual when a person links it.
      const customer = (await db.query<{ id: string }>("INSERT INTO public.customers(organization_id,name,email) VALUES($1,'Acme Test Customer Ltd','buyer@acme.example') RETURNING id", [A.org])).rows[0].id;
      expect((await db.query("SELECT public.suggest_inbound_email_record($1,$2,'job',$3) AS r", [A.org, A.email, A.job])).rows[0].r).toMatchObject({ inserted: false });
      expect((await db.query("SELECT public.suggest_inbound_email_record($1,$2,'customer',$3) AS r", [A.org, A.email, customer])).rows[0].r).toMatchObject({ inserted: true });
      expect((await links(A)).find((l) => l.record_type === "job")?.link_status).toBe("manual");
      expect((await links(A)).find((l) => l.record_type === "customer")?.link_status).toBe("suggested");
      expect(await link(db, A, A.email, "customer", customer)).toMatchObject({ ok: true });
      expect((await links(A)).find((l) => l.record_type === "customer")?.link_status).toBe("manual");
      // A suggestion across companies is refused; a link can't point at another company's e-mail even by a direct insert.
      await db.query("SAVEPOINT p186_x");
      await expect(db.query("SELECT public.suggest_inbound_email_record($1,$2,'job',$3)", [A.org, A.email, B.job])).rejects.toMatchObject({ code: "P0002" });
      await db.query("ROLLBACK TO SAVEPOINT p186_x");
      await expect(db.query("INSERT INTO public.inbound_email_record_links(organization_id,inbound_email_id,record_type,record_id) VALUES($1,$2,'job',$3)", [A.org, B.email, A.job])).rejects.toBeTruthy();
      await db.query("ROLLBACK TO SAVEPOINT p186_x");
      // ... nor at another company's RECORD (review #774 M1): the database itself refuses, whoever writes the row, for every record type.
      const insertLink = "INSERT INTO public.inbound_email_record_links(organization_id,inbound_email_id,record_type,record_id) VALUES($1,$2,$3,$4)";
      for (const [type, foreign] of [["job", B.job], ["ncr", B.ncr], ["job", randomUUID()]] as const) {
        await expect(db.query(insertLink, [A.org, A.email, type, foreign]), type).rejects.toMatchObject({ code: "23503", hint: "cross_org_record" });
        await db.query("ROLLBACK TO SAVEPOINT p186_x");
      }
      // A record id of the wrong type (a job id stored as an NCR) is refused too.
      await expect(db.query(insertLink, [A.org, A.email, "ncr", A.job])).rejects.toMatchObject({ code: "23503" });
      await db.query("ROLLBACK TO SAVEPOINT p186_x");
      // Repointing an existing link at another company's record is refused; a same-company direct insert is allowed.
      const job2 = (await db.query<{ id: string }>("INSERT INTO public.jobs(organization_id,job_no,customer) VALUES($1,'JOB-P186-2','Acme Test Customer Ltd') RETURNING id", [A.org])).rows[0].id;
      expect((await db.query(insertLink + " RETURNING id", [A.org, A.email, "job", job2])).rows).toHaveLength(1);
      await db.query("ROLLBACK TO SAVEPOINT p186_x");
      const linkRow = (await db.query<{ id: string }>("SELECT id FROM public.inbound_email_record_links WHERE organization_id=$1 AND record_type='job'", [A.org])).rows[0].id;
      await expect(db.query("UPDATE public.inbound_email_record_links SET record_id=$2 WHERE id=$1", [linkRow, B.job])).rejects.toMatchObject({ code: "23503", hint: "cross_org_record" });
      await db.query("ROLLBACK TO SAVEPOINT p186_x");
      expect((await db.query("SELECT record_id FROM public.inbound_email_record_links WHERE id=$1", [linkRow])).rows[0].record_id).toBe(A.job);

      // Unlink: only this company's link.
      const jobLink = (await db.query<{ id: string }>("SELECT id FROM public.inbound_email_record_links WHERE organization_id=$1 AND record_type='job'", [A.org])).rows[0].id;
      expect(await as(db, B.admin, "SELECT public.unlink_inbound_email_record($1) AS v", [jobLink])).toMatchObject({ ok: false, code: "P0002" });
      expect(await as(db, A.admin, "SELECT public.unlink_inbound_email_record($1) AS v", [jobLink])).toMatchObject({ ok: true, value: { removed: true } });
      expect((await links(A)).map((l) => l.record_type)).toEqual(["customer", "ncr"]);

      // Reading: a person sees only their own company's links.
      const count = async (p: Person) => {
        const r = await as(db, p, "SELECT json_build_object('n', count(*)::int, 'other', count(*) FILTER (WHERE organization_id <> $1)::int) AS v FROM public.inbound_email_record_links",
          [p === A.admin ? A.org : B.org]);
        return r.ok ? r.value : r;
      };
      expect(await count(A.admin)).toEqual({ n: 2, other: 0 });
      expect(await count(B.admin)).toEqual({ n: 0, other: 0 });

      // Browser roles: no direct writes, no server functions.
      for (const priv of ["INSERT", "UPDATE", "DELETE"]) {
        expect((await db.query("SELECT has_table_privilege('authenticated','public.inbound_email_record_links',$1) AS a", [priv])).rows[0].a).toBe(false);
      }
      for (const fn of ["public.suggest_inbound_email_record(uuid,uuid,text,uuid)", "public.inbound_email_record_exists(uuid,text,uuid)"]) {
        expect((await db.query("SELECT has_function_privilege('authenticated',$1,'EXECUTE') AS a, has_function_privilege('anon',$1,'EXECUTE') AS b", [fn])).rows[0]).toEqual({ a: false, b: false });
      }
      expect((await db.query("SELECT has_function_privilege('anon','public.link_inbound_email_record(uuid,text,uuid)','EXECUTE') AS a")).rows[0].a).toBe(false);

      // Rollback twice: everything p186 added is gone, p184 stays; then re-apply.
      await db.query(ROLLBACK);
      await db.query(ROLLBACK);
      expect((await db.query("SELECT to_regclass('public.inbound_email_record_links') IS NULL AS gone, to_regprocedure('public.sort_inbound_email(uuid,text)') IS NOT NULL AS p184")).rows[0])
        .toEqual({ gone: true, p184: true });
      await db.query(PROPOSAL);
      expect(await link(db, A, A.email, "ncr", A.ncr)).toMatchObject({ ok: true });
    } finally {
      await db.query("ROLLBACK");
    }
  });
}, 120_000);
