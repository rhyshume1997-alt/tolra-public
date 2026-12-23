/**
 * Proposal p200 (supabase/proposals/p200_business_inbox.sql): Business Inbox, proved on the disposable stack below PostgREST.
 * Inputs: TEST_DATABASE_URL (isolation-checked by verifyBackendIdentity). One transaction that is rolled back: p184 and p200 are applied in it,
 * synthetic companies (slug t-p200-...) are made in it, nothing survives.
 * Proves: p200 refuses without p184 (on a copy never committed) and is idempotent; hide / restore / reclassify and their refusals (other company
 * P0002, office allowed, a worker 42501, switch off, bad kind 22023); kind_auto keeps the classifier's kind; a reclassified e-mail keeps its kind when the
 * same message is stored again; rules (validation, duplicate, no direct write, RLS select by company and role); a rule hides ordinary mail but NEVER
 * unsure / NULL kind / bounce / an answer to our sent e-mail / a known customer's / a supplier kind; a person's Restore is sticky; a manual hide and a
 * person's reclassification are not overridden; "apply to existing"; deleting a rule leaves past decisions; the server function is service-role only;
 * the rollback and a re-apply.
 * Not proved here: the app's query building (tests/unit/inbox-business-200.test.ts), PostgREST error mapping, hosted grants.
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
const body = (file: string) => read(file).replace(/^BEGIN;$/m, "").replace(/^COMMIT;$/m, "");
const P184 = body("supabase/proposals/p184_inbox_threading.sql");
const P200 = body("supabase/proposals/p200_business_inbox.sql");
const ROLLBACK = body("supabase/proposals/p200_business_inbox.rollback.sql");
const V2 = "SELECT public.mailbox_record_inbound_v2($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20) AS r";

type Person = { id: string; email: string; session: string };
const people = new Map<string, Person>();

async function company(db: Client, label: string, switchOn: boolean, role = "admin") {
  const org = randomUUID();
  const user = randomUUID();
  const mailbox = `${org}@example.test`;
  const session = randomUUID();
  await db.query("INSERT INTO public.organizations(id,name,slug,status) VALUES($1,$2,$3,'active')", [org, `p200 ${label}`, `t-p200-${label}-${org.slice(0, 8)}`]);
  await db.query("INSERT INTO auth.users(id,email) VALUES($1,$2)", [user, mailbox]);
  await db.query("INSERT INTO public.user_profiles(id,email,full_name,role,organization_id,active,must_change_password) VALUES($1,$2,'Synthetic',$4,$3,true,false)", [user, mailbox, org, role]);
  await db.query("INSERT INTO public.organization_members(user_id,organization_id,role,active) VALUES($1,$2,$3,true)", [user, org, role]);
  await db.query("INSERT INTO auth.sessions(id,user_id) VALUES($1,$2)", [session, user]);
  await db.query("INSERT INTO security_audit.session_company(session_id,user_id,organization_id) VALUES($1,$2,$3)", [session, user, org]);
  people.set(org, { id: user, email: mailbox, session });
  await db.query("INSERT INTO public.integration_connections(organization_id,provider,status,tenant_id,connected_by) VALUES($1,'microsoft','connected',$2,$3)", [org, mailbox, user]);
  await db.query("INSERT INTO public.integration_mailbox_sync(organization_id,mailbox_id,mail_read) VALUES($1,$2,true)", [org, mailbox]);
  await db.query("INSERT INTO public.organization_settings(organization_id,hidden_nav) VALUES($1,$2) ON CONFLICT (organization_id) DO UPDATE SET hidden_nav = EXCLUDED.hidden_nav",
    [org, switchOn ? ["inbox-flow:on"] : []]);
  return org;
}

async function store(db: Client, org: string, m: { kind: string; from?: string; subject?: string; id?: string }) {
  const id = m.id ?? randomUUID();
  const { rows } = await db.query(V2, [org, id, `<${id}@mail.example>`, m.from ?? "someone@vendor.example", "Sender", m.subject ?? "Hello", new Date().toISOString(),
    "preview", "body", m.kind, null, null, null, false, null, null, null, null, null, null]);
  return rows[0].r as { inserted: boolean; inbound_email_id: string | null };
}
const mail = async (db: Client, id: string) =>
  (await db.query("SELECT kind, kind_auto, kind_set_by, hidden_state, hidden_reason, hidden_by, hidden_rule_id, kind_rule_id FROM public.inbound_emails WHERE id=$1", [id])).rows[0];

type Outcome = { ok: true; value: Record<string, unknown> } | { ok: false; code?: string; hint?: string };
async function as(db: Client, org: string, sql: string, params: unknown[] = []): Promise<Outcome> {
  const p = people.get(org)!;
  await db.query("SAVEPOINT p200_as");
  try {
    await db.query("SET LOCAL ROLE authenticated");
    await db.query("SELECT set_config('request.jwt.claims',$1,TRUE), set_config('request.jwt.claim.sub',$2,TRUE)",
      [JSON.stringify({ sub: p.id, role: "authenticated", aud: "authenticated", aal: "aal2", email: p.email, session_id: p.session }), p.id]);
    const r = await db.query(sql, params);
    await db.query("RESET ROLE");
    await db.query("RELEASE SAVEPOINT p200_as");
    return { ok: true, value: (r.rows[0]?.v ?? {}) as Record<string, unknown> };
  } catch (err) {
    await db.query("ROLLBACK TO SAVEPOINT p200_as");
    await db.query("RESET ROLE");
    const e = err as { code?: string; hint?: string };
    return { ok: false, code: e.code, hint: e.hint };
  }
}
/** Rows visible to a signed-in person under RLS. */
async function seesRules(db: Client, org: string): Promise<number> {
  const p = people.get(org)!;
  await db.query("SAVEPOINT p200_rls");
  try {
    await db.query("SET LOCAL ROLE authenticated");
    await db.query("SELECT set_config('request.jwt.claims',$1,TRUE), set_config('request.jwt.claim.sub',$2,TRUE)",
      [JSON.stringify({ sub: p.id, role: "authenticated", aud: "authenticated", aal: "aal2", email: p.email, session_id: p.session }), p.id]);
    const r = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM public.inbox_rules");
    return r.rows[0].n;
  } finally {
    await db.query("RESET ROLE");
    await db.query("ROLLBACK TO SAVEPOINT p200_rls");
  }
}
async function refusal(db: Client, sql: string, params: unknown[] = [], role?: string) {
  await db.query("SAVEPOINT p200_try");
  try {
    if (role) await db.query(`SET LOCAL ROLE ${role}`);
    await db.query(sql, params);
    await db.query("RESET ROLE");
    await db.query("RELEASE SAVEPOINT p200_try");
    return null;
  } catch (err) {
    await db.query("ROLLBACK TO SAVEPOINT p200_try");
    await db.query("RESET ROLE");
    const e = err as { code?: string; hint?: string; message?: string };
    return { code: e.code, hint: e.hint, message: e.message };
  }
}

