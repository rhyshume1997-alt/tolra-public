/**
 * Proposal p183 (supabase/proposals/p183_inbox_threading.sql): inbox threading and triage, proved on the disposable stack below PostgREST.
 * Inputs: TEST_DATABASE_URL (isolation-checked by verifyBackendIdentity). Everything runs inside ONE transaction that is rolled back: the
 * proposal is applied in it, synthetic companies (slug t-p183-...) are made in it, and nothing survives the test.
 * Proves: the guard refuses without 127 (on a copy that is never committed); switch off refuses (42501 switch_off); with the switch on:
 * an RFQ only for a new customer request, named after the one matching customer; a reply in a sent quote's thread is linked (auto) and makes
 * no RFQ; a bounce of a sent invoice marks that e-mail not_delivered (by In-Reply-To, and by the subject fallback) and makes no RFQ; an
 * auto-reply is ignored; an unsure message goes to sort; a message read twice is stored once; another company's sent mail never matches;
 * browser roles cannot run the server functions; a person's Make RFQ / Ignore (sort_inbound_email); the rollback and a second apply.
 * Not proved here: the app's triage decisions (tests/unit/inbox-triage.test.ts), PostgREST error mapping, hosted grants.
 * Must not change: this file proves; it never edits the proposal or rollback to make itself pass.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { PoolClient } from "pg";
import { expect, it } from "vitest";

import { verifyBackendIdentity, withDb } from "../support/fixtures";

const root = path.resolve(__dirname, "../..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");
/** A proposal without its own BEGIN / COMMIT, to run inside the test's transaction. */
const body = (file: string) => read(file).replace(/^BEGIN;$/m, "").replace(/^COMMIT;$/m, "");
const PROPOSAL = body("supabase/proposals/p183_inbox_threading.sql");
const ROLLBACK = body("supabase/proposals/p183_inbox_threading.rollback.sql");
const V2 = "SELECT public.mailbox_record_inbound_v2($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) AS r";

type Msg = { kind: string; from?: string; name?: string; subject?: string; conversation?: string | null; inReplyTo?: string | null;
             refs?: string[] | null; threadSubject?: string | null; reason?: string | null; id?: string };

async function company(db: PoolClient, label: string, switchOn: boolean) {
  const org = randomUUID();
  const user = randomUUID();
  const mailbox = `${org}@example.test`;
  await db.query("INSERT INTO public.organizations(id,name,slug,status) VALUES($1,$2,$3,'active')", [org, `p183 ${label}`, `t-p183-${label}-${org.slice(0, 8)}`]);
  await db.query("INSERT INTO auth.users(id,email) VALUES($1,$2)", [user, mailbox]);
  await db.query("INSERT INTO public.user_profiles(id,email,full_name,role,organization_id,active,must_change_password) VALUES($1,$2,'Synthetic','admin',$3,true,false)", [user, mailbox, org]);
  await db.query("INSERT INTO public.integration_connections(organization_id,provider,status,tenant_id,connected_by) VALUES($1,'microsoft','connected',$2,$3)", [org, mailbox, user]);
  await db.query("INSERT INTO public.integration_mailbox_sync(organization_id,mailbox_id,mail_read) VALUES($1,$2,true)", [org, mailbox]);
  await db.query("INSERT INTO public.organization_settings(organization_id,hidden_nav) VALUES($1,$2) ON CONFLICT (organization_id) DO UPDATE SET hidden_nav = EXCLUDED.hidden_nav",
    [org, switchOn ? ["inbox-flow:on"] : []]);
  return org;
}

async function sent(db: PoolClient, org: string, type: string, doc: string, subject: string, ids: { internet?: string; conversation?: string }) {
  const { rows } = await db.query<{ id: string }>(
    "INSERT INTO public.email_history(organization_id,to_email,subject,body,status,related_to_type,related_to_id,sent_at,internet_message_id,conversation_id) VALUES($1,'buyer@acme.example',$2,'Please find attached.','sent_via_system',$3,$4,now(),$5,$6) RETURNING id",
    [org, subject, type, doc, ids.internet ?? null, ids.conversation ?? null]);
  return rows[0].id;
}

async function store(db: PoolClient, org: string, m: Msg) {
  const id = m.id ?? randomUUID();
  const { rows } = await db.query(V2, [org, id, `<${id}@mail.example>`, m.from ?? "buyer@acme.example", m.name ?? "Buyer", m.subject ?? "Hello",
    new Date().toISOString(), "preview", "body", m.kind, m.conversation ?? null, m.inReplyTo ?? null, m.refs ?? null, false, m.threadSubject ?? null, m.reason ?? null]);
  return rows[0].r as { inserted: boolean; inbound_email_id: string | null; rfq_id: string | null; sort_status: string | null; thread_history_id: string | null };
}

async function refusal(db: PoolClient, sql: string, params: unknown[]) {
  await db.query("SAVEPOINT p183_try");
  try {
    await db.query(sql, params);
    await db.query("RELEASE SAVEPOINT p183_try");
    return null;
  } catch (err) {
    await db.query("ROLLBACK TO SAVEPOINT p183_try");
    const e = err as { code?: string; hint?: string };
    return { code: e.code, hint: e.hint };
  }
}

