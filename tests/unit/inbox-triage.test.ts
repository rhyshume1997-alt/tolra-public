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
import { INBOX_KINDS, NEVER_RFQ_KINDS, type ThreadFields, bounceReason, readThreadFields, threadSubject, triageMessage } from "@/lib/integrations/microsoft/inbox-triage";
import { type InboxMessage, listMyInbox, pollMailbox, recordTriagedForCompany } from "@/lib/integrations/microsoft/inbox";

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
    expect(t).toEqual({ kind: "bounce", reason: "delivery failure report", threadSubject: "Invoice INV-0001 from Tolra Test Workshop", bounceReason: "Mailbox not found" });
  });
  it("by the report content type, the postmaster sender, or an empty return path", () => {
    expect(kind({ subject: "Hello", from: "a@b.example", bodyText: "", thread: thread({ "content-type": "multipart/report; report-type=delivery-status; boundary=x" }) })).toBe("bounce");
    expect(kind({ subject: "Delivery failure", from: "postmaster@acme.example", bodyText: "" })).toBe("bounce");
    expect(kind({ subject: "Mail delivery failed: returning message to sender", from: "mailer-daemon@host.example", bodyText: "" })).toBe("bounce");
    expect(kind({ subject: "Returned: your message", from: "x@y.example", bodyText: "", thread: thread({ "return-path": "<>" }) })).toBe("bounce");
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
    expect(kind({ subject: "Quote please", from: "sales@vendor.example", bodyText: "", thread: thread({ "list-unsubscribe": "<mailto:u@x>" }) })).toBe("system");
    expect(kind({ subject: "Quote please", from: "sales@vendor.example", bodyText: "", thread: thread({ precedence: "bulk" }) })).toBe("system");
    expect(kind({ subject: "Quote", from: "office@workshop.example", bodyText: "" }, { ownAddresses: ["Office@Workshop.example"] })).toBe("system");
    expect(kind({ subject: "Quote", from: null, bodyText: "" })).toBe("system");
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
    expect(kind({ subject: "RFQ 10 off", from: "both@x.example", bodyText: "" }, { supplierEmails: ["both@x.example"], customerEmails: ["both@x.example"] })).toBe("rfq");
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

function fakeService(v2: (args: Record<string, unknown>) => { data?: unknown; error?: unknown }) {
  const calls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const service = {
    rpc: async (fn: string, args: Record<string, unknown>) => {
      calls.push({ fn, args });
      if (fn === "mailbox_record_inbound_v2") {
        const r = v2(args);
        return { data: r.data ?? null, error: r.error ?? null };
      }
      if (fn === "mailbox_record_inbound") return { data: { inserted: true, inbound_email_id: `legacy-${args.p_graph_message_id}`, rfq_id: "rfq" }, error: null };
      return { data: null, error: null };
    },
  } as unknown as SupabaseClient;
  return { service, calls };
}

describe("storing triaged mail (inbox flow on)", () => {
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
