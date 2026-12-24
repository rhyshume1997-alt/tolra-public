/**
 * Proposal p203 (supabase/proposals/p203_unlink_inbound_email.sql): an inbox e-mail unlinked from a quote or purchase order, proved on the
 * disposable stack below PostgREST. Inputs: TEST_DATABASE_URL (isolation-checked by verifyBackendIdentity). Each test is ONE transaction that is
 * rolled back: the proposal is applied in it, synthetic companies (slug t-p203-...) are made in it, and nothing survives.
 * Proves: only the link goes; the quote, its PO number and the e-mail stay; suggestions come back; a changed link is left alone; who is
 * refused; the audit entry; rollback twice and apply again. Not proved here: the buttons, hosted grants.
 * Must not change: this file proves; it never edits the proposal or rollback to make itself pass.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { Client } from "pg";
import { expect, it } from "vitest";

import { verifyBackendIdentity, withDb } from "../support/fixtures";

const root = path.resolve(__dirname, "../..");
/** A proposal without its own BEGIN / COMMIT, to run inside the test's transaction. */
const body = (file: string) => readFileSync(path.join(root, file), "utf8").replace(/^BEGIN;$/m, "").replace(/^COMMIT;$/m, "");
const PROPOSAL = body("supabase/proposals/p203_unlink_inbound_email.sql");
const ROLLBACK = body("supabase/proposals/p203_unlink_inbound_email.rollback.sql");

type Person = { id: string; email: string; session: string };
type Outcome = { ok: true; value: Record<string, unknown> } | { ok: false; code?: string; hint?: string; message?: string };

async function person(db: Client, org: string, role: string): Promise<Person> {
  const p: Person = { id: randomUUID(), email: `p203-${role}-${randomUUID().slice(0, 8)}@example.test`, session: randomUUID() };
  await db.query("INSERT INTO auth.users(id,email) VALUES($1,$2)", [p.id, p.email]);
  await db.query("INSERT INTO public.user_profiles(id,email,full_name,role,organization_id,active,must_change_password) VALUES($1,$2,'Synthetic',$3,$4,true,false)", [p.id, p.email, role, org]);
  await db.query("INSERT INTO public.organization_members(user_id,organization_id,role,active) VALUES($1,$2,$3,true)", [p.id, org, role]);
  await db.query("INSERT INTO auth.sessions(id,user_id) VALUES($1,$2)", [p.session, p.id]);
  await db.query("INSERT INTO security_audit.session_company(session_id,user_id,organization_id) VALUES($1,$2,$3)", [p.session, p.id, org]);
  return p;
}

async function company(db: Client, label: string): Promise<string> {
  const org = randomUUID();
  await db.query("INSERT INTO public.organizations(id,name,slug,status) VALUES($1,$2,$3,'active')", [org, `p203 ${label}`, `t-p203-${label}-${org.slice(0, 8)}`]);
  return org;
}

/** One call as the person (role authenticated), inside the test's transaction; what it changes is kept, a failure is undone. */
async function as(db: Client, p: Person, sql: string, params: unknown[] = []): Promise<Outcome> {
  await db.query("SAVEPOINT p203_as");
  try {
    await db.query("SET LOCAL ROLE authenticated");
    await db.query("SELECT set_config('request.jwt.claims',$1,TRUE), set_config('request.jwt.claim.sub',$2,TRUE)",
      [JSON.stringify({ sub: p.id, role: "authenticated", aud: "authenticated", aal: "aal2", email: p.email, session_id: p.session }), p.id]);
    const r = await db.query(sql, params);
    await db.query("RESET ROLE");
    await db.query("RELEASE SAVEPOINT p203_as");
    return { ok: true, value: (r.rows[0]?.v ?? {}) as Record<string, unknown> };
  } catch (err) {
    await db.query("ROLLBACK TO SAVEPOINT p203_as");
    await db.query("RESET ROLE");
    const e = err as { code?: string; hint?: string; message?: string };
    return { ok: false, code: e.code, hint: e.hint, message: e.message };
  }
}