it("p183: threading, triage, the switch, sorting and the rollback", async () => {
  await verifyBackendIdentity();
  await withDb(async (db) => {
    await db.query("BEGIN");
    try {
      await db.query(PROPOSAL);
      const A = await company(db, "a", true);
      const B = await company(db, "b", true);
      const OFF = await company(db, "off", false);
      const rfqs = async (org: string) => (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM public.rfqs WHERE organization_id=$1", [org])).rows[0].n;

      // Switch off: refused before anything is stored.
      expect(await refusal(db, V2, [OFF, randomUUID(), null, "x@y.example", null, "s", new Date().toISOString(), null, null, "rfq", null, null, null, false, null, null]))
        .toMatchObject({ code: "42501", hint: "switch_off" });
      expect(await rfqs(OFF)).toBe(0);

      // A new customer request: an RFQ named after the one customer with that e-mail.
      await db.query("INSERT INTO public.customers(organization_id,name,email) VALUES($1,'Acme Test Customer Ltd','Buyer@Acme.example')", [A]);
      const first = await store(db, A, { kind: "rfq", subject: "RFQ: 10 off bracket" });
      expect(first).toMatchObject({ inserted: true, sort_status: "sorted" });
      expect(first.rfq_id).not.toBeNull();
      expect((await db.query("SELECT customer FROM public.rfqs WHERE id=$1", [first.rfq_id])).rows[0].customer).toBe("Acme Test Customer Ltd");
      expect((await db.query("SELECT matched_customer_id IS NOT NULL AS m, kind FROM public.inbound_emails WHERE id=$1", [first.inbound_email_id])).rows[0]).toEqual({ m: true, kind: "rfq" });

      // Read twice: stored once, nothing new.
      const dupId = randomUUID();
      expect((await store(db, A, { kind: "rfq", id: dupId })).inserted).toBe(true);
      const before = await rfqs(A);
      expect((await store(db, A, { kind: "rfq", id: dupId })).inserted).toBe(false);
      expect(await rfqs(A)).toBe(before);

      // A reply in a sent quote's thread: linked (auto), no new RFQ, even when triage called it an RFQ.
      const quote = randomUUID();
      await db.query("INSERT INTO public.quotes(id,organization_id,quote_ref,customer,status) VALUES($1,$2,'QUO-P183','Acme Test Customer Ltd','draft')", [quote, A]);
      const quoteMail = await sent(db, A, "quote", quote, "Quote QUO-P183", { internet: "<tolra-q@acme-test.example>", conversation: "CONV-Q" });
      const reply = await store(db, A, { kind: "rfq", subject: "RE: Quote QUO-P183", conversation: "CONV-Q" });
      expect(reply).toMatchObject({ inserted: true, rfq_id: null, sort_status: "sorted", thread_history_id: quoteMail });
      expect(await rfqs(A)).toBe(before);
      expect((await db.query("SELECT linked_quote_id, link_status FROM public.inbound_emails WHERE id=$1", [reply.inbound_email_id])).rows[0])
        .toEqual({ linked_quote_id: quote, link_status: "auto" });

      // A bounce of a sent invoice (by In-Reply-To): the e-mail is marked not delivered; no RFQ.
      const invoice = randomUUID();
      await db.query("INSERT INTO public.invoices(id,organization_id,invoice_ref,customer,total,amount_paid,credited_amount,refunded_amount,status) VALUES($1,$2,'INV-P183','Acme Test Customer Ltd',120,0,0,0,'issued')", [invoice, A]);
      const invMail = await sent(db, A, "invoice", invoice, "Invoice INV-P183", { internet: "<tolra-i@acme-test.example>" });
      const bounce = await store(db, A, { kind: "bounce", from: "postmaster@acme-test.example", subject: "Undeliverable: Invoice INV-P183", inReplyTo: "<tolra-i@acme-test.example>", reason: "Mailbox not found" });
      expect(bounce).toMatchObject({ inserted: true, rfq_id: null, sort_status: "sorted", thread_history_id: invMail });
      expect((await db.query("SELECT delivery_status, delivery_reason, bounce_email_id FROM public.email_history WHERE id=$1", [invMail])).rows[0])
        .toEqual({ delivery_status: "not_delivered", delivery_reason: "Mailbox not found", bounce_email_id: bounce.inbound_email_id });
      expect((await db.query("SELECT linked_invoice_id, rfq_id FROM public.inbound_emails WHERE id=$1", [bounce.inbound_email_id])).rows[0])
        .toEqual({ linked_invoice_id: null, rfq_id: null });

      // A bounce found by the subject fallback (no ids on the sent e-mail).
      const invMail2 = await sent(db, A, "invoice", invoice, "Invoice INV-P183B", {});
      const bounce2 = await store(db, A, { kind: "bounce", from: "postmaster@acme-test.example", subject: "Undeliverable: Invoice INV-P183B", threadSubject: "Invoice INV-P183B" });
      expect(bounce2.thread_history_id).toBe(invMail2);
      // A bounce for mail Tolra didn't send: ignored, nothing marked.
      expect((await store(db, A, { kind: "bounce", from: "postmaster@acme-test.example", subject: "Undeliverable: hello" })).sort_status).toBe("ignored");

      // A customer's reply to the invoice: linked to the invoice, not an RFQ.
      const invReply = await store(db, A, { kind: "remittance", subject: "RE: Invoice INV-P183", inReplyTo: "<tolra-i@acme-test.example>" });
      expect((await db.query("SELECT linked_invoice_id, link_status, rfq_id FROM public.inbound_emails WHERE id=$1", [invReply.inbound_email_id])).rows[0])
        .toEqual({ linked_invoice_id: invoice, link_status: "auto", rfq_id: null });

      // Auto-replies and system mail: kept, ignored, never an RFQ, never linked.
      const ooo = await store(db, A, { kind: "auto_reply", subject: "Automatic reply: Quote QUO-P183", conversation: "CONV-Q" });
      expect(ooo).toMatchObject({ rfq_id: null, sort_status: "ignored" });
      expect((await db.query("SELECT linked_quote_id, answers_history_id FROM public.inbound_emails WHERE id=$1", [ooo.inbound_email_id])).rows[0])
        .toEqual({ linked_quote_id: null, answers_history_id: null });
      expect((await store(db, A, { kind: "system", from: "no-reply@microsoft.example" })).sort_status).toBe("ignored");

      // Unsure, no thread: to sort, no RFQ.
      const unsure = await store(db, A, { kind: "unsure", from: "someone@else.example", subject: "Hi" });
      expect(unsure).toMatchObject({ rfq_id: null, sort_status: "to_sort" });
      expect(await rfqs(A)).toBe(before);

      // Another company's sent mail never matches: B's reply with A's ids is a new RFQ in B.
      const other = await store(db, B, { kind: "rfq", conversation: "CONV-Q", inReplyTo: "<tolra-q@acme-test.example>" });
      expect(other.thread_history_id).toBeNull();
      expect(other.rfq_id).not.toBeNull();

      // Browser roles cannot run the server functions; the thread guard is in place.
      for (const fn of ["public.mailbox_record_inbound_v2(uuid,text,text,text,text,text,timestamp with time zone,text,text,text,text,text,text[],boolean,text,text)",
                        "public.record_sent_ids(uuid,uuid,text,text,text)", "public.inbox_flow_on(uuid)"]) {
        expect((await db.query("SELECT has_function_privilege('authenticated',$1,'EXECUTE') AS a, has_function_privilege('anon',$1,'EXECUTE') AS b", [fn])).rows[0]).toEqual({ a: false, b: false });
      }
      expect((await db.query("SELECT has_function_privilege('anon','public.sort_inbound_email(uuid,text)','EXECUTE') AS a")).rows[0].a).toBe(false);
      expect((await db.query("SELECT count(*)::int AS n FROM pg_trigger WHERE tgname='zz_email_history_thread_guard' AND NOT tgisinternal")).rows[0].n).toBe(1);

      // record_sent_ids: this company's row only, never overwrites.
      const fresh = await sent(db, A, "quote", quote, "Quote QUO-P183 again", {});
      expect((await db.query("SELECT public.record_sent_ids($1,$2,'<x@y>','CONV-X','AAMk1') AS ok", [B, fresh])).rows[0].ok).toBe(false);
      expect((await db.query("SELECT public.record_sent_ids($1,$2,'<x@y>','CONV-X','AAMk1') AS ok", [A, fresh])).rows[0].ok).toBe(true);
      await db.query("SELECT public.record_sent_ids($1,$2,'<other@y>','CONV-OTHER',NULL)", [A, fresh]);
      expect((await db.query("SELECT internet_message_id, conversation_id, sent_message_id FROM public.email_history WHERE id=$1", [fresh])).rows[0])
        .toEqual({ internet_message_id: "<x@y>", conversation_id: "CONV-X", sent_message_id: "AAMk1" });

      // Rollback: everything p183 added is gone, 127 still works; a second rollback and a re-apply are clean.
      await db.query(ROLLBACK);
      await db.query(ROLLBACK);
      expect((await db.query("SELECT to_regprocedure('public.mailbox_record_inbound_v2(uuid,text,text,text,text,text,timestamp with time zone,text,text,text,text,text,text[],boolean,text,text)') IS NULL AS gone")).rows[0].gone).toBe(true);
      expect((await db.query("SELECT count(*)::int AS n FROM information_schema.columns WHERE table_schema='public' AND table_name IN ('inbound_emails','email_history') AND column_name IN ('kind','sort_status','delivery_status','linked_invoice_id')")).rows[0].n).toBe(0);
      const legacyId = randomUUID();
      expect((await db.query("SELECT public.mailbox_record_inbound($1,$2,NULL,'x@y.example','X','s',now(),'p','b') AS r", [A, legacyId])).rows[0].r.inserted).toBe(true);
      await db.query(PROPOSAL);
      await db.query(PROPOSAL);
      expect((await store(db, A, { kind: "auto_reply" })).sort_status).toBe("ignored");
    } finally {
      await db.query("ROLLBACK");
    }
  });
}, 120_000);
