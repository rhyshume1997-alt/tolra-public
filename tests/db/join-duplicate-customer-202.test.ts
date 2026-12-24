/**
 * Proposal p202 (supabase/proposals/p202_join_duplicate_customer.sql): two saved customers of one name joined, proved on the disposable stack
 * below PostgREST. Inputs: TEST_DATABASE_URL (isolation-checked by verifyBackendIdentity). Each test is ONE transaction that is rolled back:
 * the proposal is applied in it, synthetic companies (slug t-p202-...) are made in it, and nothing survives.
 * Proves: what moves, what is filled, the pause, the rename and archive, the audit entry; that no later e-mail can find a record that was joined away; that documents and their figures don't change; who is
 * refused; the refusals that change nothing; that a rename by hand is still refused; statements' and the job delivery note's blocker is gone;
 * apply twice, rollback twice, apply again. Not proved here: the page and its dialog, hosted grants, two people joining at the same moment.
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
const PROPOSAL = body("supabase/proposals/p202_join_duplicate_customer.sql");
const ROLLBACK = body("supabase/proposals/p202_join_duplicate_customer.rollback.sql");
const NAME = "Acme Test Customer Ltd";
const REASON = "Typed in twice";

type Person = { id: string; email: string; session: string };
type Outcome = { ok: true; value: Record<string, unknown> } | { ok: false; code?: string; hint?: string; message?: string };

async function person(db: Client, org: string, role: string): Promise<Person> {
  const p: Person = { id: randomUUID(), email: `p202-${role}-${randomUUID().slice(0, 8)}@example.test`, session: randomUUID() };
  await db.query("INSERT INTO auth.users(id,email) VALUES($1,$2)", [p.id, p.email]);
  await db.query("INSERT INTO public.user_profiles(id,email,full_name,role,organization_id,active,must_change_password) VALUES($1,$2,'Synthetic',$3,$4,true,false)", [p.id, p.email, role, org]);
  await db.query("INSERT INTO public.organization_members(user_id,organization_id,role,active) VALUES($1,$2,$3,true)", [p.id, org, role]);
  await db.query("INSERT INTO auth.sessions(id,user_id) VALUES($1,$2)", [p.session, p.id]);
  await db.query("INSERT INTO security_audit.session_company(session_id,user_id,organization_id) VALUES($1,$2,$3)", [p.session, p.id, org]);
  return p;
}

async function company(db: Client, label: string): Promise<string> {
  const org = randomUUID();
  await db.query("INSERT INTO public.organizations(id,name,slug,status) VALUES($1,$2,$3,'active')", [org, `p202 ${label}`, `t-p202-${label}-${org.slice(0, 8)}`]);
  return org;
}

/** One call as the person (role authenticated), inside the test's transaction; what it changes is kept, a failure is undone. */
async function as(db: Client, p: Person, sql: string, params: unknown[] = []): Promise<Outcome> {
  await db.query("SAVEPOINT p202_as");
  try {
    await db.query("SET LOCAL ROLE authenticated");
    await db.query("SELECT set_config('request.jwt.claims',$1,TRUE), set_config('request.jwt.claim.sub',$2,TRUE)",
      [JSON.stringify({ sub: p.id, role: "authenticated", aud: "authenticated", aal: "aal2", email: p.email, session_id: p.session }), p.id]);
    const r = await db.query(sql, params);
    await db.query("RESET ROLE");
    await db.query("RELEASE SAVEPOINT p202_as");
    return { ok: true, value: (r.rows[0]?.v ?? {}) as Record<string, unknown> };
  } catch (err) {
    await db.query("ROLLBACK TO SAVEPOINT p202_as");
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

const customer = async (db: Client, org: string, fields: Record<string, unknown> = {}) => {
  const row = { organization_id: org, name: NAME, ...fields };
  const keys = Object.keys(row);
  return (await db.query<{ id: string }>(`INSERT INTO public.customers(${keys.join(",")}) VALUES(${keys.map((_, i) => `$${i + 1}`).join(",")}) RETURNING id`, Object.values(row))).rows[0].id;
};
const one = async <T extends Record<string, unknown>>(db: Client, sql: string, params: unknown[] = []) => (await db.query<T>(sql, params)).rows[0];
const join = (db: Client, p: Person, keep: string | null, duplicate: string | null, reason: string | null = REASON) =>
  as(db, p, "SELECT public.join_duplicate_customer($1,$2,$3) AS v", [keep, duplicate, reason]);
let seq = 0;
const note = async (db: Client, org: string, customerId: string, status: string) => (await db.query<{ id: string }>(
  "INSERT INTO public.delivery_notes(organization_id,dn_number,customer,customer_id,status) VALUES($1,$2,$3,$4,$5) RETURNING id",
  [org, `DN-P202-${(seq += 1)}`, NAME, customerId, status])).rows[0].id;
/** Every customer row and what points at one, to show that a refusal changed nothing. */
const everything = async (db: Client, org: string) => (await one<{ s: string }>(db, `SELECT jsonb_build_array(
  (SELECT jsonb_agg(to_jsonb(c) ORDER BY c.id) FROM public.customers c WHERE c.organization_id=$1),
  (SELECT jsonb_agg(to_jsonb(d) ORDER BY d.id) FROM public.delivery_notes d WHERE d.organization_id=$1),
  (SELECT jsonb_agg(to_jsonb(o) ORDER BY o.id) FROM public.sales_orders o WHERE o.organization_id=$1),
  (SELECT jsonb_agg(to_jsonb(p) ORDER BY p.id) FROM public.chase_pauses p WHERE p.organization_id=$1),
  (SELECT jsonb_agg(to_jsonb(a) ORDER BY a.record_id) FROM public.record_archive_state a WHERE a.organization_id=$1),
  (SELECT count(*) FROM security_audit.audit_log l WHERE l.organization_id=$1 AND l.action='JOIN_CUSTOMERS'))::text AS s`, [org])).s;

it("p202: the join moves the links, fills blanks, renames and archives the other record, and leaves the documents alone", () => rolledBack(async (db) => {
  await db.query(PROPOSAL); // twice is the same as once
  const org = await company(db, "a");
  const admin = await person(db, org, "admin");
  const keep = await customer(db, org, { email: "buyer@acme.example", phone: "  " });
  const dup = await customer(db, org, { name: ` ${NAME.toUpperCase()} `, email: "other@acme.example", phone: "01224 000000", contact_name: "Sam", mobile: "07000 000000", address: "1 Test Road", notes: "Gate 2", traceable_default: true });
  const quote = (await one<{ id: string }>(db, "INSERT INTO public.quotes(organization_id,quote_ref,customer,status,total_value) VALUES($1,'QUO-P202',$2,'draft',120) RETURNING id", [org, NAME])).id;
  const invoice = (await one<{ id: string }>(db, "INSERT INTO public.invoices(organization_id,customer) VALUES($1,$2) RETURNING id", [org, NAME])).id;
  const job = (await one<{ id: string }>(db, "INSERT INTO public.jobs(organization_id,job_no,customer) VALUES($1,'JOB-P202',$2) RETURNING id", [org, NAME])).id;
  const order = (await one<{ id: string }>(db, "INSERT INTO public.sales_orders(organization_id,so_number,customer,customer_id,status) VALUES($1,'SO-P202',$2,$3,'open') RETURNING id", [org, NAME, dup])).id;
  const unsent = await note(db, org, dup, "pending");
  const sent = await note(db, org, keep, "signed");
  await db.query("INSERT INTO public.chase_pauses(organization_id,customer_id,reason,paused_until) VALUES($1,$2,'In talks',NULL)", [org, dup]);
  const documents = () => one(db, `SELECT (SELECT jsonb_agg(to_jsonb(q)) FROM public.quotes q WHERE q.organization_id=$1) q, (SELECT jsonb_agg(to_jsonb(i)) FROM public.invoices i WHERE i.organization_id=$1) i,
    (SELECT jsonb_agg(to_jsonb(j)) FROM public.jobs j WHERE j.organization_id=$1) j, (SELECT to_jsonb(d) FROM public.delivery_notes d WHERE d.id=$2) d`, [org, sent]);
  const before = await documents();
  // The blocker a statement and a job's delivery note meet: exactly one record must have the name.
  const named = async () => (await one<{ n: number }>(db, "SELECT count(*)::int AS n FROM public.customers WHERE organization_id=$1 AND lower(btrim(name))=lower($2)", [org, NAME])).n;
  expect(await named()).toBe(2);
  // By hand it can't be done, before and after the join (the guard is as strict as it was).
  expect(await as(db, admin, "UPDATE public.customers SET name='Something Else' WHERE id=$1", [dup])).toMatchObject({ ok: false, code: "22023", hint: "customer_in_use" });

  expect(await join(db, admin, keep, dup)).toMatchObject({ ok: true, value: { kept: keep, renamed_to: `${NAME.toUpperCase()} (joined)`, sales_orders: 1, delivery_notes: 1 } });
  expect(await named()).toBe(1);
  expect(await documents()).toEqual(before);
  expect((await one(db, "SELECT customer_id FROM public.sales_orders WHERE id=$1", [order])).customer_id).toBe(keep);
  expect((await one(db, "SELECT customer_id FROM public.delivery_notes WHERE id=$1", [unsent])).customer_id).toBe(keep);
  expect(await one(db, "SELECT name,email,phone,contact_name,mobile,address,notes,traceable_default FROM public.customers WHERE id=$1", [keep]))
    .toEqual({ name: NAME, email: "buyer@acme.example", phone: "01224 000000", contact_name: "Sam", mobile: "07000 000000", address: "1 Test Road", notes: "Gate 2", traceable_default: true });
  expect((await db.query("SELECT record_id,state FROM public.record_archive_state WHERE organization_id=$1", [org])).rows).toEqual([{ record_id: dup, state: "archived" }]);
  expect((await db.query("SELECT customer_id,reason,paused_until FROM public.chase_pauses WHERE organization_id=$1", [org])).rows).toEqual([{ customer_id: keep, reason: "In talks", paused_until: null }]);
  const log = await one<{ actor_user_id: string; entity_id: string; metadata: Record<string, unknown> }>(db, "SELECT actor_user_id,entity_id,metadata FROM security_audit.audit_log WHERE organization_id=$1 AND action='JOIN_CUSTOMERS'", [org]);
  expect(log).toMatchObject({ actor_user_id: admin.id, entity_id: keep, metadata: { duplicate_id: dup, reason: REASON, renamed_to: `${NAME.toUpperCase()} (joined)`, sales_orders: 1, delivery_notes: 1, pause_carried: true } });

  // A third record of the name, and the guard still refusing by hand (the way past it closed with the join).
  const third = await customer(db, org);
  expect(await join(db, admin, keep, third)).toMatchObject({ ok: true, value: { renamed_to: `${NAME} (joined 2)` } });
  expect(await as(db, admin, "UPDATE public.customers SET name='Something Else' WHERE id=$1", [keep])).toMatchObject({ ok: false, hint: "customer_in_use" });
  expect(await as(db, admin, "DELETE FROM public.customers WHERE id=$1", [keep])).toMatchObject({ ok: false, hint: "customer_in_use" });
  // The joined records can't be joined again, nor one record to itself.
  expect(await join(db, admin, keep, dup)).toMatchObject({ ok: false, code: "22023", hint: "join_names_differ" });
  expect([quote, invoice, job].every(Boolean)).toBe(true);
}));

it("p202: a pause on both keeps the later end; e-mail links, complaints and markup move when their tables are there", () => rolledBack(async (db) => {
  const org = await company(db, "b");
  const admin = await person(db, org, "admin");
  const pauseAfter = async (kept: string | null, other: string | null) => {
    const [keep, dup] = [await customer(db, org), await customer(db, org)];
    await db.query("INSERT INTO public.chase_pauses(organization_id,customer_id,reason,paused_until) VALUES($1,$2,'kept',$3),($1,$4,'other',$5)", [org, keep, kept, dup, other]);
    expect(await join(db, admin, keep, dup)).toMatchObject({ ok: true });
    const rows = (await db.query("SELECT reason, paused_until::text AS until FROM public.chase_pauses WHERE customer_id IN ($1,$2)", [keep, dup])).rows;
    await db.query("UPDATE public.customers SET name=name||' '||id WHERE organization_id=$1", [org]); // out of the way of the next pair
    return rows;
  };
  expect(await pauseAfter("2030-01-01", "2031-01-01")).toEqual([{ reason: "other", until: "2031-01-01" }]);
  expect(await pauseAfter("2031-01-01", "2030-01-01")).toEqual([{ reason: "kept", until: "2031-01-01" }]);
  expect(await pauseAfter(null, "2031-01-01")).toEqual([{ reason: "kept", until: null }]);
  expect(await pauseAfter("2031-01-01", null)).toEqual([{ reason: "other", until: null }]);

  const [keep, dup] = [await customer(db, org), await customer(db, org)];
  const has = async (table: string) => (await one<{ y: boolean }>(db, "SELECT to_regclass('public.'||$1) IS NOT NULL AS y", [table])).y;
  const mails: string[] = [];
  for (let i = 0; i < 3; i += 1) mails.push((await one<{ id: string }>(db, "INSERT INTO public.inbound_emails(organization_id,graph_message_id,received_at) VALUES($1,$2,now()) RETURNING id", [org, randomUUID()])).id);
  const matched = (await one<{ n: number }>(db, "SELECT count(*)::int AS n FROM information_schema.columns WHERE table_schema='public' AND table_name='inbound_emails' AND column_name='matched_customer_id'")).n === 1;
  if (matched) await db.query("UPDATE public.inbound_emails SET matched_customer_id=$2 WHERE id=$1", [mails[0], dup]);
  // The proposals that hold these may not be on the stack: a table with the same columns stands in for the one test transaction.
  if (!(await has("inbound_email_record_links"))) await db.query("CREATE TABLE public.inbound_email_record_links (id uuid DEFAULT gen_random_uuid(), organization_id uuid, inbound_email_id uuid, record_type text, record_id uuid, link_status text, UNIQUE (inbound_email_id, record_type, record_id))");
  if (!(await has("customer_markup_rates"))) await db.query("CREATE TABLE public.customer_markup_rates (customer_id uuid PRIMARY KEY, organization_id uuid, markup_pct numeric)");
  const link = (mail: string, record: string, status: string) => db.query("INSERT INTO public.inbound_email_record_links(organization_id,inbound_email_id,record_type,record_id,link_status) VALUES($1,$2,'customer',$3,$4)", [org, mail, record, status]);
  await link(mails[0], dup, "manual"); await link(mails[0], keep, "suggested");
  await link(mails[1], dup, "suggested"); await link(mails[1], keep, "manual");
  await link(mails[2], dup, "manual");
  await db.query("INSERT INTO public.customer_markup_rates(customer_id,organization_id,markup_pct) VALUES($1,$2,25)", [dup, org]);
  const complaints = await has("complaints");
  if (complaints) {
    const columns = "organization_id,customer_id,description,request_id,kind";
    const kind = (await one<{ k: string }>(db, "SELECT (regexp_match(pg_get_constraintdef(oid), $$'([a-z_]+)'::text$$))[1] AS k FROM pg_constraint WHERE conrelid='public.complaints'::regclass AND contype='c' AND pg_get_constraintdef(oid) LIKE '%kind = ANY%'")).k;
    await db.query(`INSERT INTO public.complaints(${columns}) VALUES($1,$2,'Synthetic complaint',$3,$4)`, [org, dup, randomUUID(), kind]);
  }
  expect(await join(db, admin, keep, dup)).toMatchObject({ ok: true, value: { emails: matched ? 1 : 0, complaints: complaints ? 1 : 0 } });
  if (matched) expect((await one(db, "SELECT matched_customer_id AS m FROM public.inbound_emails WHERE id=$1", [mails[0]])).m).toBe(keep);
  const links = (await db.query("SELECT inbound_email_id AS mail, record_id AS record, link_status AS status FROM public.inbound_email_record_links WHERE organization_id=$1", [org])).rows;
  expect(links).toHaveLength(3);
  expect(links).toEqual(expect.arrayContaining(mails.map((mail) => ({ mail, record: keep, status: "manual" }))));
  expect((await db.query("SELECT customer_id FROM public.customer_markup_rates WHERE organization_id=$1", [org])).rows).toEqual([{ customer_id: keep }]);
  if (complaints) expect((await one(db, "SELECT customer_id FROM public.complaints WHERE organization_id=$1", [org])).customer_id).toBe(keep);
}));

it("p202: a join always takes the e-mail address off the other record, so no later e-mail finds a (joined) one", () => rolledBack(async (db) => {
  const org = await company(db, "e");
  const admin = await person(db, org, "admin");
  // How the inbox (p184) finds the customer: the one record with the sender's address, whether or not it is archived; none or two = no match.
  const found = async (address: string) => (await one<{ id: string }>(db,
    "SELECT min(c.id::text) AS id FROM public.customers c WHERE c.organization_id=$1 AND lower(btrim(c.email))=lower(btrim($2)) HAVING count(*)=1", [org, address]))?.id ?? null;
  const email = async (id: string) => (await one<{ email: string | null }>(db, "SELECT email FROM public.customers WHERE id=$1", [id])).email;
  const cases = [
    { kept: null, other: "one@acme.example", keptAfter: "one@acme.example", otherAfter: null, cleared: "one@acme.example" }, // carried over
    { kept: "  ", other: " Two@Acme.example ", keptAfter: " Two@Acme.example ", otherAfter: null, cleared: " Two@Acme.example " },
    { kept: "three@acme.example", other: " THREE@acme.example ", keptAfter: "three@acme.example", otherAfter: null, cleared: " THREE@acme.example " }, // the same on both
    { kept: "four@acme.example", other: "five@acme.example", keptAfter: "four@acme.example", otherAfter: null, cleared: "five@acme.example" }, // different: comes off, and finds nobody
    { kept: "seven@acme.example", other: "  ", keptAfter: "seven@acme.example", otherAfter: null, cleared: null }, // blank: nothing to keep
    { kept: "six@acme.example", other: null, keptAfter: "six@acme.example", otherAfter: null, cleared: null },
  ];
  for (const [i, c] of cases.entries()) {
    const name = `${NAME} ${i}`;
    const [keep, dup] = [await customer(db, org, { name, email: c.kept }), await customer(db, org, { name, email: c.other })];
    expect(await join(db, admin, keep, dup)).toMatchObject({ ok: true });
    expect([await email(keep), await email(dup)], name).toEqual([c.keptAfter, c.otherAfter]);
    expect(await found(c.keptAfter), name).toBe(keep);
    // An e-mail from the other record's old address: the kept record if it is there now, else nobody. Never the record joined away.
    if (c.other?.trim()) expect(await found(c.other), name).toBe(c.other.trim().toLowerCase() === c.keptAfter.trim().toLowerCase() ? keep : null);
    // Kept in the history as it was typed, so it can be put back.
    expect((await one<{ m: Record<string, unknown> }>(db, "SELECT metadata AS m FROM security_audit.audit_log WHERE organization_id=$1 AND action='JOIN_CUSTOMERS' AND entity_id=$2", [org, keep])).m).toMatchObject({ email_cleared: c.cleared });
  }
  expect(await one(db, "SELECT count(*)::int AS joined, count(email)::int AS with_email FROM public.customers WHERE organization_id=$1 AND name LIKE '%(joined%'", [org])).toEqual({ joined: cases.length, with_email: 0 });
  // Rolling the proposal back leaves joined records as they are: no address goes back on one.
  await db.query(ROLLBACK);
  expect((await one<{ n: number }>(db, "SELECT count(email)::int AS n FROM public.customers WHERE organization_id=$1 AND name LIKE '%(joined%'", [org])).n).toBe(0);
}));

it("p202: refusals change nothing: who, the reason, another company, the names, an archived keeper, sent notes, the portal", () => rolledBack(async (db) => {
  const [org, other] = [await company(db, "c"), await company(db, "d")];
  const admin = await person(db, org, "admin");
  const [keep, dup] = [await customer(db, org), await customer(db, org)];
  const theirs = await customer(db, other);
  const different = await customer(db, org, { name: "Acme Test Customer Limited" });
  const refused = async (call: Promise<Outcome>, expected: Record<string, unknown>) => {
    const outcome = await call;
    expect(outcome).toMatchObject({ ok: false, ...expected });
  };
  const start = await everything(db, org);
  for (const role of ["office", "workshop", "viewer"]) await refused(join(db, await person(db, org, role), keep, dup), { code: "42501" });
  await refused(join(db, await person(db, other, "admin"), keep, dup), { code: "P0002" });
  await refused(join(db, admin, keep, theirs), { code: "P0002" });
  await refused(join(db, admin, theirs, dup), { code: "P0002" });
  await refused(join(db, admin, keep, keep), { code: "22023" });
  // How the app asks whether the function is there: refused before anything is read.
  await refused(join(db, admin, null, null, null), { code: "22023" });
  for (const reason of ["", "  a ", "x".repeat(301)]) await refused(join(db, admin, keep, dup, reason), { code: "22023" });
  await refused(join(db, admin, keep, different), { code: "22023", hint: "join_names_differ", message: "Only two records with the same name can be joined." });
  // A hidden section, and a support session (the platform owner let in).
  await db.query("UPDATE public.organization_members SET hidden_sections=ARRAY['customers'] WHERE user_id=$1", [admin.id]);
  await refused(join(db, admin, keep, dup), { code: "42501" });
  await db.query("UPDATE public.organization_members SET hidden_sections='{}' WHERE user_id=$1", [admin.id]);
  expect((await one<{ a: boolean }>(db, "SELECT has_function_privilege('anon','public.join_duplicate_customer(uuid,uuid,text)','EXECUTE') AS a")).a).toBe(false);

  await db.query("INSERT INTO public.record_archive_state(organization_id,record_table,record_id,state) VALUES($1,'customers',$2,'archived')", [org, keep]);
  await refused(join(db, admin, keep, dup), { hint: "join_keep_archived" });
  await db.query("DELETE FROM public.record_archive_state WHERE record_id=$1", [keep]);
  expect(await everything(db, org)).toBe(start);

  const sentNote = await note(db, org, dup, "despatched");
  await refused(join(db, admin, keep, dup), { hint: "join_sent_notes", message: "The other record is on delivery notes already sent, which can't be changed. Keep that record instead." });
  const keptNote = await note(db, org, keep, "signed");
  await refused(join(db, admin, keep, dup), { hint: "join_sent_notes", message: "Both records are on delivery notes already sent, so they can't be joined." });
  await db.query("DELETE FROM public.delivery_notes WHERE id=$1", [keptNote]);

  if ((await one<{ y: boolean }>(db, "SELECT to_regclass('public.customer_portal_contacts') IS NOT NULL AS y")).y) {
    await db.query("SAVEPOINT p202_portal"); // a contact is never deleted
    await db.query(`INSERT INTO public.customer_portal_contacts(organization_id,customer_id,email,display_name,permissions,invited_by,invite_reason) VALUES($1,$2,'portal@acme.example','Sam',ARRAY['quotes'],$3,'Asked for it')`, [org, keep, admin.id]);
    await refused(join(db, admin, dup, keep), { hint: "join_portal" });
    await db.query("ROLLBACK TO SAVEPOINT p202_portal");
  }
  // The other way round works, and the sent note keeps its record.
  expect(await join(db, admin, dup, keep)).toMatchObject({ ok: true });
  expect((await one(db, "SELECT customer_id FROM public.delivery_notes WHERE id=$1", [sentNote])).customer_id).toBe(dup);
}));

it("p202: a support session is refused", () => rolledBack(async (db) => {
  const org = await company(db, "s");
  const owner = await person(db, org, "admin");
  const [keep, dup] = [await customer(db, org), await customer(db, org)];
  await db.query("SAVEPOINT p202_support");
  // The database's own answer to "is this a support session" is what the join asks; stand in for it alone.
  const src = (await one<{ d: string }>(db, "SELECT pg_get_functiondef('public._session_membership'::regproc) AS d")).d;
  expect(src).toContain("u.support, u.expires_at");
  await db.query(src.replace("u.support, u.expires_at", "TRUE, u.expires_at"));
  expect(await join(db, owner, keep, dup)).toMatchObject({ ok: false, code: "42501" });
  await db.query("ROLLBACK TO SAVEPOINT p202_support");
}));

it("p202: rollback twice puts the guard back and drops the join; then it applies again; a changed guard is refused", () => rolledBack(async (db) => {
  const guard = async () => (await one<{ h: string }>(db, "SELECT md5(regexp_replace(prosrc,'\\s','','g')) AS h FROM pg_proc WHERE oid='public.customers_in_use_guard()'::regprocedure")).h;
  const gone = async () => (await one<{ g: boolean }>(db, "SELECT to_regprocedure('public.join_duplicate_customer(uuid,uuid,text)') IS NULL AS g")).g;
  const applied = await guard();
  await db.query(ROLLBACK);
  await db.query(ROLLBACK);
  expect(await gone()).toBe(true);
  expect(await guard()).toBe("f0eacba59c9e666f82083ff030cc966c");
  await db.query(PROPOSAL);
  expect(await guard()).toBe(applied);
  expect(await gone()).toBe(false);
  await db.query("CREATE OR REPLACE FUNCTION public.customers_in_use_guard() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RETURN NEW; END'");
  await db.query("SAVEPOINT p202_changed");
  await expect(db.query(PROPOSAL)).rejects.toThrow("compare it first");
  await db.query("ROLLBACK TO SAVEPOINT p202_changed");
  await expect(db.query(ROLLBACK)).rejects.toThrow("changed by something later");
}));