/** The proposal applied, one or more companies made, the test run, and everything rolled back. */
async function rolledBack(run: (db: Client) => Promise<void>) {
  await verifyBackendIdentity();
  await withDb(async (db) => {
    await db.query("BEGIN");
    try {
      await db.query(PROPOSAL);
      await run(db);
    } finally {
      await db.query("ROLLBACK");
    }
  });
}

const one = async <T extends Record<string, unknown>>(db: Client, sql: string, params: unknown[] = []) => (await db.query<T>(sql, params)).rows[0];
const quote = async (db: Client, org: string, ref: string) => (await one<{ id: string }>(db, "INSERT INTO public.quotes(organization_id,quote_ref,customer,status,total_value) VALUES($1,$2,'Acme Test Customer Ltd','draft',120) RETURNING id", [org, ref])).id;
const order = async (db: Client, org: string) => (await one<{ id: string }>(db, "INSERT INTO public.purchase_orders(organization_id,po_number,supplier) VALUES($1,'PO-P203','Steel Test Ltd') RETURNING id", [org])).id;
const email = async (db: Client, org: string) => (await one<{ id: string }>(db, "INSERT INTO public.inbound_emails(organization_id,graph_message_id,from_address,subject,received_at) VALUES($1,$2,'buyer@acme.example','PO 4471',now()) RETURNING id", [org, randomUUID()])).id;
const link = (db: Client, p: Person, mail: string, kind: string, target: string, po: string | null, how = "manual") => as(db, p, "SELECT public.link_inbound_email($1,$2,$3,$4,$5) AS v", [mail, kind, target, po, how]);
const unlink = (db: Client, p: Person, mail: string | null, kind: string | null, target: string | null) => as(db, p, "SELECT public.unlink_inbound_email($1,$2,$3) AS v", [mail, kind, target]);
const row = (db: Client, table: string, id: string) => one<Record<string, unknown>>(db, `SELECT * FROM public.${table} WHERE id=$1`, [id]);

it("p203: unlinking takes only the link off; the quote, its PO number and the rest of the e-mail stay", () => rolledBack(async (db) => {
  await db.query(PROPOSAL); // twice is the same as once
  const org = await company(db, "a");
  const office = await person(db, org, "office");
  const [q, q2, po, mail] = [await quote(db, org, "QUO-P203"), await quote(db, org, "QUO-P203-2"), await order(db, org), await email(db, org)];
  expect(await link(db, office, mail, "quote", q, "4471")).toMatchObject({ ok: true });
  const [quoteBefore, mailBefore] = [await row(db, "quotes", q), await row(db, "inbound_emails", mail)];
  expect(quoteBefore.customer_po).toBe("4471");

  // Not the link on screen any more: nothing changes, nothing is logged.
  for (const [kind, target] of [["quote", q2], ["purchase_order", q]]) expect(await unlink(db, office, mail, kind, target)).toMatchObject({ ok: true, value: { changed: false } });
  expect(await row(db, "inbound_emails", mail)).toEqual(mailBefore);

  expect(await unlink(db, office, mail, "quote", q)).toMatchObject({ ok: true, value: { changed: true, link_status: null } });
  expect(await row(db, "inbound_emails", mail)).toEqual({ ...mailBefore, linked_quote_id: null, linked_po_number: null, link_status: null });
  expect(await row(db, "quotes", q)).toEqual(quoteBefore);
  const log = (await db.query("SELECT actor_user_id,entity_table,entity_id,metadata FROM security_audit.audit_log WHERE organization_id=$1 AND action='UNLINK_INBOUND_EMAIL'", [org])).rows;
  expect(log).toHaveLength(1);
  expect(log[0]).toMatchObject({ actor_user_id: office.id, entity_table: "inbound_emails", entity_id: mail, metadata: { kind: "quote", target_id: q, target_ref: "QUO-P203", previous_link_status: "manual", previous_po_number: "4471" } });
  expect(await unlink(db, office, mail, "quote", q)).toMatchObject({ ok: true, value: { changed: false } }); // a second press

  // A supplier e-mail, and one with suggestions: it goes back to them and can be linked to the right quote.
  expect(await link(db, office, mail, "purchase_order", po, null)).toMatchObject({ ok: true });
  expect(await unlink(db, office, mail, "purchase_order", po)).toMatchObject({ ok: true, value: { changed: true } });
  expect((await row(db, "inbound_emails", mail)).linked_purchase_order_id).toBeNull();
  const admin = await person(db, org, "admin");
  for (const target of [q, q2]) expect(await link(db, admin, mail, "quote", target, null, "suggested")).toMatchObject({ ok: true });
  expect(await link(db, office, mail, "quote", q, null)).toMatchObject({ ok: true });
  expect(await unlink(db, office, mail, "quote", q)).toMatchObject({ ok: true, value: { changed: true, link_status: "suggested" } });
  expect((await row(db, "inbound_emails", mail)).link_suggestions).toHaveLength(2);
  expect(await link(db, office, mail, "quote", q2, null)).toMatchObject({ ok: true, value: { changed: true } });
}));

