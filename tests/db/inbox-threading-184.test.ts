/**
 * Proposal p184 (supabase/proposals/p184_inbox_threading.sql): inbox threading and triage, proved on the disposable stack below PostgREST.
 * Inputs: TEST_DATABASE_URL (isolation-checked by verifyBackendIdentity). Everything runs inside ONE transaction that is rolled back: the
 * proposal is applied in it, synthetic companies (slug t-p184-...) are made in it, and nothing survives the test.
 * Proves: the guard refuses without 127 (on a copy that is never committed); switch off refuses (42501 switch_off); with the switch on:
 * an RFQ only for a new customer request, named after the one matching customer; a reply in a sent quote's thread is linked (auto) and makes
 * no RFQ; In-Reply-To wins over References; the subject fallback only to the same address (review #772 M1); a PERMANENT bounce (5.x.x)
 * matched by In-Reply-To, the original Message-ID or X-Tolra-Ref marks the sent e-mail not_delivered, but a 4.x.x status, or a match by
 * subject or conversation alone, never does (M5); a person clears the mark (clear_not_delivered); 125's manual quote link works on an
 * e-mail p184 linked to an invoice (M2); an auto-reply is ignored; an unsure message goes to sort; a message read twice is stored once;
 * another company's sent mail never matches; record_sent_ids stores nothing with the switch off; browser roles cannot run the server
 * functions; a person's Make RFQ / Ignore / Back to sort (sort_inbound_email) and its refusals; a browser user can't change the thread
 * columns of email_history (the guard trigger, M4); the rollback resets p184's automatic links, then a second rollback and a re-apply.
 * Not proved here: the app's triage decisions (tests/unit/inbox-triage.test.ts), PostgREST error mapping, hosted grants.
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
const PROPOSAL = body("supabase/proposals/p184_inbox_threading.sql");
const ROLLBACK = body("supabase/proposals/p184_inbox_threading.rollback.sql");
const V2 = "SELECT public.mailbox_record_inbound_v2($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20) AS r";
const V2_SIG = "public.mailbox_record_inbound_v2(uuid,text,text,text,text,text,timestamp with time zone,text,text,text,text,text,text[],boolean,text,text,text,text,text,text)";

type Msg = { kind: string; from?: string; name?: string; subject?: string; conversation?: string | null; inReplyTo?: string | null;
             refs?: string[] | null; threadSubject?: string | null; reason?: string | null; id?: string;
             failedRecipient?: string | null; originalMessageId?: string | null; tolraRef?: string | null; status?: string | null };
type Person = { id: string; email: string; session: string };
/** Each synthetic company's admin (a member with a session, so it can act as `authenticated`). */
const admins = new Map<string, Person>();

async function company(db: Client, label: string, switchOn: boolean) {
  const org = randomUUID();
  const user = randomUUID();
  const mailbox = `${org}@example.test`;
  const session = randomUUID();
  await db.query("INSERT INTO public.organizations(id,name,slug,status) VALUES($1,$2,$3,'active')", [org, `p184 ${label}`, `t-p184-${label}-${org.slice(0, 8)}`]);
  await db.query("INSERT INTO auth.users(id,email) VALUES($1,$2)", [user, mailbox]);
  await db.query("INSERT INTO public.user_profiles(id,email,full_name,role,organization_id,active,must_change_password) VALUES($1,$2,'Synthetic','admin',$3,true,false)", [user, mailbox, org]);
  await db.query("INSERT INTO public.organization_members(user_id,organization_id,role,active) VALUES($1,$2,'admin',true)", [user, org]);
  await db.query("INSERT INTO auth.sessions(id,user_id) VALUES($1,$2)", [session, user]);
  await db.query("INSERT INTO security_audit.session_company(session_id,user_id,organization_id) VALUES($1,$2,$3)", [session, user, org]);
  admins.set(org, { id: user, email: mailbox, session });
  await db.query("INSERT INTO public.integration_connections(organization_id,provider,status,tenant_id,connected_by) VALUES($1,'microsoft','connected',$2,$3)", [org, mailbox, user]);
  await db.query("INSERT INTO public.integration_mailbox_sync(organization_id,mailbox_id,mail_read) VALUES($1,$2,true)", [org, mailbox]);
  await db.query("INSERT INTO public.organization_settings(organization_id,hidden_nav) VALUES($1,$2) ON CONFLICT (organization_id) DO UPDATE SET hidden_nav = EXCLUDED.hidden_nav",
    [org, switchOn ? ["inbox-flow:on"] : []]);
  return org;
}

