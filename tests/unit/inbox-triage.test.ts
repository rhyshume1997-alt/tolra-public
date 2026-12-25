/**
 * Inbox triage (plan "email to invoice", PR 1): the pure classifier (lib/integrations/microsoft/inbox-triage.ts) and how the inbox check
 * stores triaged mail with the company switch on (lib/integrations/microsoft/inbox.ts: recordTriagedForCompany, listMyInbox threaded).
 * Graph and the database are faked; nothing reaches the network. Samples are synthetic, shaped on the live test of 7 Dec 2026 (the
 * "Undeliverable: Invoice INV-0001" bounce that became an RFQ). Must not change: a bounce, auto-reply or system mail never becomes an RFQ
 * (with p184), and no email the check reads is ever skipped: every one is stored under its label.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { INBOX_FLOW_ON_MARKER, inboxFlowEnabled, inboxFlowOnFor } from "@/lib/integrations/microsoft/inbox-flow-switch";
import { INBOX_KINDS, NEVER_RFQ_KINDS, type ThreadFields, bounceFacts, bounceReason, bounceStatus, newMessageText, readThreadFields, reportDsn, threadSubject, triageMessage } from "@/lib/integrations/microsoft/inbox-triage";
import { type InboxMessage, listMyInbox, loadTriageContext, pollMailbox, recordTriagedForCompany, resumeMatchesMode, SHORT_COPY_NOTE, shortCopy, storableMessage } from "@/lib/integrations/microsoft/inbox";

const thread = (headers: Record<string, string>, extra: Partial<ThreadFields> = {}): ThreadFields =>
  ({ conversationId: null, inReplyTo: null, references: [], headers, ...extra });
const kind = (m: Parameters<typeof triageMessage>[0], ctx?: Parameters<typeof triageMessage>[1]) => triageMessage(m, ctx).kind;
type InboxKindName = (typeof INBOX_KINDS)[number];

describe("triage: the kinds", () => {
  it("are exactly proposal p184's list, and bounces, auto-replies and system mail are the never-an-RFQ kinds", () => {
    const sql = readFileSync(path.resolve(__dirname, "../../supabase/proposals/p184_inbox_threading.sql"), "utf8");
    expect(sql).toContain(`kind IN (${INBOX_KINDS.map((k) => `'${k}'`).join(", ")})`);
    expect([...NEVER_RFQ_KINDS].sort()).toEqual(["auto_reply", "bounce", "system"]);
  });
});

describe("triage: bounces", () => {
  it("the live sample: a Microsoft non-delivery report for an invoice is a bounce with the invoice's subject and a plain reason", () => {
    const t = triageMessage({
      subject: "Undeliverable: Invoice INV-0001 from Tolra Test Workshop",
      from: "MicrosoftExchange329e71ec88ae4615bbc36ab6ce41109e@tolratest.onmicrosoft.com",
      bodyText: "Your message to accounts@acme-test.example couldn't be delivered.\nRemote server returned '550 5.1.1 RESOLVER.ADR.RecipNotFound; not found'",
    });
    expect(t).toEqual({ kind: "bounce", reason: "delivery failure report", threadSubject: "Invoice INV-0001 from Tolra Test Workshop", bounceReason: "Mailbox not found",
                        bounceStatus: "5.1.1", failedRecipient: "accounts@acme-test.example", originalMessageId: null, tolraRef: null });
  });
  it("by the report content type, the postmaster sender, or an empty return path", () => {
    expect(kind({ subject: "Hello", from: "a@b.example", bodyText: "", thread: thread({ "content-type": "multipart/report; report-type=delivery-status; boundary=x" }) })).toBe("bounce");
    expect(kind({ subject: "Delivery failure", from: "postmaster@acme.example", bodyText: "" })).toBe("bounce");
    expect(kind({ subject: "Mail delivery failed: returning message to sender", from: "mailer-daemon@host.example", bodyText: "" })).toBe("bounce");
    expect(kind({ subject: "Returned mail: your message", from: "x@y.example", bodyText: "", thread: thread({ "return-path": "<>" }) })).toBe("bounce");
  });
  it("plain reasons from the status code or the wording", () => {
    expect(bounceReason("550 5.1.10 RecipientNotFound")).toBe("Mailbox not found");
    expect(bounceReason("552 5.2.2 mailbox full")).toBe("Mailbox full");
    expect(bounceReason("550 5.7.1 Service unavailable; client blocked")).toBe("Rejected by the receiving server");
    expect(bounceReason("451 4.4.0 retry")).toBe("Delayed: the receiving server will try again");
    expect(bounceReason("The email address you entered couldn't be found")).toBe("Not delivered");
    expect(bounceReason("The recipient address was not found")).toBe("Mailbox not found");
    expect(bounceReason(null)).toBe("Not delivered");
  });
});

describe("triage: automatic replies and system mail", () => {
  it("out-of-office by subject or by header; Auto-Submitted: no is a person", () => {
    expect(kind({ subject: "Automatic reply: Quote QUO-0012", from: "buyer@acme.example", bodyText: "I'm away" })).toBe("auto_reply");
    expect(kind({ subject: "Out of Office: RFQ", from: "buyer@acme.example", bodyText: "" })).toBe("auto_reply");
    expect(kind({ subject: "Thanks", from: "buyer@acme.example", bodyText: "", thread: thread({ "auto-submitted": "auto-replied" }) })).toBe("auto_reply");
    expect(kind({ subject: "Thanks", from: "buyer@acme.example", bodyText: "", thread: thread({ "x-autoreply": "yes" }) })).toBe("auto_reply");
    expect(kind({ subject: "Request for quote", from: "buyer@acme.example", bodyText: "", thread: thread({ "auto-submitted": "no" }) })).toBe("rfq");
  });
  it("Microsoft and no-reply senders, mailing lists, the company's own mailbox and a missing sender are system mail", () => {
    expect(kind({ subject: "Your Microsoft 365 trial", from: "microsoft365@email.microsoft.com", bodyText: "" })).toBe("system");
    expect(kind({ subject: "Security alert", from: "account-security-noreply@accountprotection.microsoft.com", bodyText: "" })).toBe("system");
    expect(kind({ subject: "Your order", from: "no-reply@shop.example", bodyText: "" })).toBe("system");
    expect(kind({ subject: "Newsletter: CNC news", from: "news@tools.example", bodyText: "machining" })).toBe("system");
    expect(kind({ subject: "Spring offers", from: "sales@vendor.example", bodyText: "", thread: thread({ "list-unsubscribe": "<mailto:u@x>" }) })).toBe("system");
    expect(kind({ subject: "Spring offers", from: "sales@vendor.example", bodyText: "", thread: thread({ precedence: "bulk" }) })).toBe("system");
    expect(kind({ subject: "Quote", from: "office@workshop.example", bodyText: "" }, { ownAddresses: ["Office@Workshop.example"] })).toBe("system");
    expect(kind({ subject: "Hello", from: null, bodyText: "" })).toBe("system");
    // ChatGPT re-review of #773 M1: request wording from bulk mail or a missing sender is never hidden; a person sorts it
    expect(kind({ subject: "Quote please", from: "sales@vendor.example", bodyText: "", thread: thread({ precedence: "bulk" }) })).toBe("unsure");
    expect(kind({ subject: "Quote", from: null, bodyText: "" })).toBe("unsure");
  });
});

describe("triage: people", () => {
  it("a supplier's address is supplier mail (invoice, delivery note, certificate, quote or other), unless it is also a customer's", () => {
    const sup = { supplierEmails: ["accounts@steel.example"] };
    const from = "accounts@steel.example";
    expect(kind({ subject: "Invoice 5512", from, bodyText: "" }, sup)).toBe("supplier_invoice");
    expect(kind({ subject: "Statement of account November", from, bodyText: "" }, sup)).toBe("supplier_invoice");
    expect(kind({ subject: "Your order 8812", from, bodyText: "Please find attached our delivery note." }, sup)).toBe("supplier_delivery_note");
    expect(kind({ subject: "Goods despatched", from, bodyText: "" }, sup)).toBe("supplier_delivery_note");
    expect(kind({ subject: "Certs for PO-0042", from, bodyText: "Mill certificates to EN 10204 3.1 attached" }, sup)).toBe("material_cert");
    expect(kind({ subject: "C of C for your order", from, bodyText: "" }, sup)).toBe("material_cert");
    expect(kind({ subject: "Quotation Q-991", from, bodyText: "Lead time 2 weeks" }, sup)).toBe("supplier_quote");
    expect(kind({ subject: "Price increase", from, bodyText: "Please find our price list for 2027" }, sup)).toBe("supplier_quote");
    expect(kind({ subject: "Christmas opening hours", from, bodyText: "" }, sup)).toBe("supplier");
    expect(kind({ subject: "RFQ 10 off", from: "both@x.example", bodyText: "" }, { supplierEmails: ["both@x.example"], customerEmails: ["both@x.example"] })).toBe("unsure"); // held for both sides: a person decides (acceptance F17)
  });
  it("complaints, acceptances, chasers and drawing revisions from customers", () => {
    const cust = { customerEmails: ["buyer@acme.example"] };
    const from = "buyer@acme.example";
    expect(kind({ subject: "RE: Delivery of PO 4471", from, bodyText: "These parts are out of tolerance on the bore, we are rejecting the batch." }, cust)).toBe("complaint");
    expect(kind({ subject: "NCR 0042", from, bodyText: "" }, cust)).toBe("complaint");
    expect(kind({ subject: "RE: Quote QUO-0012", from, bodyText: "We accept your quote, please go ahead." }, cust)).toBe("acceptance");
    expect(kind({ subject: "RE: Quote QUO-0012", from, bodyText: "Happy to proceed with this." }, cust)).toBe("acceptance");
    expect(kind({ subject: "Order 4471", from, bodyText: "Any update on our order? When can we expect delivery?" }, cust)).toBe("chaser");
    expect(kind({ subject: "Where is my order", from, bodyText: "" }, cust)).toBe("chaser");
    expect(kind({ subject: "Bracket 1102", from, bodyText: "Please see the updated drawing attached, now Rev C." }, cust)).toBe("drawing_revision");
    expect(kind({ subject: "Bracket 1102 drawing rev D", from, bodyText: "" }, cust)).toBe("drawing_revision");
  });
  it("only the top of the message decides: wording in the quoted history below does not", () => {
    const quoted = `${"Thanks, see you Tuesday.\n".repeat(80)}\n> We accept your quote, please go ahead.`;
    expect(kind({ subject: "RE: Visit", from: "buyer@acme.example", bodyText: quoted })).toBe("reply");
  });
  it("supplier kinds are only for supplier senders: a customer's invoice query is a reply, not a supplier invoice", () => {
    expect(kind({ subject: "RE: Invoice INV-0001", from: "ap@acme.example", bodyText: "Can you resend with our PO number?" })).toBe("reply");
  });
  it("remittances and customer POs", () => {
    expect(kind({ subject: "Remittance Advice", from: "ap@acme.example", bodyText: "INV-0001 £120.00" })).toBe("remittance");
    expect(kind({ subject: "INV-0001", from: "ap@acme.example", bodyText: "We have paid this today by BACS." })).toBe("remittance");
    expect(kind({ subject: "Purchase Order 4471 for QUO-0012", from: "buyer@acme.example", bodyText: "" })).toBe("customer_po");
    expect(kind({ subject: "PO 44712", from: "buyer@acme.example", bodyText: "" })).toBe("customer_po");
    expect(kind({ subject: "Go ahead", from: "buyer@acme.example", bodyText: "Please proceed, our PO number: AC-7781" }, { customerEmails: ["buyer@acme.example"] })).toBe("customer_po");
  });
  it("a reply by subject or by In-Reply-To", () => {
    expect(kind({ subject: "RE: Quote QUO-0012", from: "buyer@acme.example", bodyText: "Looks good" })).toBe("reply");
    expect(kind({ subject: "Question", from: "buyer@acme.example", bodyText: "", thread: thread({}, { inReplyTo: "<tolra-1@x>" }) })).toBe("reply");
  });
  it("an RFQ by its wording, an attachment or a known customer; anything else is unsure (a person sorts it), never dropped", () => {
    expect(kind({ subject: "Request for quote: 10 off bracket", from: "new@buyer.example", bodyText: "" })).toBe("rfq");
    expect(kind({ subject: "New part", from: "new@buyer.example", bodyText: "Can you machine these in 6082? Qty 50" })).toBe("rfq");
    expect(kind({ subject: "Hello", from: "new@buyer.example", bodyText: "", hasAttachments: true })).toBe("rfq");
    expect(kind({ subject: "Hi", from: "buyer@acme.example", bodyText: "" }, { customerEmails: ["buyer@acme.example"] })).toBe("rfq");
    expect(kind({ subject: "Hello there", from: "someone@else.example", bodyText: "Are you free for a call?" })).toBe("unsure");
  });
});

describe("triage: thread fields and subjects", () => {
  it("keeps only the listed headers, the first In-Reply-To id and at most 50 references", () => {
    const refs = Array.from({ length: 60 }, (_, i) => `<r${i}@x>`).join(" ");
    const t = readThreadFields({
      conversationId: " AAQk-conv ",
      internetMessageHeaders: [
        { name: "In-Reply-To", value: "<tolra-1@acme.example>" }, { name: "References", value: refs }, { name: "Auto-Submitted", value: "auto-replied" },
        { name: "Received", value: "from secret.host" }, { name: "Authentication-Results", value: "spf=pass" }, { name: "X-MS-Exchange-Organization-AuthAs", value: "Anonymous" },
      ],
    });
    expect(t.conversationId).toBe("AAQk-conv");
    expect(t.inReplyTo).toBe("<tolra-1@acme.example>");
    expect(t.references).toHaveLength(50);
    expect(t.references[49]).toBe("<r59@x>");
    expect(Object.keys(t.headers).sort()).toEqual(["auto-submitted", "in-reply-to", "references"]);
    expect(readThreadFields({})).toEqual({ conversationId: null, inReplyTo: null, references: [], headers: {} });
  });
  it("takes reply, forward, bounce and auto-reply prefixes off, however many", () => {
    expect(threadSubject("RE: FW: Undeliverable: Invoice INV-0001")).toBe("Invoice INV-0001");
    expect(threadSubject("Automatic reply: Quote QUO-0012")).toBe("Quote QUO-0012");
    expect(threadSubject("[EXT] RE: Quote QUO-0012")).toBe("Quote QUO-0012");
    expect(threadSubject("Quote QUO-0012")).toBe("Quote QUO-0012");
    expect(threadSubject("  ")).toBeNull();
  });
});

describe("the company switch", () => {
  it("is the exact marker; anything else, no row or a read failure is off", async () => {
    expect(INBOX_FLOW_ON_MARKER).toBe("inbox-flow:on");
    expect(inboxFlowEnabled(["inbox-flow:on"])).toBe(true);
    for (const v of [[], ["Inbox-flow:on"], ["inbox-flow:on "], ["reports:on"], null, undefined]) expect(inboxFlowEnabled(v as string[] | null)).toBe(false);
    const settings = (data: unknown, error: unknown = null) => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data, error }) }) }) }) }) as unknown as SupabaseClient;
    expect(await inboxFlowOnFor(settings({ hidden_nav: ["inbox-flow:on"] }), "org")).toBe(true);
    expect(await inboxFlowOnFor(settings(null), "org")).toBe(false);
    expect(await inboxFlowOnFor(settings(null, { code: "42501" }), "org")).toBe(false);
    expect(await inboxFlowOnFor({ from: () => { throw new Error("down"); } } as unknown as SupabaseClient, "org")).toBe(false);
  });
});

// ---- Storing triaged mail (switch on) -------------------------------------------------------------------------------------------------
const ORG = "aaaaaaaa-0000-4000-8000-00000000000a";
const msg = (id: string, subject: string, from = "buyer@acme.example", thread?: ThreadFields): InboxMessage => ({
  id, internetMessageId: `<${id}@mail>`, subject, from, fromName: "Buyer", receivedAt: "2026-12-07T10:00:00Z", bodyPreview: "p", bodyText: "b",
  isRead: false, parentFolderId: null, hasAttachments: false, ...(thread ? { thread } : {}),
});

/** `rules`: p200's apply_inbox_rules_server answers (kept out of `calls`, which counts how messages are stored); `ruleCalls` lists them. */
function fakeService(v2: (args: Record<string, unknown>) => { data?: unknown; error?: unknown }, rules: { error?: unknown } = {}) {
  const calls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const ruleCalls: Array<Record<string, unknown>> = [];
  const service = {
    rpc: async (fn: string, args: Record<string, unknown>) => {
      if (fn === "apply_inbox_rules_server") { ruleCalls.push(args); return { data: { hidden: 0, kind_set: 0 }, error: rules.error ?? null }; }
      calls.push({ fn, args });
      if (fn === "mailbox_record_inbound_v2") {
        const r = v2(args);
        return { data: r.data ?? null, error: r.error ?? null };
      }
      if (fn === "mailbox_record_inbound") return { data: { inserted: true, inbound_email_id: `legacy-${args.p_graph_message_id}`, rfq_id: "rfq" }, error: null };
      return { data: null, error: null };
    },
  } as unknown as SupabaseClient;
  return { service, calls, ruleCalls };
}