it("p203: workshop, viewer, another company, a hidden section, and support are refused", () => rolledBack(async (db) => {
  const [org, other] = [await company(db, "b"), await company(db, "c")];
  const admin = await person(db, org, "admin");
  const [q, mail] = [await quote(db, org, "QUO-P203"), await email(db, org)];
  expect(await link(db, admin, mail, "quote", q, null)).toMatchObject({ ok: true });
  const before = await row(db, "inbound_emails", mail);
  for (const role of ["workshop", "viewer"]) expect(await unlink(db, await person(db, org, role), mail, "quote", q)).toMatchObject({ ok: false, code: "42501" });
  expect(await unlink(db, await person(db, other, "admin"), mail, "quote", q)).toMatchObject({ ok: false, code: "P0002" });
  // How the app asks whether the function is there, and a kind it doesn't know.
  expect(await unlink(db, admin, null, null, null)).toMatchObject({ ok: false, code: "22023" });
  expect(await unlink(db, admin, mail, "invoice", q)).toMatchObject({ ok: false, code: "22023" });
  await db.query("UPDATE public.organization_members SET hidden_sections=ARRAY['quotes'] WHERE user_id=$1", [admin.id]);
  expect(await unlink(db, admin, mail, "quote", q)).toMatchObject({ ok: false, code: "42501" });
  await db.query("UPDATE public.organization_members SET hidden_sections='{}' WHERE user_id=$1", [admin.id]);
  // The database's own answer to "is this a support session" is what the function asks; stand in for it alone.
  await db.query("SAVEPOINT p203_support");
  const src = (await one<{ d: string }>(db, "SELECT pg_get_functiondef('public._session_membership'::regproc) AS d")).d;
  expect(src).toContain("u.support, u.expires_at");
  await db.query(src.replace("u.support, u.expires_at", "TRUE, u.expires_at"));
  expect(await unlink(db, admin, mail, "quote", q)).toMatchObject({ ok: false, code: "42501" });
  await db.query("ROLLBACK TO SAVEPOINT p203_support");
  expect((await one<{ a: boolean }>(db, "SELECT has_function_privilege('anon','public.unlink_inbound_email(uuid,text,uuid)','EXECUTE') AS a")).a).toBe(false);
  expect(await row(db, "inbound_emails", mail)).toEqual(before);
}));

it("p203: rollback twice drops the function and leaves linking alone; then it applies again", () => rolledBack(async (db) => {
  const there = () => one(db, "SELECT to_regprocedure('public.unlink_inbound_email(uuid,text,uuid)') IS NOT NULL AS unlink, to_regprocedure('public.link_inbound_email(uuid,text,uuid,text,text)') IS NOT NULL AS link");
  expect(await there()).toEqual({ unlink: true, link: true });
  await db.query(ROLLBACK);
  await db.query(ROLLBACK);
  expect(await there()).toEqual({ unlink: false, link: true });
  await db.query(PROPOSAL);
  expect(await there()).toEqual({ unlink: true, link: true });
}));