async function sent(db: Client, org: string, type: string, doc: string, subject: string, ids: { internet?: string; conversation?: string; to?: string; minutesAgo?: number }) {
  const { rows } = await db.query<{ id: string }>(
    "INSERT INTO public.email_history(organization_id,to_email,subject,body,status,related_to_type,related_to_id,sent_at,internet_message_id,conversation_id) VALUES($1,$7,$2,'Please find attached.','sent_via_system',$3,$4,now() - make_interval(mins => $8::int),$5,$6) RETURNING id",
    [org, subject, type, doc, ids.internet ?? null, ids.conversation ?? null, ids.to ?? "buyer@acme.example", ids.minutesAgo ?? 0]);
  return rows[0].id;
}

async function store(db: Client, org: string, m: Msg) {
  const id = m.id ?? randomUUID();
  const { rows } = await db.query(V2, [org, id, `<${id}@mail.example>`, m.from ?? "buyer@acme.example", m.name ?? "Buyer", m.subject ?? "Hello",
    new Date().toISOString(), "preview", "body", m.kind, m.conversation ?? null, m.inReplyTo ?? null, m.refs ?? null, false, m.threadSubject ?? null, m.reason ?? null,
    m.failedRecipient ?? null, m.originalMessageId ?? null, m.tolraRef ?? null, m.status ?? null]);
  return rows[0].r as { inserted: boolean; inbound_email_id: string | null; rfq_id: string | null; sort_status: string | null; thread_history_id: string | null; thread_match: string | null };
}

type Outcome = { ok: true; value: Record<string, unknown> } | { ok: false; code?: string; hint?: string };

/** One call as the company's admin (role authenticated, second step), inside the test's transaction; a failure is undone. */
async function as(db: Client, org: string, sql: string, params: unknown[] = []): Promise<Outcome> {
  const p = admins.get(org)!;
  await db.query("SAVEPOINT p184_as");
  try {
    await db.query("SET LOCAL ROLE authenticated");
    await db.query("SELECT set_config('request.jwt.claims',$1,TRUE), set_config('request.jwt.claim.sub',$2,TRUE)",
      [JSON.stringify({ sub: p.id, role: "authenticated", aud: "authenticated", aal: "aal2", email: p.email, session_id: p.session }), p.id]);
    const r = await db.query(sql, params);
    await db.query("RESET ROLE");
    await db.query("RELEASE SAVEPOINT p184_as");
    return { ok: true, value: (r.rows[0]?.v ?? {}) as Record<string, unknown> };
  } catch (err) {
    await db.query("ROLLBACK TO SAVEPOINT p184_as");
    await db.query("RESET ROLE");
    const e = err as { code?: string; hint?: string };
    return { ok: false, code: e.code, hint: e.hint };
  }
}

async function refusal(db: Client, sql: string, params: unknown[]) {
  await db.query("SAVEPOINT p184_try");
  try {
    await db.query(sql, params);
    await db.query("RELEASE SAVEPOINT p184_try");
    return null;
  } catch (err) {
    await db.query("ROLLBACK TO SAVEPOINT p184_try");
    const e = err as { code?: string; hint?: string };
    return { code: e.code, hint: e.hint };
  }
}