describe("storing triaged mail (inbox flow on)", () => {
  it("p200: a newly stored message goes through the company's rules; a duplicate does not; without p200 it stops asking and the check goes on", async () => {
    const dup = fakeService((a) => ({ data: { inserted: a.p_graph_message_id !== "m2", inbound_email_id: `ie-${a.p_graph_message_id}` } }));
    const store = recordTriagedForCompany(dup.service, ORG, {});
    await store(msg("m1", "Quote request")); await store(msg("m2", "Quote request")); await store(msg("m3", "Quote request"));
    expect(dup.ruleCalls).toEqual([{ p_org: ORG, p_email: "ie-m1" }, { p_org: ORG, p_email: "ie-m3" }]);
    const none = fakeService((a) => ({ data: { inserted: true, inbound_email_id: `ie-${a.p_graph_message_id}` } }), { error: { code: "PGRST202", message: "Could not find the function" } });
    const s2 = recordTriagedForCompany(none.service, ORG, {});
    expect(await s2(msg("m1", "Quote request"))).toMatchObject({ inserted: true });
    await s2(msg("m2", "Quote request"));
    expect(none.ruleCalls).toHaveLength(1); // not asked again once the database says it isn't there
    const boom = fakeService(() => ({ data: { inserted: true, inbound_email_id: "ie-1" } }), { error: { code: "XX000", message: "boom" } });
    expect(await recordTriagedForCompany(boom.service, ORG, {})(msg("m1", "Quote request"))).toMatchObject({ inserted: true });
  });

  it("with p184: every message goes through v2 with its kind, thread ids and the subject fallback; never 127", async () => {
    const { service, calls } = fakeService((a) => ({ data: { inserted: true, inbound_email_id: `ie-${a.p_graph_message_id}` } }));
    const record = recordTriagedForCompany(service, ORG, {});
    const t = thread({ "in-reply-to": "<tolra-9@x>" }, { conversationId: "CONV", inReplyTo: "<tolra-9@x>", references: ["<a@x>"] });
    expect(await record(msg("m1", "Undeliverable: Invoice INV-0001", "postmaster@acme.example"))).toEqual({ inserted: true, inboundEmailId: "ie-m1", kind: "bounce" });
    expect(await record(msg("m2", "RE: Quote QUO-0012", "buyer@acme.example", t))).toMatchObject({ kind: "reply" });
    expect(await record(msg("m3", "Request for quote"))).toMatchObject({ kind: "rfq" });
    expect(calls.map((c) => c.fn)).toEqual(["mailbox_record_inbound_v2", "mailbox_record_inbound_v2", "mailbox_record_inbound_v2"]);
    expect(calls[0].args).toMatchObject({ p_org: ORG, p_graph_message_id: "m1", p_kind: "bounce", p_thread_subject: "Invoice INV-0001", p_bounce_reason: "Not delivered" });
    expect(calls[1].args).toMatchObject({ p_kind: "reply", p_conversation_id: "CONV", p_in_reply_to: "<tolra-9@x>", p_reference_ids: ["<a@x>"], p_thread_subject: "Quote QUO-0012" });
    // a subject with no prefix taken off is never used to find a thread
    expect(calls[2].args).toMatchObject({ p_kind: "rfq", p_thread_subject: null, p_conversation_id: null, p_in_reply_to: null, p_reference_ids: null });
  });

  it("without p184: every message, machine mail included, is stored by 127 exactly as before (nothing dropped); v2 is asked once", async () => {
    const { service, calls } = fakeService(() => ({ error: { code: "PGRST202", message: "Could not find the function public.mailbox_record_inbound_v2" } }));
    const record = recordTriagedForCompany(service, ORG, {});
    expect(await record(msg("b1", "Undeliverable: Invoice INV-0001", "postmaster@acme.example"))).toEqual({ inserted: true, inboundEmailId: "legacy-b1", kind: "bounce" });
    expect(await record(msg("o1", "Automatic reply: Quote QUO-1"))).toEqual({ inserted: true, inboundEmailId: "legacy-o1", kind: "auto_reply" });
    expect(await record(msg("s1", "Your trial", "no-reply@microsoft.com"))).toEqual({ inserted: true, inboundEmailId: "legacy-s1", kind: "system" });
    expect(await record(msg("r1", "Request for quote"))).toEqual({ inserted: true, inboundEmailId: "legacy-r1", kind: "rfq" });
    expect(calls.map((c) => c.fn)).toEqual(["mailbox_record_inbound_v2", "mailbox_record_inbound", "mailbox_record_inbound", "mailbox_record_inbound", "mailbox_record_inbound"]);
  });

  it("the switch turned off in SQL mid-check falls back the same way; any other database error stops the check", async () => {
    const off = fakeService(() => ({ error: { code: "42501", hint: "switch_off", message: "switched off" } }));
    expect(await recordTriagedForCompany(off.service, ORG, {})(msg("r1", "Request for quote"))).toMatchObject({ inserted: true, inboundEmailId: "legacy-r1" });
    const broken = fakeService(() => ({ error: { code: "XX000", message: "boom" } }));
    await expect(recordTriagedForCompany(broken.service, ORG, {})(msg("r2", "Request for quote"))).rejects.toThrow();
    const refused = fakeService(() => ({ error: { code: "42501", hint: "mailbox_not_readable", message: "can't be read" } }));
    await expect(recordTriagedForCompany(refused.service, ORG, {})(msg("r3", "Request for quote"))).rejects.toThrow();
  });

  it("a threaded check reads the thread fields and stores every message; the cursor moves on", async () => {
    const urls: string[] = [];
    const page = { value: [
      { id: "g1", subject: "Undeliverable: Invoice INV-0001", from: { emailAddress: { address: "postmaster@acme.example" } }, receivedDateTime: "2026-12-07T09:00:00Z",
        conversationId: "CONV-1", internetMessageHeaders: [{ name: "Content-Type", value: "multipart/report; report-type=delivery-status" }, { name: "Received", value: "x" }] },
      { id: "g2", subject: "Request for quote", from: { emailAddress: { address: "buyer@acme.example" } }, receivedDateTime: "2026-12-07T09:05:00Z" },
    ] };
    const fetchImpl = (async (url: string) => { urls.push(String(url)); return new Response(JSON.stringify(page), { status: 200, headers: { "content-type": "application/json" } }); }) as typeof fetch;
    const { service } = fakeService(() => ({ error: { code: "PGRST202", message: "missing" } }));
    const saved: unknown[] = [];
    const out = await pollMailbox({ cursor: { checkpoint: "2026-12-07T08:00:00Z", nextLink: null }, accessToken: async () => "AT", threaded: true, fetchImpl,
      record: recordTriagedForCompany(service, ORG, {}), saveResult: async (r) => { saved.push(r); } });
    expect(new URL(urls[0]).searchParams.get("$select")).toBe("id,internetMessageId,subject,from,receivedDateTime,bodyPreview,body,isRead,parentFolderId,hasAttachments,conversationId,internetMessageHeaders");
    expect(out).toMatchObject({ read: 2, inserted: 2, duplicates: 0, error: null });
    expect(out).not.toHaveProperty("skipped");
    expect(out.stored.map((s) => [s.inboundEmailId, s.kind])).toEqual([["legacy-g1", "bounce"], ["legacy-g2", "rfq"]]);
    expect(saved).toEqual([{ error: null, nextLink: null, checkpoint: "2026-12-07T09:05:00Z" }]);
  });

  // Owner, 7 Dec 2026: "it should still read all emails". Every message the check reads is stored, whatever its label: bounces,
  // automatic replies, system and vendor mail are kept (and shown on the Inbox page under their label); a label only decides whether
  // it may become an RFQ. One sample per kind, through the real reader, with p184 and without it.
  const ALL_KINDS_CTX = { customerEmails: ["buyer@acme.example"], supplierEmails: ["accounts@steel.example"], ownAddresses: ["office@workshop.example"] };
  const graph = (id: string, subject: string, from: string | null, body = "", extra: Record<string, unknown> = {}) => ({
    id, subject, receivedDateTime: `2026-12-07T09:${String(10 + Number(id.slice(1))).padStart(2, "0")}:00Z`, body: { contentType: "text", content: body },
    ...(from ? { from: { emailAddress: { address: from } } } : {}), ...extra,
  });
  const ONE_OF_EACH: Array<[InboxKindName, ReturnType<typeof graph>]> = [
    ["rfq", graph("k1", "Request for quote: 10 off bracket", "new@buyer.example")],
    ["reply", graph("k2", "RE: Visit", "buyer@acme.example", "Thanks, see you Tuesday.")],
    ["customer_po", graph("k3", "Purchase Order 4471", "buyer@acme.example")],
    ["acceptance", graph("k4", "Quote QUO-0012", "buyer@acme.example", "We accept your quote, please go ahead.")],
    ["chaser", graph("k5", "Order 4471", "buyer@acme.example", "Any update on our order?")],
    ["complaint", graph("k6", "Parts", "buyer@acme.example", "These are out of tolerance.")],
    ["drawing_revision", graph("k7", "Bracket 1102", "buyer@acme.example", "Updated drawing attached.")],
    ["remittance", graph("k8", "Remittance Advice", "ap@acme.example")],
    ["supplier_quote", graph("k9", "Quotation Q-991", "accounts@steel.example")],
    ["supplier_invoice", graph("k10", "Invoice 5512", "accounts@steel.example")],
    ["supplier_delivery_note", graph("k11", "Your order", "accounts@steel.example", "Please find our delivery note.")],
    ["material_cert", graph("k12", "Mill certificates", "accounts@steel.example")],
    ["supplier", graph("k13", "Christmas opening hours", "accounts@steel.example")],
    ["bounce", graph("k14", "Undeliverable: Invoice INV-0001", "postmaster@acme.example", "550 5.1.1 not found")],
    ["auto_reply", graph("k15", "Automatic reply: Quote QUO-1", "buyer@acme.example")],
    ["system", graph("k16", "Your Microsoft 365 trial", "microsoft365@email.microsoft.com")],
    ["unsure", graph("k17", "Hello there", "someone@else.example", "Are you free for a call?")],
  ];
  for (const withP184 of [true, false]) {
    it(`no email is skipped by the import (${withP184 ? "with" : "without"} p184): one of each of the 17 kinds, all stored`, async () => {
      expect(ONE_OF_EACH.map(([k]) => k).sort()).toEqual([...INBOX_KINDS].sort());
      const fetchImpl = (async () => new Response(JSON.stringify({ value: ONE_OF_EACH.map(([, m]) => m) }), { status: 200 })) as typeof fetch;
      const { service, calls } = fakeService((a) => (withP184 ? { data: { inserted: true, inbound_email_id: `ie-${a.p_graph_message_id}` } } : { error: { code: "PGRST202", message: "missing" } }));
      const out = await pollMailbox({ cursor: { checkpoint: "2026-12-07T08:00:00Z", nextLink: null }, accessToken: async () => "AT", threaded: true, fetchImpl,
        record: recordTriagedForCompany(service, ORG, ALL_KINDS_CTX), saveResult: async () => {} });
      expect(out).toMatchObject({ read: 17, inserted: 17, duplicates: 0, error: null });
      expect(out.stored.map((s) => s.kind)).toEqual(ONE_OF_EACH.map(([k]) => k));
      const stores = calls.filter((c) => c.fn === (withP184 ? "mailbox_record_inbound_v2" : "mailbox_record_inbound")).map((c) => c.args.p_graph_message_id);
      expect(stores).toEqual(ONE_OF_EACH.map(([, m]) => m.id));
      if (withP184) expect(calls.filter((c) => c.fn === "mailbox_record_inbound_v2").map((c) => c.args.p_kind)).toEqual(ONE_OF_EACH.map(([k]) => k));
    });
  }

  it("with the switch off the reader asks Graph for exactly the fields it always did", async () => {
    const urls: string[] = [];
    const fetchImpl = (async (url: string) => { urls.push(String(url)); return new Response(JSON.stringify({ value: [{ id: "g", receivedDateTime: "2026-12-07T09:00:00Z", conversationId: "C" }] }), { status: 200 }); }) as typeof fetch;
    const { messages } = await listMyInbox("AT", { since: "2026-12-07T08:00:00Z" }, fetchImpl);
    expect(new URL(urls[0]).searchParams.get("$select")).toBe("id,internetMessageId,subject,from,receivedDateTime,bodyPreview,body,isRead,parentFolderId,hasAttachments");
    expect(messages[0]).not.toHaveProperty("thread");
  });
});