it("p200: hide, restore, reclassify, rules and their safety limits", async () => {
  await verifyBackendIdentity();
  await withDb(async (db) => {
    await db.query("BEGIN");
    try {
      await db.query(P184);
      // Refuses without p184 (on this transaction only).
      await db.query("SAVEPOINT nop184");
      await db.query("DROP FUNCTION public.sort_inbound_email(uuid,text)");
      await expect(db.query(P200)).rejects.toThrow(/p200 needs p184/);
      await db.query("ROLLBACK TO SAVEPOINT nop184");

      await db.query(P200);
      await db.query(P200); // idempotent

      const A = await company(db, "a", true);
      const B = await company(db, "b", true);
      const OFF = await company(db, "off", false);
      const OFFICE = await company(db, "office", true, "office");
      const WORKER = await company(db, "worker", true, "workshop");
      const run = (org: string, sql: string, params: unknown[] = []) => as(db, org, sql, params);

      // ---- hide / restore / reclassify
      const m = await store(db, A, { kind: "reply", from: "buyer@acme.example" });
      const id = m.inbound_email_id!;
      expect(await run(A, "SELECT public.hide_inbound_email($1) AS v", [id])).toMatchObject({ ok: true, value: { hidden_state: "hidden", changed: true } });
      expect(await mail(db, id)).toMatchObject({ hidden_state: "hidden", hidden_reason: "manual", hidden_by: people.get(A)!.id });
      expect(await run(A, "SELECT public.hide_inbound_email($1) AS v", [id])).toMatchObject({ ok: true, value: { changed: false } });
      expect(await run(B, "SELECT public.hide_inbound_email($1) AS v", [id])).toMatchObject({ ok: false, code: "P0002" });
      expect(await run(B, "SELECT public.restore_inbound_email($1) AS v", [id])).toMatchObject({ ok: false, code: "P0002" });
      expect(await run(B, "SELECT public.set_inbound_email_kind($1,'system') AS v", [id])).toMatchObject({ ok: false, code: "P0002" });
      expect((await mail(db, id)).kind).toBe("reply");
      expect(await run(A, "SELECT public.restore_inbound_email($1) AS v", [id])).toMatchObject({ ok: true, value: { hidden_state: "shown", changed: true } });
      expect(await mail(db, id)).toMatchObject({ hidden_state: "shown", hidden_reason: "manual" });
      expect(await run(WORKER, "SELECT public.hide_inbound_email($1) AS v", [id])).toMatchObject({ ok: false, code: "42501" });
      // switch off: v2 refuses storing, so this company's mail is inserted directly
      const offId = randomUUID();
      await db.query("INSERT INTO public.inbound_emails(id,organization_id,graph_message_id,from_address,subject,received_at,kind,sort_status) VALUES($1,$2,'g-off','a@b.example','s',now(),'reply','sorted')", [offId, OFF]);
      expect(await run(OFF, "SELECT public.hide_inbound_email($1) AS v", [offId])).toMatchObject({ ok: false, code: "42501", hint: "switch_off" });
      expect(await run(A, "SELECT public.hide_inbound_email(NULL) AS v")).toMatchObject({ ok: false, code: "22023" });

      // office may act; reclassify keeps the classifier's kind
      const o = await store(db, OFFICE, { kind: "unsure" });
      expect(await run(OFFICE, "SELECT public.set_inbound_email_kind($1,'customer_po') AS v", [o.inbound_email_id])).toMatchObject({ ok: true, value: { kind: "customer_po", kind_auto: "unsure", changed: true } });
      const r = await store(db, A, { kind: "system", from: "noreply@vendor.example", id: randomUUID() });
      expect(await run(A, "SELECT public.set_inbound_email_kind($1,'complaint') AS v", [r.inbound_email_id])).toMatchObject({ ok: true, value: { kind_auto: "system" } });
      expect(await run(A, "SELECT public.set_inbound_email_kind($1,'rfq') AS v", [r.inbound_email_id])).toMatchObject({ ok: true, value: { kind: "rfq", kind_auto: "system" } });
      expect(await mail(db, r.inbound_email_id!)).toMatchObject({ kind: "rfq", kind_auto: "system", kind_set_by: people.get(A)!.id });
      expect(await run(A, "SELECT public.set_inbound_email_kind($1,'made_up') AS v", [r.inbound_email_id])).toMatchObject({ ok: false, code: "22023" });
      expect(await run(A, "SELECT public.set_inbound_email_kind($1,'rfq') AS v", [r.inbound_email_id])).toMatchObject({ ok: true, value: { changed: false } });

      // A reclassified e-mail keeps its kind when the mailbox is checked again (the same message stored again).
      const again = randomUUID();
      const first = await store(db, A, { kind: "reply", id: again });
      await run(A, "SELECT public.set_inbound_email_kind($1,'customer_po') AS v", [first.inbound_email_id]);
      await run(A, "SELECT public.hide_inbound_email($1) AS v", [first.inbound_email_id]);
      expect((await store(db, A, { kind: "reply", id: again })).inserted).toBe(false);
      expect(await mail(db, first.inbound_email_id!)).toMatchObject({ kind: "customer_po", kind_auto: "reply", hidden_state: "hidden" });

      // ---- rules: validation, duplicates, no direct write, RLS
      const add = (org: string, type: string, value: string, action = "hide", kind: string | null = null) =>
        run(org, "SELECT public.add_inbox_rule($1,$2,$3,$4) AS v", [type, value, action, kind]);
      const noise = await add(A, "sender", " Alerts@Vendor.Example ");
      expect(noise).toMatchObject({ ok: true, value: { created: true } });
      expect(await add(A, "sender", "alerts@vendor.example")).toMatchObject({ ok: true, value: { created: false, rule_id: (noise as unknown as { value: { rule_id: string } }).value.rule_id } });
      expect(await add(A, "sender", "not-an-address")).toMatchObject({ ok: false, code: "22023" });
      expect(await add(A, "domain", "nodot")).toMatchObject({ ok: false, code: "22023" });
      expect(await add(A, "sender_pattern", "a")).toMatchObject({ ok: false, code: "22023" });
      expect(await add(A, "hide", "x")).toMatchObject({ ok: false, code: "22023" });
      expect(await add(A, "domain", "x.example", "set_kind")).toMatchObject({ ok: false, code: "22023" });
      expect(await add(A, "domain", "x.example", "hide", "system")).toMatchObject({ ok: false, code: "22023" });
      expect(await add(A, "domain", "x.example", "set_kind", "nonsense")).toMatchObject({ ok: false, code: "22023" });
      expect(await add(WORKER, "domain", "x.example")).toMatchObject({ ok: false, code: "42501" });
      expect(await add(OFF, "domain", "x.example")).toMatchObject({ ok: false, code: "42501", hint: "switch_off" });
      expect(await refusal(db, "INSERT INTO public.inbox_rules(organization_id,match_type,match_value,action) VALUES($1,'domain','x.example','hide')", [A], "authenticated")).toMatchObject({ code: "42501" });
      expect(await refusal(db, "DELETE FROM public.inbox_rules", [], "authenticated")).toMatchObject({ code: "42501" });
      expect(await seesRules(db, A)).toBe(1);
      expect(await seesRules(db, B)).toBe(0);
      expect(await seesRules(db, WORKER)).toBe(0);

      // ---- the rule engine on new mail (server) and its limits
      await add(A, "domain", "vendor.example");
      await add(A, "sender_pattern", "noreply");
      await add(A, "subject_contains", "weekly digest");
      const server = (org: string, email: string | null) => db.query("SELECT public.apply_inbox_rules_server($1,$2) AS v", [org, email]).then((x) => x.rows[0].v as { hidden: number; kind_set: number });
      const ordinary = await store(db, A, { kind: "reply", from: "news@vendor.example" });
      expect(await server(A, ordinary.inbound_email_id)).toMatchObject({ hidden: 1 });
      expect(await mail(db, ordinary.inbound_email_id!)).toMatchObject({ hidden_state: "hidden", hidden_reason: "rule", hidden_by: null });
      const bySub = await store(db, A, { kind: "reply", from: "pa@elsewhere.example", subject: "Your Weekly Digest" });
      await server(A, bySub.inbound_email_id);
      expect((await mail(db, bySub.inbound_email_id!)).hidden_reason).toBe("rule");
      const byLocal = await store(db, A, { kind: "reply", from: "NoReply-Alerts@other.example" });
      await server(A, byLocal.inbound_email_id);
      expect((await mail(db, byLocal.inbound_email_id!)).hidden_state).toBe("hidden");

      // never: unsure, bounce, a supplier kind, a known customer, an answer to our sent e-mail
      const unsure = await store(db, A, { kind: "unsure", from: "news@vendor.example" });
      const bounce = await store(db, A, { kind: "bounce", from: "noreply@vendor.example", subject: "Undeliverable: weekly digest" });
      const supplier = await store(db, A, { kind: "supplier_invoice", from: "billing@vendor.example" });
      const customer = await store(db, A, { kind: "reply", from: "cust@vendor.example" });
      await db.query("INSERT INTO public.customers(organization_id,name,email) VALUES($1,'Known Customer','cust2@x.example')", [A]);
      const cid = (await db.query("SELECT id FROM public.customers WHERE organization_id=$1", [A])).rows[0].id;
      await db.query("UPDATE public.inbound_emails SET matched_customer_id=$2 WHERE id=$1", [customer.inbound_email_id, cid]);
      const answer = await store(db, A, { kind: "reply", from: "buyer@vendor.example" });
      const hist = await db.query<{ id: string }>("INSERT INTO public.email_history(organization_id,to_email,subject,body,status,related_to_type,related_to_id,sent_at) VALUES($1,'buyer@vendor.example','Quote','b','sent_via_system','quote',$2,now()) RETURNING id", [A, randomUUID()]);
      await db.query("UPDATE public.inbound_emails SET answers_history_id=$2 WHERE id=$1", [answer.inbound_email_id, hist.rows[0].id]);
      await db.query("UPDATE public.inbound_emails SET kind=NULL WHERE id IN (SELECT id FROM public.inbound_emails WHERE FALSE)");
      const nullKind = randomUUID();
      await db.query("INSERT INTO public.inbound_emails(id,organization_id,graph_message_id,from_address,subject,received_at) VALUES($1,$2,'g-null','x@vendor.example','s',now())", [nullKind, A]);
      const all = [unsure, bounce, supplier, customer, answer].map((x) => x.inbound_email_id!);
      for (const e of [...all, nullKind]) await server(A, e);
      await server(A, null); // the whole company at once: the protected ones are still left alone (below)
      for (const e of [...all, nullKind]) expect(await mail(db, e)).toMatchObject({ hidden_state: null });

      // a set_kind rule never moves a protected message into system / auto_reply, and never touches a bounce or a person's own kind
      await add(A, "domain", "kinds.example", "set_kind", "system");
      await add(A, "domain", "kinds.example", "set_kind", "supplier");
      await db.query("UPDATE public.inbox_rules SET created_at = created_at - interval '1 minute' WHERE kind = 'system'"); // the older rule wins (one transaction shares one now())
      const k1 = await store(db, A, { kind: "unsure", from: "x@kinds.example" });
      const k2 = await store(db, A, { kind: "reply", from: "y@kinds.example" });
      const k3 = await store(db, A, { kind: "bounce", from: "z@kinds.example" });
      await run(A, "SELECT public.set_inbound_email_kind($1,'complaint') AS v", [k2.inbound_email_id]);
      for (const e of [k1, k2, k3]) await server(A, e.inbound_email_id);
      expect((await mail(db, k1.inbound_email_id!)).kind).toBe("supplier"); // the system rule skipped it; the supplier rule applied
      expect((await mail(db, k2.inbound_email_id!)).kind).toBe("complaint"); // a person's kind stays
      expect((await mail(db, k3.inbound_email_id!)).kind).toBe("bounce");
      expect(await mail(db, k1.inbound_email_id!)).toMatchObject({ kind_auto: "unsure", kind_set_by: null });
      const k4 = await store(db, A, { kind: "reply", from: "w@kinds.example" });
      await server(A, k4.inbound_email_id);
      expect((await mail(db, k4.inbound_email_id!)).kind).toBe("system"); // ordinary mail may be set to system (the earlier rule wins)

      // sticky Restore: a restored message is never hidden again by a rule, with or without "apply to existing"
      await run(A, "SELECT public.restore_inbound_email($1) AS v", [ordinary.inbound_email_id]);
      expect(await run(A, "SELECT public.apply_inbox_rules(NULL) AS v")).toMatchObject({ ok: true });
      expect(await mail(db, ordinary.inbound_email_id!)).toMatchObject({ hidden_state: "shown", hidden_reason: "manual" });
      // a person's manual hide is not turned into a rule hide, and a person's reclassify is kept
      const manual = await store(db, A, { kind: "reply", from: "m@vendor.example" });
      await run(A, "SELECT public.hide_inbound_email($1) AS v", [manual.inbound_email_id]);
      await run(A, "SELECT public.apply_inbox_rules($1) AS v", [manual.inbound_email_id]);
      expect(await mail(db, manual.inbound_email_id!)).toMatchObject({ hidden_reason: "manual", hidden_by: people.get(A)!.id });

      // "apply to existing" hides what was stored before the rule existed
      const old = await store(db, A, { kind: "reply", from: "old@legacy.example" });
      expect((await mail(db, old.inbound_email_id!)).hidden_state).toBeNull();
      await add(A, "domain", "legacy.example");
      expect(await run(A, "SELECT public.apply_inbox_rules(NULL) AS v")).toMatchObject({ ok: true, value: { hidden: 1 } });
      expect(await mail(db, old.inbound_email_id!)).toMatchObject({ hidden_state: "hidden", hidden_reason: "rule" });
      expect(await run(WORKER, "SELECT public.apply_inbox_rules(NULL) AS v")).toMatchObject({ ok: false, code: "42501" });
      // company isolation: B's rules and mail are separate
      const bMail = await store(db, B, { kind: "reply", from: "old@legacy.example" });
      expect(await run(B, "SELECT public.apply_inbox_rules(NULL) AS v")).toMatchObject({ ok: true, value: { hidden: 0 } });
      expect((await mail(db, bMail.inbound_email_id!)).hidden_state).toBeNull();

      // reclassifying a rule-hidden message to unsure or a supplier kind makes it visible again; to another kind it stays hidden
      expect(await run(A, "SELECT public.set_inbound_email_kind($1,'unsure') AS v", [old.inbound_email_id])).toMatchObject({ ok: true });
      expect(await mail(db, old.inbound_email_id!)).toMatchObject({ hidden_state: null, kind: "unsure", kind_auto: "reply" });

      // deleting a rule changes no past decision
      const rules = (await db.query<{ id: string; match_value: string }>("SELECT id, match_value FROM public.inbox_rules WHERE organization_id=$1", [A])).rows;
      const vendorRule = rules.find((x) => x.match_value === "vendor.example")!;
      const hiddenBefore = (await db.query("SELECT count(*)::int AS n FROM public.inbound_emails WHERE hidden_state='hidden' AND organization_id=$1", [A])).rows[0].n;
      expect(await run(B, "SELECT public.delete_inbox_rule($1) AS v", [vendorRule.id])).toMatchObject({ ok: false, code: "P0002" });
      expect(await run(WORKER, "SELECT public.delete_inbox_rule($1) AS v", [vendorRule.id])).toMatchObject({ ok: false, code: "42501" });
      expect(await run(A, "SELECT public.delete_inbox_rule($1) AS v", [vendorRule.id])).toMatchObject({ ok: true, value: { deleted: true } });
      expect((await db.query("SELECT count(*)::int AS n FROM public.inbound_emails WHERE hidden_state='hidden' AND organization_id=$1", [A])).rows[0].n).toBe(hiddenBefore);
      expect(await run(A, "SELECT public.delete_inbox_rule($1) AS v", [vendorRule.id])).toMatchObject({ ok: false, code: "P0002" });

      // the server function: service role only; the switch off does nothing
      expect(await refusal(db, "SELECT public.apply_inbox_rules_server($1,NULL)", [A], "authenticated")).toMatchObject({ code: "42501" });
      expect(await refusal(db, "SELECT public.apply_inbox_rules_server($1,NULL)", [A], "anon")).toMatchObject({ code: "42501" });
      expect(await refusal(db, "SELECT public.apply_inbox_rules_server($1,NULL)", [A], "service_role")).toBeNull();
      expect(await db.query("SELECT public.apply_inbox_rules_server($1,NULL) AS v", [OFF]).then((x) => x.rows[0].v)).toEqual({ hidden: 0, kind_set: 0 });
      for (const fn of ["hide_inbound_email(uuid)", "restore_inbound_email(uuid)", "add_inbox_rule(text,text,text,text)", "apply_inbox_rules(uuid)"]) {
        expect((await db.query("SELECT has_function_privilege('anon', $1, 'EXECUTE') AS a", [`public.${fn}`])).rows[0].a).toBe(false);
      }

      // rollback: clean twice, p184's kind stays, re-apply works
      await db.query(ROLLBACK);
      await db.query(ROLLBACK);
      expect((await db.query("SELECT to_regclass('public.inbox_rules') IS NULL AS gone, to_regprocedure('public.hide_inbound_email(uuid)') IS NULL AS f")).rows[0]).toEqual({ gone: true, f: true });
      expect((await db.query("SELECT count(*)::int AS n FROM information_schema.columns WHERE table_name='inbound_emails' AND column_name IN ('hidden_state','kind_auto')")).rows[0].n).toBe(0);
      expect((await db.query("SELECT kind FROM public.inbound_emails WHERE id=$1", [first.inbound_email_id])).rows[0].kind).toBe("customer_po");
      await db.query(P200);
      expect((await mail(db, id)).hidden_state).toBeNull();
    } finally {
      await db.query("ROLLBACK");
    }
  });
}, 120_000);