it("p184: threading, triage, the switch, sorting and the rollback", async () => {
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
      expect(await refusal(db, V2, [OFF, randomUUID(), null, "x@y.example", null, "s", new Date().toISOString(), null, null, "rfq", null, null, null, false, null, null, null, null, null, null]))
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
      await db.query("INSERT INTO public.quotes(id,organization_id,quote_ref,customer,status) VALUES($1,$2,'QUO-P184','Acme Test Customer Ltd','draft')", [quote, A]);
      const quoteMail = await sent(db, A, "quote", quote, "Quote QUO-P184", { internet: "<tolra-q@acme-test.example>", conversation: "CONV-Q" });
      const reply = await store(db, A, { kind: "rfq", subject: "RE: Quote QUO-P184", conversation: "CONV-Q" });
      expect(reply).toMatchObject({ inserted: true, rfq_id: null, sort_status: "sorted", thread_history_id: quoteMail });
      expect(await rfqs(A)).toBe(before);
      expect((await db.query("SELECT linked_quote_id, link_status FROM public.inbound_emails WHERE id=$1", [reply.inbound_email_id])).rows[0])
        .toEqual({ linked_quote_id: quote, link_status: "auto" });

      // In-Reply-To (the direct parent) wins over a newer sent e-mail named in References (review #772 N1).
      const parent = await sent(db, A, "quote", quote, "Quote QUO-P184 v1", { internet: "<tolra-parent@acme-test.example>", minutesAgo: 30 });
      await sent(db, A, "quote", quote, "Quote QUO-P184 v2", { internet: "<tolra-newer@acme-test.example>" });
      const direct = await store(db, A, { kind: "reply", inReplyTo: "<tolra-parent@acme-test.example>", refs: ["<tolra-parent@acme-test.example>", "<tolra-newer@acme-test.example>"] });
      expect(direct).toMatchObject({ thread_history_id: parent, thread_match: "message_id" });

      // The subject fallback needs the same address (review #772 M1): a repeated subject sent to someone else never matches.
      const elsewhere = await sent(db, A, "quote", quote, "Your quote", { to: "someone@other.example" });
      const notMine = await store(db, A, { kind: "reply", from: "buyer@acme.example", subject: "RE: Your quote", threadSubject: "Your quote" });
      expect(notMine.thread_history_id).toBeNull();
      const mine = await sent(db, A, "quote", quote, "Your quote", { to: "Buyer@Acme.example", minutesAgo: 5 });
      const matched = await store(db, A, { kind: "reply", from: "buyer@acme.example", subject: "RE: Your quote", threadSubject: "Your quote" });
      expect(matched).toMatchObject({ thread_history_id: mine, thread_match: "subject" });
      expect(matched.thread_history_id).not.toBe(elsewhere);

      // The conversation needs the same address too (review #772 S1): Exchange can group another customer's same-subject mail into it.
      const rfqsBeforeConv = await rfqs(A);
      const stranger = await store(db, A, { kind: "rfq", from: "someone@other.example", subject: "RE: Quote QUO-P184", conversation: "CONV-Q" });
      expect(stranger).toMatchObject({ inserted: true, thread_history_id: null, rfq_id: null, sort_status: "to_sort" });
      expect((await db.query("SELECT linked_quote_id, link_status FROM public.inbound_emails WHERE id=$1", [stranger.inbound_email_id])).rows[0])
        .toEqual({ linked_quote_id: null, link_status: null });
      expect(await rfqs(A)).toBe(rfqsBeforeConv);
      // ... and so does inheriting from an earlier message of the conversation: the same sender inherits its RFQ, another sender doesn't.
      const opener = await store(db, A, { kind: "rfq", subject: "RFQ: shafts", conversation: "CONV-P" });
      expect(opener.rfq_id).not.toBeNull();
      expect(await store(db, A, { kind: "reply", subject: "RE: RFQ: shafts", conversation: "CONV-P" })).toMatchObject({ rfq_id: opener.rfq_id, sort_status: "sorted" });
      const otherSender = await store(db, A, { kind: "rfq", from: "someone@other.example", subject: "RE: RFQ: shafts", conversation: "CONV-P" });
      expect(otherSender).toMatchObject({ rfq_id: null, sort_status: "to_sort" });
      expect(await rfqs(A)).toBe(rfqsBeforeConv + 1);

      // A PERMANENT bounce (5.x.x) of a sent invoice found by In-Reply-To: marked not delivered; no RFQ (review #772 M5).
      const invoice = randomUUID();
      await db.query("INSERT INTO public.invoices(id,organization_id,invoice_ref,customer,total,amount_paid,credited_amount,refunded_amount,status) VALUES($1,$2,'INV-P184','Acme Test Customer Ltd',120,0,0,0,'issued')", [invoice, A]);
      const invMail = await sent(db, A, "invoice", invoice, "Invoice INV-P184", { internet: "<tolra-i@acme-test.example>" });
      const bounce = await store(db, A, { kind: "bounce", from: "postmaster@acme-test.example", subject: "Undeliverable: Invoice INV-P184", inReplyTo: "<tolra-i@acme-test.example>", reason: "Mailbox not found", status: "5.1.1" });
      expect(bounce).toMatchObject({ inserted: true, rfq_id: null, sort_status: "sorted", thread_history_id: invMail, thread_match: "message_id" });
      expect((await db.query("SELECT delivery_status, delivery_reason, bounce_email_id FROM public.email_history WHERE id=$1", [invMail])).rows[0])
        .toEqual({ delivery_status: "not_delivered", delivery_reason: "Mailbox not found", bounce_email_id: bounce.inbound_email_id });
      expect((await db.query("SELECT linked_invoice_id, rfq_id, answers_history_id FROM public.inbound_emails WHERE id=$1", [bounce.inbound_email_id])).rows[0])
        .toEqual({ linked_invoice_id: null, rfq_id: null, answers_history_id: invMail });
      const status = async (id: string) => (await db.query("SELECT delivery_status FROM public.email_history WHERE id=$1", [id])).rows[0].delivery_status;

      // A person clears it in one click ("Clear: it was delivered"), audited; clearing again changes nothing; another company can't.
      expect(await as(db, B, "SELECT public.clear_not_delivered($1) AS v", [invMail])).toMatchObject({ ok: false, code: "P0002" });
      expect(await as(db, A, "SELECT public.clear_not_delivered($1) AS v", [invMail])).toMatchObject({ ok: true, value: { changed: true } });
      expect(await status(invMail)).toBeNull();
      expect(await as(db, A, "SELECT public.clear_not_delivered($1) AS v", [invMail])).toMatchObject({ ok: true, value: { changed: false } });
      expect((await db.query("SELECT count(*)::int AS n FROM security_audit.audit_log WHERE organization_id=$1 AND action='CLEAR_NOT_DELIVERED'", [A])).rows[0].n).toBe(1);

      // A delay (4.x.x) or no status at all: never marked, a person looks.
      const delayed = await sent(db, A, "invoice", invoice, "Invoice INV-P184D", { internet: "<tolra-d@acme-test.example>" });
      expect(await store(db, A, { kind: "bounce", inReplyTo: "<tolra-d@acme-test.example>", status: "4.4.7" })).toMatchObject({ thread_history_id: delayed, sort_status: "to_sort" });
      expect(await store(db, A, { kind: "bounce", inReplyTo: "<tolra-d@acme-test.example>" })).toMatchObject({ sort_status: "to_sort" });
      expect(await status(delayed)).toBeNull();

      // Found by the original Message-ID in the report, or by Tolra's own X-Tolra-Ref: marked.
      const byOrig = await sent(db, A, "invoice", invoice, "Invoice INV-P184E", { internet: "<tolra-e@acme-test.example>" });
      expect(await store(db, A, { kind: "bounce", originalMessageId: "<tolra-e@acme-test.example>", status: "5.1.10" })).toMatchObject({ thread_history_id: byOrig, thread_match: "message_id", sort_status: "sorted" });
      expect(await status(byOrig)).toBe("not_delivered");
      const byRef = await sent(db, A, "invoice", invoice, "Invoice INV-P184F", {});
      expect(await store(db, A, { kind: "bounce", tolraRef: byRef, status: "5.2.2" })).toMatchObject({ thread_history_id: byRef, thread_match: "header", sort_status: "sorted" });
      expect(await status(byRef)).toBe("not_delivered");
      // Another company's X-Tolra-Ref never matches.
      expect((await store(db, B, { kind: "bounce", tolraRef: byRef, status: "5.1.1" })).thread_history_id).toBeNull();
      // A bounce's own ids come before References copied from the chain (review #772 S2): the earlier, delivered e-mail is never marked.
      const delivered = await sent(db, A, "invoice", invoice, "Invoice INV-P184G", { internet: "<tolra-g1@acme-test.example>", minutesAgo: 60 });
      const failed = await sent(db, A, "invoice", invoice, "RE: Invoice INV-P184G", { internet: "<tolra-g2@acme-test.example>" });
      expect(await store(db, A, { kind: "bounce", refs: ["<tolra-g1@acme-test.example>"], originalMessageId: "<tolra-g2@acme-test.example>", status: "5.1.1" }))
        .toMatchObject({ thread_history_id: failed, sort_status: "sorted" });
      expect(await status(failed)).toBe("not_delivered");
      expect(await status(delivered)).toBeNull();
      // References alone: only the LAST id counts (the failed e-mail's own). A chain where only an EARLIER id is ours marks nothing (review
      // #772, ChatGPT 2); one whose last id is ours marks that one and never the earlier one.
      const earlier = await sent(db, A, "invoice", invoice, "Invoice INV-P184J", { internet: "<tolra-j1@acme-test.example>", minutesAgo: 60 });
      const chainOnly = await store(db, A, { kind: "bounce", refs: ["<tolra-j1@acme-test.example>", "<not-ours@elsewhere.example>"], status: "5.1.1" });
      expect(chainOnly.thread_history_id).toBeNull();
      expect(await status(earlier)).toBeNull();
      const last = await sent(db, A, "invoice", invoice, "RE: Invoice INV-P184J", { internet: "<tolra-j2@acme-test.example>" });
      expect(await store(db, A, { kind: "bounce", refs: ["<tolra-j1@acme-test.example>", "<tolra-j2@acme-test.example>"], status: "5.1.1" }))
        .toMatchObject({ thread_history_id: last, thread_match: "message_id", sort_status: "sorted" });
      expect(await status(last)).toBe("not_delivered");
      expect(await status(earlier)).toBeNull();
      // Only a real DSN code is permanent (review #772 S3): "5.12.34" (from an IP address) is not, so nothing is marked.
      const ipCase = await sent(db, A, "invoice", invoice, "Invoice INV-P184H", { internet: "<tolra-h@acme-test.example>" });
      expect(await store(db, A, { kind: "bounce", inReplyTo: "<tolra-h@acme-test.example>", status: "5.12.34" })).toMatchObject({ thread_history_id: ipCase, sort_status: "to_sort" });
      expect(await status(ipCase)).toBeNull();

      // Found by the subject (to the failed recipient) or the conversation only: never marked, to sort.
      const bySubject = await sent(db, A, "invoice", invoice, "Invoice INV-P184B", {});
      const bounce2 = await store(db, A, { kind: "bounce", from: "postmaster@acme-test.example", subject: "Undeliverable: Invoice INV-P184B", threadSubject: "Invoice INV-P184B", failedRecipient: "buyer@acme.example", status: "5.1.1" });
      expect(bounce2).toMatchObject({ thread_history_id: bySubject, thread_match: "subject", sort_status: "to_sort" });
      expect(await status(bySubject)).toBeNull();
      // ... and without the failed recipient, the subject alone finds nothing.
      expect((await store(db, A, { kind: "bounce", threadSubject: "Invoice INV-P184B", status: "5.1.1" })).thread_history_id).toBeNull();
      const byConv = await sent(db, A, "invoice", invoice, "Invoice INV-P184C", { conversation: "CONV-I" });
      expect(await store(db, A, { kind: "bounce", conversation: "CONV-I", status: "5.1.1" })).toMatchObject({ thread_history_id: byConv, thread_match: "conversation", sort_status: "to_sort" });
      expect(await status(byConv)).toBeNull();
      // A bounce for mail Tolra didn't send: ignored, nothing marked.
      expect((await store(db, A, { kind: "bounce", from: "postmaster@acme-test.example", subject: "Undeliverable: hello", status: "5.1.1" })).sort_status).toBe("ignored");

      // A customer's reply to the invoice: linked to the invoice, not an RFQ.
      const invReply = await store(db, A, { kind: "remittance", subject: "RE: Invoice INV-P184", inReplyTo: "<tolra-i@acme-test.example>" });
      expect((await db.query("SELECT linked_invoice_id, link_status, rfq_id FROM public.inbound_emails WHERE id=$1", [invReply.inbound_email_id])).rows[0])
        .toEqual({ linked_invoice_id: invoice, link_status: "auto", rfq_id: null });

      // 125's manual link to a quote on that e-mail works: the quote link replaces the automatic invoice link (review #772 M2).
      expect(await as(db, A, "SELECT public.link_inbound_email($1,'quote',$2,NULL,'manual') AS v", [invReply.inbound_email_id, quote])).toMatchObject({ ok: true });
      expect((await db.query("SELECT linked_invoice_id, linked_quote_id, link_status FROM public.inbound_emails WHERE id=$1", [invReply.inbound_email_id])).rows[0])
        .toEqual({ linked_invoice_id: null, linked_quote_id: quote, link_status: "manual" });

      // Bounces and the invoice reply above made no RFQ (only the CONV-P opener did, since rfqsBeforeConv).
      const rfqsBeforeIgnored = await rfqs(A);
      expect(rfqsBeforeIgnored).toBe(rfqsBeforeConv + 1);

      // Auto-replies and system mail: kept, ignored, never an RFQ, never linked.
      const ooo = await store(db, A, { kind: "auto_reply", subject: "Automatic reply: Quote QUO-P184", conversation: "CONV-Q" });
      expect(ooo).toMatchObject({ rfq_id: null, sort_status: "ignored" });
      expect((await db.query("SELECT linked_quote_id, answers_history_id FROM public.inbound_emails WHERE id=$1", [ooo.inbound_email_id])).rows[0])
        .toEqual({ linked_quote_id: null, answers_history_id: null });
      expect((await store(db, A, { kind: "system", from: "no-reply@microsoft.example" })).sort_status).toBe("ignored");

      // Unsure, no thread: to sort, no RFQ.
      const unsure = await store(db, A, { kind: "unsure", from: "someone@else.example", subject: "Hi" });
      expect(unsure).toMatchObject({ rfq_id: null, sort_status: "to_sort" });
      expect(await rfqs(A)).toBe(rfqsBeforeIgnored);

      // A conversation id longer than the column allows is cut to 512, never refused (the message is still stored).
      const longConv = await store(db, A, { kind: "unsure", from: "someone@else.example", conversation: `CONV-${"x".repeat(600)}` });
      expect(longConv.inserted).toBe(true);
      expect((await db.query("SELECT char_length(conversation_id) AS n FROM public.inbound_emails WHERE id=$1", [longConv.inbound_email_id])).rows[0].n).toBe(512);

      // Another company's sent mail never matches: B's reply with A's ids is a new RFQ in B.
      const other = await store(db, B, { kind: "rfq", conversation: "CONV-Q", inReplyTo: "<tolra-q@acme-test.example>" });
      expect(other.thread_history_id).toBeNull();
      expect(other.rfq_id).not.toBeNull();

      // Browser roles cannot run the server functions; the thread guard is in place.
      for (const fn of [V2_SIG, "public.record_sent_ids(uuid,uuid,text,text,text)", "public.inbox_flow_on(uuid)"]) {
        expect((await db.query("SELECT has_function_privilege('authenticated',$1,'EXECUTE') AS a, has_function_privilege('anon',$1,'EXECUTE') AS b", [fn])).rows[0]).toEqual({ a: false, b: false });
      }
      for (const fn of ["public.sort_inbound_email(uuid,text)", "public.clear_not_delivered(uuid)"]) {
        expect((await db.query("SELECT has_function_privilege('anon',$1,'EXECUTE') AS a", [fn])).rows[0].a).toBe(false);
      }
      expect((await db.query("SELECT count(*)::int AS n FROM pg_trigger WHERE tgname='zz_email_history_thread_guard' AND NOT tgisinternal")).rows[0].n).toBe(1);

      // The guard refuses a browser user's change to the thread columns (review #772 M4); the row is unchanged. Other columns still update.
      await db.query("UPDATE public.email_history SET delivery_status='not_delivered', delivery_reason='Mailbox not found', bounce_email_id=$2 WHERE id=$1", [invMail, bounce.inbound_email_id]);
      for (const change of ["delivery_status = NULL", "delivery_reason = 'x'", "internet_message_id = '<forged@x>'", "conversation_id = 'X'", "sent_message_id = 'X'", "bounce_email_id = NULL"]) {
        expect(await as(db, A, `UPDATE public.email_history SET ${change} WHERE id=$1 RETURNING id AS v`, [invMail]), change).toMatchObject({ ok: false, code: "42501" });
      }
      expect((await db.query("SELECT delivery_status, internet_message_id FROM public.email_history WHERE id=$1", [invMail])).rows[0])
        .toEqual({ delivery_status: "not_delivered", internet_message_id: "<tolra-i@acme-test.example>" });
      expect(await as(db, A, "UPDATE public.email_history SET subject = subject WHERE id=$1 RETURNING id AS v", [invMail])).toMatchObject({ ok: true });

      // A person sorts (review #772 M4): Make RFQ (once), Ignore, Back to sort; refused for another company's e-mail, a bad action, the switch off.
      const sortRow = async (id: string) => (await db.query("SELECT sort_status, rfq_id FROM public.inbound_emails WHERE id=$1", [id])).rows[0];
      const rfqsBefore = await rfqs(A);
      const made = await as(db, A, "SELECT public.sort_inbound_email($1,'make_rfq') AS v", [unsure.inbound_email_id]);
      expect(made).toMatchObject({ ok: true, value: { sort_status: "sorted" } });
      expect(await rfqs(A)).toBe(rfqsBefore + 1);
      expect((await sortRow(unsure.inbound_email_id!)).rfq_id).toBe((made as unknown as { value: { rfq_id: string } }).value.rfq_id);
      expect(await as(db, A, "SELECT public.sort_inbound_email($1,'make_rfq') AS v", [unsure.inbound_email_id])).toMatchObject({ ok: true });
      expect(await rfqs(A)).toBe(rfqsBefore + 1); // already an RFQ: nothing new
      expect(await as(db, A, "SELECT public.sort_inbound_email($1,'ignore') AS v", [unsure.inbound_email_id])).toMatchObject({ ok: true, value: { sort_status: "ignored" } });
      expect((await sortRow(unsure.inbound_email_id!)).sort_status).toBe("ignored");
      expect(await as(db, A, "SELECT public.sort_inbound_email($1,'to_sort') AS v", [unsure.inbound_email_id])).toMatchObject({ ok: true, value: { sort_status: "to_sort" } });
      expect((await db.query("SELECT count(*)::int AS n FROM security_audit.audit_log WHERE organization_id=$1 AND action='SORT_INBOUND_EMAIL'", [A])).rows[0].n).toBe(4);
      expect(await as(db, B, "SELECT public.sort_inbound_email($1,'ignore') AS v", [unsure.inbound_email_id])).toMatchObject({ ok: false, code: "P0002" });
      expect(await as(db, A, "SELECT public.sort_inbound_email($1,'delete') AS v", [unsure.inbound_email_id])).toMatchObject({ ok: false, code: "22023" });
      const offMail = (await db.query<{ id: string }>("INSERT INTO public.inbound_emails(organization_id,graph_message_id,from_address,subject,received_at) VALUES($1,$2,'x@y.example','s',now()) RETURNING id", [OFF, randomUUID()])).rows[0].id;
      expect(await as(db, OFF, "SELECT public.sort_inbound_email($1,'ignore') AS v", [offMail])).toMatchObject({ ok: false, code: "42501", hint: "switch_off" });

      // record_sent_ids: this company's row only, never overwrites, nothing with the switch off.
      const offMailSent = await sent(db, OFF, "quote", randomUUID(), "Quote off", {});
      expect((await db.query("SELECT public.record_sent_ids($1,$2,'<off@y>','CONV-OFF',NULL) AS ok", [OFF, offMailSent])).rows[0].ok).toBe(false);
      expect((await db.query("SELECT internet_message_id FROM public.email_history WHERE id=$1", [offMailSent])).rows[0].internet_message_id).toBeNull();
      const fresh = await sent(db, A, "quote", quote, "Quote QUO-P184 again", {});
      expect((await db.query("SELECT public.record_sent_ids($1,$2,'<x@y>','CONV-X','AAMk1') AS ok", [B, fresh])).rows[0].ok).toBe(false);
      expect((await db.query("SELECT public.record_sent_ids($1,$2,'<x@y>','CONV-X','AAMk1') AS ok", [A, fresh])).rows[0].ok).toBe(true);
      await db.query("SELECT public.record_sent_ids($1,$2,'<other@y>','CONV-OTHER',NULL)", [A, fresh]);
      expect((await db.query("SELECT internet_message_id, conversation_id, sent_message_id FROM public.email_history WHERE id=$1", [fresh])).rows[0])
        .toEqual({ internet_message_id: "<x@y>", conversation_id: "CONV-X", sent_message_id: "AAMk1" });

      // Rollback: p184's automatic links go back to no link; a person's link stays; everything p184 added is gone, 127 still works;
      // a second rollback and a re-apply are clean.
      await db.query(ROLLBACK);
      expect((await db.query("SELECT linked_quote_id, link_status FROM public.inbound_emails WHERE id=$1", [reply.inbound_email_id])).rows[0])
        .toEqual({ linked_quote_id: null, link_status: null });
      expect((await db.query("SELECT linked_quote_id, link_status FROM public.inbound_emails WHERE id=$1", [invReply.inbound_email_id])).rows[0])
        .toEqual({ linked_quote_id: quote, link_status: "manual" });
      await db.query(ROLLBACK);
      expect((await db.query("SELECT to_regprocedure($1) IS NULL AS gone", [V2_SIG])).rows[0].gone).toBe(true);
      expect((await db.query("SELECT to_regprocedure('public.clear_not_delivered(uuid)') IS NULL AS gone")).rows[0].gone).toBe(true);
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