// Review #773 (Codex, reproduced by Claude): each must-fix and nice-to-have case, pinned. Letters are the review's repro table.
describe("review #773: the classifier's hard cases", () => {
  const ACME = { customerEmails: ["newsome@acme.example", "marketing@acme.example", "notifications@acme.example", "buyer@acme.example"] };

  it("M1 (A, B, D): a known customer's address is read before the machine-sender rules, and only whole local parts are machines", () => {
    expect(kind({ subject: "Quote please", from: "newsome@acme.example", bodyText: "Can you quote 10 off the attached?" }, ACME)).toBe("rfq");
    expect(kind({ subject: "Purchase order 4471", from: "marketing@acme.example", bodyText: "PO attached" }, ACME)).toBe("customer_po");
    expect(kind({ subject: "Purchase order 4472", from: "notifications@acme.example", bodyText: "PO attached" }, ACME)).toBe("customer_po");
    // not a customer: "newsome@" and "newsdesk@" are people; "news@", "news-uk@" and "noreply+x@" are machines
    expect(kind({ subject: "Quote please", from: "newsome@other.example", bodyText: "Can you quote 10 off?" })).toBe("rfq");
    expect(kind({ subject: "Quote please", from: "newsdesk@other.example", bodyText: "Can you quote 10 off?" })).toBe("rfq");
    for (const from of ["news@tools.example", "news-uk@tools.example", "noreply+abc@shop.example", "notifications@github.example"]) {
      expect(kind({ subject: "This week's update", from, bodyText: "New features this week." }), from).toBe("system");
      // request wording from them is never hidden (ChatGPT re-review of #773 M1): a person sorts it
      expect(kind({ subject: "Quote please", from, bodyText: "price" }), from).toBe("unsure");
    }
  });

  it("M2 (C): Auto-Submitted auto-generated (ERP mail) is read normally; only auto-replied is an automatic reply; the first token counts", () => {
    expect(kind({ subject: "Purchase order 185", from: "erp@acme.example", bodyText: "Please supply", thread: thread({ "auto-submitted": "auto-generated" }) }, ACME)).toBe("customer_po");
    expect(kind({ subject: "Request for quote 22", from: "erp@acme.example", bodyText: "Quote 10 off", thread: thread({ "auto-submitted": "auto-generated" }) })).toBe("rfq");
    expect(kind({ subject: "Request for quote", from: "buyer@acme.example", bodyText: "", thread: thread({ "auto-submitted": "no; x-comment=hand written" }) })).toBe("rfq");
    expect(kind({ subject: "Thanks", from: "buyer@acme.example", bodyText: "", thread: thread({ "auto-submitted": "Auto-Replied; x=1" }) })).toBe("auto_reply");
  });

  it("M3 (E, F, G): quoted history, a signature and a legal footer never decide the label", () => {
    // E: "Thanks." above our quoted quote is not an acceptance
    expect(kind({ subject: "RE: Quote QUO-0012", from: "buyer@acme.example", bodyText: "Thanks.\n\n> We accept your quote, please go ahead" })).toBe("reply");
    expect(kind({ subject: "RE: Quote QUO-0012", from: "buyer@acme.example", bodyText: "Thanks.\n\nFrom: Workshop <office@workshop.example>\nSent: Monday\nPlease go ahead and let us know if you accept" })).toBe("reply");
    // F: a reply quoting our "If this has been paid..." is not a remittance
    expect(kind({ subject: "RE: Invoice INV-0042", from: "buyer@acme.example", bodyText: "Can you send a copy?\n\nOn 3 Dec 2026, at 10:12, Workshop wrote:\n> If this has been paid, please ignore this reminder." })).toBe("reply");
    // G: an RFQ whose footer says the e-mail "may not be used to confirm an order" is an RFQ
    expect(kind({ subject: "Enquiry", from: "buyer@acme.example", bodyText: "Please quote 25 off the attached drawing.\n\nKind regards\nJo\n\nThis email may not be used to confirm an order unless signed." })).toBe("rfq");
    // the sender's own words still count
    expect(kind({ subject: "RE: Quote QUO-0012", from: "buyer@acme.example", bodyText: "We accept your quote, please go ahead.\n\n> Quote QUO-0012" })).toBe("acceptance");
    expect(newMessageText("Thanks.\n> quoted")).toBe("Thanks.");
    expect(newMessageText("Please quote 10 off.\nKind regards\nJo\nDISCLAIMER: confidential")).toBe("Please quote 10 off.\n");
    // a bare forward (no new words) is read in full
    expect(newMessageText("---------- Forwarded message ---------\nPO 4471 attached")).toContain("PO 4471 attached");
  });

  it("M4 (H): a 4.x.x delay is not a bounce; a 5.x.x failure is, with what the report names", () => {
    const delay = triageMessage({ subject: "Delivery delayed: Invoice INV-0042", from: "postmaster@acme.example", bodyText: "Delivery is delayed. Status: 4.4.7. The server will keep trying." });
    expect(delay).toMatchObject({ kind: "system", bounceStatus: null });
    expect(kind({ subject: "Delivery Status Notification (Delay)", from: "mailer-daemon@googlemail.example", bodyText: "Action: delayed\nStatus: 4.4.1" })).toBe("system");
    const ndr = triageMessage({ subject: "Undeliverable: Invoice INV-0042", from: "postmaster@acme.example",
      bodyText: "Delivery has failed to these recipients.\nFinal-Recipient: rfc822; Accounts@Acme-Test.example\nAction: failed\nStatus: 5.1.1\n\nOriginal message headers:\nMessage-ID: <tolra-42@workshop.example>\nX-Tolra-Ref: 0B1C2D3E-4F50-4A6B-8C7D-9E0F1A2B3C4D\n" });
    expect(ndr).toMatchObject({ kind: "bounce", bounceStatus: "5.1.1", failedRecipient: "accounts@acme-test.example", originalMessageId: "<tolra-42@workshop.example>",
                               tolraRef: "0b1c2d3e-4f50-4a6b-8c7d-9e0f1a2b3c4d", bounceReason: "Mailbox not found" });
    expect(bounceStatus("421 4.4.2 then 550 5.1.1")).toBe("5.1.1");
    expect(bounceStatus("nothing")).toBeNull();
    expect(bounceFacts("<jo@acme.example>: host mx said: 550 5.1.1 unknown user").failedRecipient).toBe("jo@acme.example");
    expect(bounceFacts("Your message wasn't delivered to jo@acme.example because the address couldn't be found.").failedRecipient).toBe("jo@acme.example");
  });

  it("M5 (J): mail from the company's own mailbox is system; its staff's mail is never an RFQ by itself (a person sorts it)", () => {
    expect(kind({ subject: "RFQ 142", from: "office@workshop.example", bodyText: "Quote 10 off" }, { ownAddresses: ["office@workshop.example"] })).toBe("system");
    const staff = triageMessage({ subject: "FW: drawings for a quote", from: "sam@workshop.example", bodyText: "Can we quote this?", hasAttachments: true }, { staffAddresses: ["sam@workshop.example"] });
    expect(staff).toMatchObject({ kind: "unsure", reason: "sent or forwarded by your own staff" });
  });

  it("M5: the inbox check reads the company's own mailbox and staff addresses (that company only)", async () => {
    const reads: Array<{ table: string; filters: Record<string, unknown> }> = [];
    const rows: Record<string, unknown[]> = {
      customers: [{ email: "buyer@acme.example" }], suppliers: [{ email: "accounts@steel.example" }],
      integration_connections: [{ tenant_name: "Office@Workshop.example" }], user_profiles: [{ email: "Sam@Workshop.example" }, { email: null }],
    };
    const service = {
      from: (table: string) => {
        const filters: Record<string, unknown> = {};
        const q: Record<string, unknown> = {
          select: () => q, not: () => q,
          eq: (c: string, v: unknown) => { filters[c] = v; return q; },
          limit: () => { reads.push({ table, filters }); return Promise.resolve({ data: rows[table], error: null }); },
          order: () => q, // the customers and suppliers are read in pages, so none beyond the first 1,000 is missed
          range: (from: number) => { reads.push({ table, filters }); return Promise.resolve({ data: from ? [] : rows[table], error: null }); },
        };
        return q;
      },
    } as unknown as SupabaseClient;
    expect(await loadTriageContext(service, ORG)).toEqual({ customerEmails: ["buyer@acme.example"], supplierEmails: ["accounts@steel.example"],
      ownAddresses: ["office@workshop.example"], staffAddresses: ["sam@workshop.example"] });
    expect(reads.every((r) => r.filters.organization_id === ORG)).toBe(true);
    expect(reads.find((r) => r.table === "integration_connections")?.filters.provider).toBe("microsoft");
  });

  it("M1 / M5 of #772: a bounce passes v2 the failed recipient, the original ids and its status", async () => {
    const { service, calls } = fakeService((a) => ({ data: { inserted: true, inbound_email_id: `ie-${a.p_graph_message_id}` } }));
    const record = recordTriagedForCompany(service, ORG, {});
    const m = { ...msg("b9", "Undeliverable: Invoice INV-0042", "postmaster@acme.example"),
      bodyText: "Your message to accounts@acme-test.example couldn't be delivered.\n550 5.1.1\nMessage-ID: <tolra-42@workshop.example>\nX-Tolra-Ref: 0b1c2d3e-4f50-4a6b-8c7d-9e0f1a2b3c4d" };
    await record(m);
    expect(calls[0].args).toMatchObject({ p_kind: "bounce", p_failed_recipient: "accounts@acme-test.example", p_original_message_id: "<tolra-42@workshop.example>",
      p_tolra_ref: "0b1c2d3e-4f50-4a6b-8c7d-9e0f1a2b3c4d", p_bounce_status: "5.1.1", p_thread_subject: "Invoice INV-0042" });
    await record(msg("r9", "Request for quote"));
    expect(calls[1].args).toMatchObject({ p_failed_recipient: null, p_original_message_id: null, p_tolra_ref: null, p_bounce_status: null });
  });

  it("N1 (I): an RFQ asking for an expected delivery date is an RFQ; a chaser names an order", () => {
    expect(kind({ subject: "Enquiry", from: "buyer@acme.example", bodyText: "Please quote 10 off and give an expected delivery date." })).toBe("rfq");
    expect(kind({ subject: "Order 4471", from: "buyer@acme.example", bodyText: "What is the expected delivery date for our order?" })).toBe("chaser");
    expect(kind({ subject: "Hello", from: "buyer@acme.example", bodyText: "Any update on our order?" })).toBe("chaser");
  });

  it("N2 (K): localized delivery reports and automatic replies, and a quoted report-type", () => {
    expect(kind({ subject: "Unzustellbar: Rechnung INV-0042", from: "postmaster@acme.example", bodyText: "550 5.1.1" })).toBe("bounce");
    expect(kind({ subject: "Hallo", from: "x@acme.example", bodyText: "", thread: thread({ "content-type": 'multipart/report; report-type="delivery-status"; boundary="b"' }) })).toBe("bounce");
    for (const subject of ["Non remis : Facture", "Impossibile recapitare il messaggio: Fattura", "No se puede entregar: Factura", "Onbestelbaar: Factuur"]) {
      expect(kind({ subject, from: "postmaster@acme.example", bodyText: "5.1.1" }), subject).toBe("bounce");
    }
    for (const subject of ["Risposta automatica: Preventivo", "Automatische Antwort: Angebot", "Automatisch antwoord: Offerte", "Respuesta automática: Oferta"]) {
      expect(kind({ subject, from: "buyer@acme.example", bodyText: "" }), subject).toBe("auto_reply");
    }
    expect(threadSubject("Unzustellbar: Rechnung INV-0042")).toBe("Rechnung INV-0042");
  });

  it("N4: a saved paging link from the other switch position is not resumed; the check starts again from the checkpoint", async () => {
    const plain = "https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages?%24select=id%2Csubject&%24skip=50";
    const threaded = "https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages?%24select=id%2Csubject%2CconversationId%2CinternetMessageHeaders&%24skip=50";
    expect(resumeMatchesMode(plain, false)).toBe(true);
    expect(resumeMatchesMode(plain, true)).toBe(false);
    expect(resumeMatchesMode(threaded, true)).toBe(true);
    expect(resumeMatchesMode(threaded, false)).toBe(false);
    const urls: string[] = [];
    const fetchImpl = (async (url: string) => { urls.push(String(url)); return new Response(JSON.stringify({ value: [] }), { status: 200, headers: { "content-type": "application/json" } }); }) as typeof fetch;
    const { service } = fakeService(() => ({ data: { inserted: true } }));
    await pollMailbox({ cursor: { checkpoint: "2026-12-07T08:00:00Z", nextLink: plain }, accessToken: async () => "AT", threaded: true, fetchImpl,
      record: recordTriagedForCompany(service, ORG, {}), saveResult: async () => {} });
    expect(urls[0]).not.toBe(plain);
    expect(new URL(urls[0]).searchParams.get("$select")).toContain("internetMessageHeaders");
  });
});

describe("re-review of #773 (Opus and Codex reviewer 2): the 20 repro cases and the DSN status", () => {
  const ctx = { customerEmails: ["buyer@acme.example"], supplierEmails: ["sales@steel.example"], ownAddresses: ["office@shop.example"], staffAddresses: ["office@shop.example", "jo@shop.example"] };
  const report = { "content-type": "multipart/report; report-type=delivery-status" };
  // [name, message, kind, status]: the reviewer's .opus-773-repro.ts cases, with what each must be
  const cases: Array<[string, Parameters<typeof triageMessage>[0], string, string | null]> = [
    ["1 ERP PO from noreply@", { subject: "Purchase Order 4500012345", from: "noreply@acme.example", bodyText: "Please find attached purchase order 4500012345.", hasAttachments: true, thread: thread({ "auto-submitted": "auto-generated" }) }, "customer_po", null],
    ["2 AP remittance from no-reply@", { subject: "Remittance advice", from: "no-reply@payments.acme.example", bodyText: "Remittance advice: we have paid invoice INV-0042 by BACS.", thread: thread({}) }, "remittance", null],
    ["3 known customer remittance with List-Unsubscribe", { subject: "Remittance advice from Acme", from: "buyer@acme.example", bodyText: "Payment advice. INV-0042 has been paid.", thread: thread({ "list-unsubscribe": "<mailto:u@x>" }) }, "remittance", null],
    ["4 'Delivery delayed?' from a customer", { subject: "Delivery delayed? Where is our order", from: "buyer@acme.example", bodyText: "Hi, where is our order PO 4512?", thread: thread({}) }, "chaser", null],
    ["5 'Non-delivery of PO 4512'", { subject: "Non-delivery of PO 4512", from: "buyer@acme.example", bodyText: "The parts have not arrived, this is now urgent.", thread: thread({}) }, "chaser", null],
    ["6 'Delivery failure - parts damaged' from a new contact", { subject: "Delivery failure - parts damaged", from: "newguy@acme.example", bodyText: "Parts arrived damaged.", thread: thread({}) }, "complaint", null],
    ["7 Exchange delay with IP 52.5.12.34 in the original headers", { subject: "Delivery delayed: Invoice INV-1", from: "postmaster@shop.example", bodyText: "Delivery is delayed to these recipients.\nDiagnostic information for administrators:\nRemote Server returned '451 4.4.7 Message delayed'\nOriginal message headers:\nReceived: from mail.acme.example (52.5.12.34) by x\nX-Tolra-Ref: 11111111-2222-3333-4444-555555555555", thread: thread(report) }, "system", null],
    ["8 Gmail delay with IP 10.5.20.1", { subject: "Delivery Status Notification (Delay)", from: "mailer-daemon@googlemail.com", bodyText: "Delivery incomplete. 4.4.1 temporary failure. Received: from [10.5.20.1]", thread: thread(report) }, "system", null],
    ["9 'This email is to confirm our order'", { subject: "Order", from: "buyer@acme.example", bodyText: "Hi John,\nThis email is to confirm our order, PO 4512, as per your quote Q-17.\nRegards\nBob", thread: thread({}) }, "customer_po", null],
    ["10 'This message is to let you know we have paid'", { subject: "Invoice INV-42", from: "accounts@acme.example", bodyText: "Hello,\nThis message is to let you know we have paid INV-42 today.\nThanks", thread: thread({}) }, "remittance", null],
    ["11 Coupa do_not_reply PO", { subject: "Purchase Order PO-12345 from Acme", from: "do_not_reply@acme.coupahost.com", bodyText: "Purchase order PO-12345 attached", hasAttachments: true, thread: thread({}) }, "customer_po", null],
    ["12 Italian auto reply", { subject: "Risposta automatica: Quote Q-1", from: "mario@cliente.it", bodyText: "Sono fuori ufficio", thread: thread({}) }, "auto_reply", null],
    ["13 German delay", { subject: "Zustellung verzögert: Rechnung", from: "postmaster@kunde.de", bodyText: "Die Zustellung ist verzögert. 4.4.7", thread: thread({}) }, "system", null],
    ["14 a reply quoting old NDR words", { subject: "RE: Invoice INV-9", from: "buyer@acme.example", bodyText: "Got it now thanks.\n\nFrom: Shop\nSent: ...\nUndeliverable 5.1.1", thread: thread({ "in-reply-to": "<a@b>" }) }, "reply", null],
    ["15 our own Exchange's NDR", { subject: "Undeliverable: Invoice INV-1", from: "microsoftexchange329e71ec88ae4615bbc36ab6ce41109e@shop.onmicrosoft.com", bodyText: "Your message to bob@acme.example couldn't be delivered. Remote Server returned '550 5.1.1 RESOLVER.ADR.RecipNotFound'\nOriginal message headers:\nMessage-ID: <abc@shop.example>\nX-Tolra-Ref: 11111111-2222-3333-4444-555555555555", thread: thread({}) }, "bounce", "5.1.1"],
    ["16 a 5.7.1 failure", { subject: "Undeliverable: X", from: "postmaster@shop.example", bodyText: "Delivery has failed. Remote server returned 550 5.7.1", thread: thread({}) }, "bounce", "5.7.1"],
    ["17 own mailbox forward", { subject: "FW: RFQ 142", from: "office@shop.example", bodyText: "fyi", thread: thread({}) }, "system", null],
    ["18 returned goods", { subject: "Returned goods - RMA 55", from: "buyer@acme.example", bodyText: "We are returning the parts.", thread: thread({}) }, "complaint", null],
    ["19 PO from purchasing@", { subject: "PO 45123", from: "purchasing@acme.example", bodyText: "Please find our PO attached.", hasAttachments: true, thread: thread({}) }, "customer_po", null],
    ["20 'Mail delivery failed - please resend invoice'", { subject: "Mail delivery failed - please resend invoice", from: "accounts@acme.example", bodyText: "Your invoice email failed to reach us, please resend to accounts@acme.example", thread: thread({}) }, "unsure", null],
  ];
  it.each(cases)("%s", (_name, m, want, status) => {
    const t = triageMessage(m, ctx);
    expect(t.kind).toBe(want);
    expect(t.bounceStatus).toBe(status);
  });
  it("15: the NDR's own facts are still read from the quoted headers (the failed address, Message-ID and X-Tolra-Ref)", () => {
    expect(triageMessage(cases[14][1], ctx)).toMatchObject({ failedRecipient: "bob@acme.example", originalMessageId: "<abc@shop.example>", tolraRef: "11111111-2222-3333-4444-555555555555" });
  });
  it("M-A: the status comes only from the report's own DSN lines, never the subject or the quoted original (Codex's three cases and the IP)", () => {
    const ndr = (subject: string, bodyText: string) => triageMessage({ subject, from: "postmaster@shop.example", bodyText, thread: thread(report) }, ctx);
    expect(ndr("Delivery delayed: Quote for bracket 5.2.1-A", "Reporting-MTA: dns; mx.acme.example\nFinal-Recipient: rfc822; bob@acme.example\nAction: delayed\nStatus: 4.4.7")).toMatchObject({ kind: "system", bounceStatus: null });
    expect(ndr("Undeliverable: Delivery expected 5.12.26", "Delivery has failed.\nOriginal message headers:\nSubject: Delivery expected 5.12.26")).toMatchObject({ kind: "bounce", bounceStatus: null });
    expect(ndr("Undeliverable: drawing rev 5.0.3", "Your message couldn't be delivered.\n\n-----Original Message-----\nPlease see drawing rev 5.0.3 attached")).toMatchObject({ kind: "bounce", bounceStatus: null });
    expect(ndr("Undeliverable: Invoice", "Remote Server returned '451 4.4.7'\nOriginal message headers:\nReceived: from x (52.5.12.34)")).toMatchObject({ kind: "system", bounceStatus: null });
    // Action: failed with Status: 5.x.x is permanent; a code beside "status" or "error" in the report's own words counts; a bare one doesn't
    expect(ndr("Undeliverable: Invoice", "Action: failed\nStatus: 5.1.1")).toMatchObject({ kind: "bounce", bounceStatus: "5.1.1" });
    expect(bounceStatus("Delivery failed. Error code 5.2.2 (mailbox full)")).toBe("5.2.2");
    expect(bounceStatus("Delivery failed for part 5.2.1")).toBeNull();
    expect(bounceStatus("Status: 5.12.34")).toBeNull(); // not a real DSN code (subject 0 to 7)
  });
  it("M-B: a known customer's or supplier's mail is a bounce only with the report content type", () => {
    expect(kind({ subject: "Undeliverable: Invoice", from: "buyer@acme.example", bodyText: "Remote Server returned '550 5.1.1'" }, ctx)).not.toBe("bounce");
    expect(kind({ subject: "Undeliverable: Invoice", from: "buyer@acme.example", bodyText: "Action: failed\nStatus: 5.1.1", thread: thread(report) }, ctx)).toBe("bounce");
  });
  it("the cuts: a lone 'Thanks' line doesn't end the message; a sign-off before a signature block and a real disclaimer still do", () => {
    expect(kind({ subject: "Bracket order", from: "buyer@acme.example", bodyText: "Hi John,\nThanks\nThe parts arrived damaged, 3 of the 10 are out of tolerance and need replacing." }, ctx)).toBe("complaint");
    expect(newMessageText("Please quote 10 off.\nKind regards\nJo Bloggs\nBuyer\nAcme Ltd\nTel: 01234 567890\nwww.acme.example")).toBe("Please quote 10 off.\n");
    expect(newMessageText("Please quote 10 off.\n\nThis email and any attachments are confidential and intended solely for the addressee.")).toBe("Please quote 10 off.\n\n");
    expect(newMessageText("This email is to confirm our order.")).toBe("This email is to confirm our order.");
  });
});

// ---- Review #773 M-D: a message the database refuses is never skipped ------------------------------------------------------------------
describe("review #773 M-D: clean first, then a short copy, else the check stops", () => {
  const NUL = String.fromCharCode(0);
  const hasNul = (a: Record<string, unknown>) => Object.values(a).some((v) => typeof v === "string" && v.includes(NUL));

  it("a NUL or control character in the body is taken out before storing; the message is stored in full", async () => {
    const { service, calls } = fakeService((a) => (hasNul(a) ? { error: { code: "22P05", message: "unsupported Unicode escape sequence" } } : { data: { inserted: true, inbound_email_id: "ie-n1" } }));
    const m = { ...msg("n1", `Request${NUL} for quote`), bodyText: `Please quote 10 off.${NUL}${String.fromCharCode(7)}\nThanks`, bodyPreview: `Please${NUL}` };
    expect(await recordTriagedForCompany(service, ORG, {})(m)).toEqual({ inserted: true, inboundEmailId: "ie-n1", kind: "rfq" });
    expect(calls).toHaveLength(1);
    expect(calls[0].args).toMatchObject({ p_subject: "Request for quote", p_body_text: "Please quote 10 off.\nThanks", p_body_preview: "Please" });
    // tabs and line breaks are kept; a half surrogate pair is taken out; long text is capped
    expect(storableMessage({ ...msg("n2", "x"), bodyText: `a\tb\r\nc${String.fromCharCode(0xd800)}d` }).bodyText).toBe("a\tb\r\ncd");
    expect(storableMessage({ ...msg("n3", "x"), bodyText: "y".repeat(30_000) }).bodyText).toHaveLength(20_000);
  });

  it("refused for its own content even when clean: a short copy is stored, unsure and in To sort, with the note; it is counted", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const { service, calls } = fakeService((a) => (String(a.p_body_text).startsWith(SHORT_COPY_NOTE) ? { data: { inserted: true, inbound_email_id: "ie-s1" } } : { error: { code: "22001", message: "value too long" } }));
    const t = thread({ "in-reply-to": "<tolra-9@x>" }, { conversationId: "CONV", inReplyTo: "<tolra-9@x>", references: ["<a@x>"] });
    const m = { ...msg("s1", "Undeliverable: Invoice INV-0001", "postmaster@acme.example", t), bodyText: `550 5.1.1 ${"z".repeat(5000)}` };
    expect(await recordTriagedForCompany(service, ORG, {})(m)).toEqual({ inserted: true, inboundEmailId: "ie-s1", kind: "unsure", partial: true });
    err.mockRestore();
    expect(calls.map((c) => c.fn)).toEqual(["mailbox_record_inbound_v2", "mailbox_record_inbound_v2"]);
    // never threaded, linked or marked: no bounce fields, no thread ids
    expect(calls[1].args).toMatchObject({ p_graph_message_id: "s1", p_kind: "unsure", p_from_address: "postmaster@acme.example", p_subject: "Undeliverable: Invoice INV-0001",
      p_received_at: "2026-12-07T10:00:00Z", p_body_preview: SHORT_COPY_NOTE, p_conversation_id: null, p_in_reply_to: null, p_reference_ids: null, p_thread_subject: null,
      p_bounce_reason: null, p_bounce_status: null, p_failed_recipient: null, p_original_message_id: null, p_tolra_ref: null });
    expect(String(calls[1].args.p_body_text).length).toBeLessThanOrEqual(SHORT_COPY_NOTE.length + 2 + 2000);
    expect(shortCopy(m).thread).toBeUndefined();
  });

  it("a refusal of the short copy too (e.g. a company-wide 23514) stops the check; the cursor does not move past the message", async () => {
    const page = { value: [
      { id: "g1", subject: "Request for quote", from: { emailAddress: { address: "buyer@acme.example" } }, receivedDateTime: "2026-12-07T09:00:00Z" },
      { id: "g2", subject: "Request for quote 2", from: { emailAddress: { address: "buyer@acme.example" } }, receivedDateTime: "2026-12-07T09:05:00Z" },
    ] };
    const fetchImpl = (async () => new Response(JSON.stringify(page), { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch;
    const { service, calls } = fakeService(() => ({ error: { code: "23514", message: "violates check constraint" } }));
    const saved: unknown[] = [];
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const out = await pollMailbox({ cursor: { checkpoint: "2026-12-07T08:00:00Z", nextLink: null }, accessToken: async () => "AT", threaded: true, fetchImpl,
      record: recordTriagedForCompany(service, ORG, {}), saveResult: async (r) => { saved.push(r); } });
    err.mockRestore();
    expect(out).toMatchObject({ error: "store_failed", inserted: 0 });
    expect(saved).toEqual([{ error: "store_failed", nextLink: null, checkpoint: null }]);
    expect(calls.map((c) => c.fn)).toEqual(["mailbox_record_inbound_v2", "mailbox_record_inbound_v2"]); // full, then the short copy; never 127
  });

  it("anything that is not about the message itself (permission, timeout, connection) stops at once, with no short copy", async () => {
    for (const code of ["42501", "57014", "08006"]) {
      const { service, calls } = fakeService(() => ({ error: { code, message: "no" } }));
      await expect(recordTriagedForCompany(service, ORG, {})(msg("x1", "Request for quote")), code).rejects.toThrow();
      expect(calls, code).toHaveLength(1);
    }
  });
});

describe("re-review of #773: DSN lines need a real status code and another DSN field", () => {
  it("a person's 'Status:' line from an unknown sender is not a delivery report", () => {
    for (const [subject, bodyText] of [
      ["Delivery note DN-5521", "Please find the delivery note attached.\nStatus: Dispatched\nThanks"],
      ["Delivery failed - parts damaged", "The parts arrived bent.\nStatus: rejected\nPlease call me."],
    ]) {
      const k = kind({ subject, from: "jo@newcustomer.example", bodyText });
      expect(k, subject).not.toBe("bounce");
      expect(k, subject).not.toBe("system");
    }
  });
  it("a real DSN from an unknown relay still is: a status code with Action, Final-Recipient or Reporting-MTA", () => {
    expect(kind({ subject: "Delivery Status Notification", from: "relay@isp.example", bodyText: "Reporting-MTA: dns; mx.isp.example\nFinal-Recipient: rfc822; a@b.example\nAction: failed\nStatus: 5.1.1" })).toBe("bounce");
    expect(kind({ subject: "Delivery failed", from: "relay@isp.example", bodyText: "Final-Recipient: rfc822; a@b.example\nStatus: 5.2.2" })).toBe("bounce");
    // a status code alone, or a DSN field alone, from an unknown sender is not enough
    expect(kind({ subject: "Delivery failed", from: "jo@newcustomer.example", bodyText: "Status: 5.1.1" })).not.toBe("bounce");
    expect(kind({ subject: "Delivery failed", from: "jo@newcustomer.example", bodyText: "Action: failed\nStatus: rejected" })).not.toBe("bounce");
  });
});

describe("review #773 (ChatGPT): portal RFQs, real sign-offs, mixed reports, read receipts", () => {
  it("must-fix 1: an RFQ from a procurement portal's no-reply or notifications sender is never hidden as system", () => {
    expect(kind({ subject: "New RFQ 142: 10 off bracket", from: "noreply@sourcing-portal.example", bodyText: "Please quote 10 off the attached bracket." })).toBe("unsure");
    expect(kind({ subject: "Request for quotation RFQ-2231", from: "notifications@buyerplatform.example", bodyText: "A buyer has invited you to quote.",
      thread: thread({ "auto-submitted": "auto-generated" }) })).toBe("unsure");
    // ChatGPT re-review: other wordings a portal uses are never hidden either
    for (const subject of ["Quotation required: 100 brackets", "Quote please", "New sourcing event 4471 open for response"]) {
      expect(kind({ subject, from: "noreply@sourcing-portal.example", bodyText: "" }), subject).toBe("unsure");
    }
    // round 3: the plain price words, in the subject or only in the body, from no-reply or notifications senders
    for (const subject of ["Submit your price", "Pricing required for 40 brackets", "Provide a price for 40 brackets"]) {
      expect(kind({ subject, from: "noreply@sourcing-portal.example", bodyText: "" }), subject).toBe("unsure");
      expect(kind({ subject, from: "notifications@buyerplatform.example", bodyText: "" }), subject).toBe("unsure");
    }
    expect(kind({ subject: "Action needed on 4471", from: "noreply@sourcing-portal.example", bodyText: "Hello, please log in and submit your price." })).toBe("unsure");
    expect(kind({ subject: "Action needed on 4471", from: "notifications@buyerplatform.example", bodyText: "Please return the offer by Friday." })).toBe("unsure");
    // an underscore sender is a machine too: do_not_reply@ with an attachment is never an RFQ by itself
    for (const from of ["do_not_reply@portal.example", "no_reply@portal.example", "do-not-reply@portal.example"]) {
      expect(kind({ subject: "Your documents", from, bodyText: "", hasAttachments: true }), from).toBe("unsure");
      expect(kind({ subject: "Your account", from, bodyText: "Welcome." }), from).toBe("system");
    }
    // a portal's newsletter is still system
    expect(kind({ subject: "This month's platform news", from: "notifications@buyerplatform.example", bodyText: "New features this month." })).toBe("system");
  });

  it("must-fix 2: a 'Thanks' line is a sign-off only before a signature block, never before real sentences", () => {
    const ctx = { customerEmails: ["buyer@acme.example"] };
    expect(newMessageText("Hi John,\nThanks\nThe parts arrived damaged.\nTwo are scratched.")).toBe("Hi John,\nThanks\nThe parts arrived damaged.\nTwo are scratched.");
    expect(kind({ subject: "Order 4471", from: "buyer@acme.example", bodyText: "Hi John,\nThanks\nThe parts arrived damaged.\nTwo are scratched." }, ctx)).toBe("complaint");
    // a real signature block is still cut: name, title, company, address and contact lines
    expect(newMessageText("Please quote 10 off.\nThanks\nJo Bloggs\nHead of Purchasing\nAcme Engineering Ltd.\nUnit 4, Park Road\nLeeds LS1 1AA\nTel: 0113 496 0000\njo@acme.example"))
      .toBe("Please quote 10 off.\n");
  });

  it("3: a report with one recipient delayed and another failed 5.1.1 is a bounce, not a delay", () => {
    const body = "Reporting-MTA: dns; mx.acme.example\n\nFinal-Recipient: rfc822; a@b.example\nAction: delayed\nStatus: 4.4.7\n\nFinal-Recipient: rfc822; c@d.example\nAction: failed\nStatus: 5.1.1";
    expect(reportDsn(body)).toEqual({ action: "failed", status: "5.1.1" });
    expect(kind({ subject: "Delivery Status Notification", from: "postmaster@acme.example", bodyText: body })).toBe("bounce");
    // a delay alone is still a delay
    expect(kind({ subject: "Delivery Status Notification", from: "postmaster@acme.example", bodyText: "Final-Recipient: rfc822; a@b.example\nAction: delayed\nStatus: 4.4.7" })).toBe("system");
  });

  it("4: a read receipt (disposition-notification) is system, even from a known customer", () => {
    const ctx = { customerEmails: ["buyer@acme.example"] };
    expect(kind({ subject: "Read: Quote QUO-0012", from: "buyer@acme.example", bodyText: "Your message was read.",
      thread: thread({ "content-type": 'multipart/report; report-type="disposition-notification"; boundary="b"' }) }, ctx)).toBe("system");
  });
});

describe("follow-up to #773: estimates and costs, a request late in the body, mixed and delivered reports, dotted senders", () => {
  it("an automated sender asking for an estimate or costs, in the subject or far down the body, is unsure, never hidden", () => {
    for (const subject of ["Estimate needed for 40 brackets", "Costs for the attached drawing", "Costing request 4471"]) {
      expect(kind({ subject, from: "noreply@sourcing-portal.example", bodyText: "" }), subject).toBe("unsure");
    }
    // the request wording is the 3,000th character of the cleaned body, past the first 1,500 the label rules read
    const late = `${"Platform notice. ".repeat(190)}Please send your estimate by Friday.`;
    expect(late.indexOf("estimate")).toBeGreaterThan(1500);
    expect(kind({ subject: "Action needed on 4471", from: "notifications@buyerplatform.example", bodyText: late })).toBe("unsure");
    // a plain notice is still system
    expect(kind({ subject: "Action needed on 4471", from: "notifications@buyerplatform.example", bodyText: "Your password changes in 7 days." })).toBe("system");
  });

  it("a report with a delayed block and a failed block: the failed recipient and reason come from the failed block", () => {
    const body = "Reporting-MTA: dns; mx.acme.example\n\nFinal-Recipient: rfc822; slow@b.example\nAction: delayed\nStatus: 4.4.7\nDiagnostic-Code: smtp; 450 4.4.7 mailbox busy\n\n"
      + "Final-Recipient: rfc822; gone@d.example\nAction: failed\nStatus: 5.1.1\nDiagnostic-Code: smtp; 550 5.1.1 user unknown";
    const t = triageMessage({ subject: "Delivery Status Notification", from: "postmaster@acme.example", bodyText: body });
    expect(t).toMatchObject({ kind: "bounce", bounceStatus: "5.1.1", failedRecipient: "gone@d.example", bounceReason: "Mailbox not found" });
  });

  it("a delivery or relay receipt is system, not a bounce; a failure beside it is still a bounce", () => {
    for (const body of [
      "Reporting-MTA: dns; mx.acme.example\n\nFinal-Recipient: rfc822; a@b.example\nAction: delivered\nStatus: 2.0.0",
      "Final-Recipient: rfc822; a@b.example\nAction: relayed\nStatus: 2.0.0",
      "Final-Recipient: rfc822; a@b.example\nStatus: 2.0.0",
    ]) {
      expect(kind({ subject: "Delivery Status Notification (Success)", from: "postmaster@acme.example", bodyText: body })).toBe("system");
    }
    const both = "Final-Recipient: rfc822; a@b.example\nAction: delivered\nStatus: 2.0.0\n\nFinal-Recipient: rfc822; c@d.example\nAction: failed\nStatus: 5.1.1";
    expect(kind({ subject: "Delivery Status Notification", from: "postmaster@acme.example", bodyText: both })).toBe("bounce");
  });

  it("dotted machine senders (no.reply@, do.not.reply@) are machines too", () => {
    for (const from of ["no.reply@portal.example", "do.not.reply@portal.example"]) {
      expect(kind({ subject: "Your account", from, bodyText: "Welcome." }), from).toBe("system");
      expect(kind({ subject: "Your documents", from, bodyText: "", hasAttachments: true }), from).toBe("unsure");
    }
    // a person's dotted address is not: only the whole local part counts
    expect(kind({ subject: "Quote please", from: "no.replies.jo@other.example", bodyText: "Can you quote 10 off?" })).toBe("rfq");
  });
});

describe("triage: review #814 (Neon M1, M2, M5 and small ones)", () => {
  const FAIL = (extra: string) => `Reporting-MTA: dns; mx.acme.example\n\nFinal-Recipient: rfc822; gone@d.example\nAction: failed\n${extra}`;

  it("M1: an IP address in the report is never read as a DSN status", () => {
    expect(reportDsn("error from 52.5.4.10 while sending. The server said: 451 4.4.7 timed out").status).toBe("4.4.7");
    expect(reportDsn("contacting 5.2.3.4\nStatus: 4.4.7").status).toBe("4.4.7");
    expect(reportDsn("Remote server 10.5.1.1 error: 550 5.1.1 user unknown").status).toBe("5.1.1");
    // a permanent code in the strict forms still beats a delay, and a loose code is the last resort
    expect(reportDsn("451 4.4.7 timed out, retrying\n550 5.1.1 user unknown").status).toBe("5.1.1");
    expect(reportDsn("The error was 5.7.1 blocked").status).toBe("5.7.1");
    // a strict delay beats a loose permanent mention
    expect(reportDsn("Status: 4.4.7\nsee the error 5.7.1 in your policy").status).toBe("4.4.7");
  });

  it("M1: a delayed report with an IP in it stays a delay (system), never a bounce", () => {
    const body = FAIL("").replace("Action: failed", "Action: delayed") + "Status: 4.4.7\nDiagnostic-Code: smtp; error from 52.5.4.10";
    expect(kind({ subject: "Delivery Status Notification (Delay)", from: "postmaster@acme.example", bodyText: body })).toBe("system");
  });

  it("M2: Return-Path <> with delivery words and no bounce subject is the sender's own mail, not a bounce", () => {
    const erp = { subject: "Purchase Order PO-9912 - Delivery Schedule", from: "orders@erp.example", bodyText: "Please find our order attached.", thread: thread({ "return-path": "<>" }) };
    expect(kind(erp)).toBe("customer_po");
    expect(kind({ ...erp, subject: "Delivery schedule for next week", bodyText: "Can you quote 10 off?" })).not.toBe("bounce");
  });

  it("M2: Return-Path <> with a real bounce subject is still a bounce", () => {
    const t = triageMessage({ subject: "Undeliverable: Invoice INV-1", from: "someone@mx.example", bodyText: FAIL("Status: 5.1.1"), thread: thread({ "return-path": "<>" }) });
    expect(t.kind).toBe("bounce");
  });

  it("M2: an auto-replied message wins over the bounce path, but a real report from a report sender is still a bounce", () => {
    const ooo = { subject: "Delivery delayed: out until Monday", from: "pat@acme.example", bodyText: "I am away.", thread: thread({ "auto-submitted": "auto-replied", "return-path": "<>" }) };
    expect(kind(ooo)).toBe("auto_reply");
    expect(kind({ subject: "Undeliverable: Hi", from: "postmaster@acme.example", bodyText: FAIL("Status: 5.1.1"), thread: thread({ "auto-submitted": "auto-replied" }) })).toBe("bounce");
  });

  it("M5: the reason comes from the DSN status the report was classified by", () => {
    // 4.4.7 for one recipient, then 5.1.1: the failure's reason is the failure's, never "Delayed"
    const body = "Final-Recipient: rfc822; a@b.example\nAction: delayed\nStatus: 4.4.7\n\nFinal-Recipient: rfc822; gone@d.example\nAction: failed\nStatus: 5.1.1\nDiagnostic-Code: smtp; 550 5.1.1 user unknown from 52.5.4.10";
    expect(triageMessage({ subject: "Undeliverable: Hi", from: "postmaster@acme.example", bodyText: body })).toMatchObject({
      kind: "bounce", bounceStatus: "5.1.1", bounceReason: "Mailbox not found", failedRecipient: "gone@d.example" });
    expect(bounceReason("error from 52.5.4.10\n550 5.2.2 mailbox full")).toBe("Mailbox full");
    expect(bounceReason("Final-Recipient: rfc822; a@b\nAction: failed\nStatus: 5.4.1")).toBe("Receiving server not found");
    // no status at all: the wording is the fallback
    expect(bounceReason("The recipient address was not found")).toBe("Mailbox not found");
  });

  it("a Delivered: receipt is system, but a failure report with that subject is still a bounce", () => {
    expect(kind({ subject: "Delivered: Invoice INV-1", from: "postmaster@acme.example", bodyText: "Your message was delivered." })).toBe("system");
    expect(kind({ subject: "Delivered: Invoice INV-1", from: "postmaster@acme.example", bodyText: FAIL("Status: 5.1.1") })).toBe("bounce");
  });

  it("X-Autoreply: no is not an auto-reply, but any other value is", () => {
    const m = { subject: "Quote please", from: "buyer@new.example", bodyText: "Can you quote 10 off?" };
    expect(kind({ ...m, thread: thread({ "x-autoreply": "no" }) })).toBe("rfq");
    expect(kind({ ...m, thread: thread({ "x-autoreply": "yes" }) })).toBe("auto_reply");
    expect(kind({ ...m, thread: thread({ "x-autorespond": "true" }) })).toBe("auto_reply");
  });

  it("a line that only starts with Confidential is the sender's own words; a confidentiality notice is cut", () => {
    expect(newMessageText("Confidential - please find the PO attached.\nThanks")).toContain("PO attached");
    expect(newMessageText("Hello\nConfidentiality notice: this e-mail is for the recipient only")).not.toContain("recipient only");
  });
});
