/**
 * PR 11 (Track B): credit notes "Send to customer" in-app. Pins: (1) POST /api/email/send accepts a credit note only once it is issued,
 * only to the customer on file / the team / the allowlist, and only with that credit note's own PDF; its history row is "general";
 * (2) nothing is sent without a click: the panel's button only opens the send box, and the box's Send is the only caller of the route;
 * (3) the button shows only when a provider is connected and only on an issued credit note; (4) the e-mail text holds the stored total.
 */
import { readFileSync } from "node:fs";
import { NextResponse } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/supabase-admin", () => ({ createSupabaseAdminClient: () => { throw new Error("service role used"); } }));

const ORG = "o-1";
const CN = "55555555-5555-4555-8555-555555555555";
const db = vi.hoisted(() => ({ tables: {} as Record<string, Array<Record<string, unknown>>> }));
function builder(table: string) {
  let rows = [...(db.tables[table] ?? [])];
  const q = {
    select: () => q,
    eq: (c: string, v: unknown) => { rows = rows.filter((r) => r[c] === v); return q; },
    limit: (n: number) => { rows = rows.slice(0, n); return q; },
    maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
    then: (resolve: (v: { data: unknown[]; error: null }) => unknown) => Promise.resolve({ data: rows, error: null }).then(resolve),
  };
  return q;
}
vi.mock("@/lib/server/auth", () => ({
  sameOrigin: () => true,
  forbiddenOrigin: () => NextResponse.json({ error: "Forbidden" }, { status: 403 }),
  isErrorResponse: (v: unknown) => v instanceof NextResponse,
  jsonError: (m: string, s: number) => NextResponse.json({ error: m }, { status: s }),
  readJson: async (r: Request) => ({ ok: true, data: await r.json() }),
  requireProfile: vi.fn(async () => ({ supabase: { from: (t: string) => builder(t) }, user: { id: "u-1" }, profile: { id: "u-1", organization_id: ORG, role: "office" }, session: { support: false } })),
}));
const mailer = vi.hoisted(() => ({ calls: [] as Array<Record<string, unknown>>, result: null as null | Record<string, unknown> }));
vi.mock("@/lib/email/send-company-email", async (original) => {
  const real = await original<typeof import("@/lib/email/send-company-email")>();
  return { ...real, sendCompanyEmail: vi.fn(async (input: Record<string, unknown>) => { mailer.calls.push(input); return mailer.result ?? { ok: true, mode: "sent", provider: "resend", historyId: "h-1" }; }) };
});

import { POST } from "@/app/api/email/send/route";
import { relatedType } from "@/lib/email/send-company-email";
import { creditNoteEmail, creditNoteSendRequest } from "@/lib/email/credit-note-email";
import { sendFromBox } from "@/components/email/send-email-button";

const pdf = (name: string) => ({ filename: name, content_base64: Buffer.from("%PDF-1.7 credit").toString("base64") });
const post = (body: Record<string, unknown>) => POST(new Request("http://localhost/api/email/send", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
const valid = { kind: "credit_note", record_id: CN, to: ["acc@customer.test"], subject: "Credit note CN-0007", text: "Hello", idempotency_key: "fixture-key-0007", attachment: pdf("credit-note-CN-0007.pdf") };

describe("POST /api/email/send for a credit note", () => {
  beforeEach(() => {
    mailer.calls = [];
    db.tables = {
      credit_notes: [{ id: CN, organization_id: ORG, customer: "Customer Ltd", credit_ref: "CN-0007", status: "issued" }],
      customers: [{ organization_id: ORG, name: "Customer Ltd", email: "acc@customer.test" }],
      user_profiles: [{ organization_id: ORG, email: "me@ourco.test", workshop_email: null }],
    };
  });
  it("an issued credit note to the customer on file, with its own PDF: sent once, as a credit note, its history row 'general'", async () => {
    const res = await post(valid);
    expect(res.status).toBe(200);
    expect(mailer.calls).toHaveLength(1);
    expect(mailer.calls[0]).toMatchObject({ kind: "credit_note", recordType: "credit_note", recordId: CN, to: ["acc@customer.test"], requireLedger: true });
    expect(relatedType("credit_note", "credit_note")).toBe("general");
  });
  it("a draft credit note is refused (no number, not locked): nothing sent", async () => {
    db.tables.credit_notes[0] = { ...db.tables.credit_notes[0], status: "draft", credit_ref: null };
    expect((await post(valid)).status).toBe(409);
    expect(mailer.calls).toEqual([]);
  });
  it("another company's credit note, another address, or another document's PDF: refused, nothing sent", async () => {
    expect((await post({ ...valid, to: ["someone@elsewhere.test"] })).status).toBe(403);
    expect((await post({ ...valid, attachment: pdf("invoice-INV-0042.pdf") })).status).toBe(400);
    db.tables.credit_notes[0] = { ...db.tables.credit_notes[0], organization_id: "o-2" };
    expect((await post(valid)).status).toBe(404);
    expect(mailer.calls).toEqual([]);
  });
});

describe("a failed or uncertain send is audited where the database takes it", () => {
  const rpcs: Array<{ fn: string; args: Record<string, unknown> }> = [];
  beforeEach(async () => {
    mailer.calls = []; rpcs.length = 0;
    db.tables = {
      credit_notes: [{ id: CN, organization_id: ORG, customer: "Customer Ltd", credit_ref: "CN-0007", status: "issued" }],
      quotes: [{ id: CN, organization_id: ORG, customer: "Customer Ltd", quote_ref: "Q-1", status: "sent" }],
      customers: [{ organization_id: ORG, name: "Customer Ltd", email: "acc@customer.test" }],
      user_profiles: [{ organization_id: ORG, email: "me@ourco.test", workshop_email: null }],
    };
    const { requireProfile } = await import("@/lib/server/auth");
    vi.mocked(requireProfile).mockResolvedValue({ supabase: { from: (t: string) => builder(t), rpc: async (fn: string, args: Record<string, unknown>) => { rpcs.push({ fn, args }); return { data: null, error: null }; } }, user: { id: "u-1" }, profile: { id: "u-1", organization_id: ORG, role: "office" }, session: { support: false } } as never);
  });
  afterEach(() => { mailer.result = null; });
  const audit = () => rpcs.filter((r) => r.fn === "write_audit").map((r) => ({ table: r.args.p_entity_table, id: r.args.p_entity_id, new: r.args.p_new }));
  it("a credit note (not on audit_event_allowed's list) is audited against its email_history row, for a certain failure and an unknown outcome", async () => {
    mailer.result = { ok: false, code: "provider_error", error: "Refused." };
    expect((await post(valid)).status).toBe(502);
    mailer.result = { ok: false, code: "provider_error", error: "Held.", uncertain: true };
    expect((await post(valid)).status).toBe(502);
    expect(audit()).toEqual([
      { table: "email_history", id: CN, new: { outcome: "failed" } },
      { table: "email_history", id: CN, new: { outcome: "unknown" } },
    ]);
  });
  it("a document the database does list (a quote) is still audited against that document", async () => {
    mailer.result = { ok: false, code: "provider_error", error: "Refused." };
    expect((await post({ ...valid, kind: "quote", subject: "Quote Q-1", attachment: pdf("quote-Q-1.pdf") })).status).toBe(502);
    expect(audit()).toEqual([{ table: "quotes", id: CN, new: { outcome: "failed" } }]);
  });
  const reply = { kind: "complaint", record_id: CN, to: ["acc@customer.test"], subject: "Your complaint", text: "Sorry about that.", idempotency_key: "fixture-key-0008" };
  const withComplaint = (hiddenNav: string[] | null) => {
    db.tables.complaints = [{ id: CN, organization_id: ORG, customer_id: null, customer_email: "acc@customer.test" }];
    db.tables.organization_settings = hiddenNav ? [{ organization_id: ORG, hidden_nav: hiddenNav }] : [];
  };
  it("a failed or uncertain complaint reply is audited against email_history too (complaints is not on audit_event_allowed's list)", async () => {
    withComplaint(["complaints:on"]);
    mailer.result = { ok: false, code: "provider_error", error: "Refused." };
    expect((await post(reply)).status).toBe(502);
    mailer.result = { ok: false, code: "provider_error", error: "Held.", uncertain: true };
    expect((await post(reply)).status).toBe(502);
    expect(audit()).toEqual([
      { table: "email_history", id: CN, new: { outcome: "failed" } },
      { table: "email_history", id: CN, new: { outcome: "unknown" } },
    ]);
  });
  it("a complaint reply is sent only while the company has complaints switched on; off (or no settings row, or an unreadable one) it is refused with nothing sent", async () => {
    withComplaint(["complaints:on", "reports"]);
    expect((await post(reply)).status).toBe(200);
    expect(mailer.calls).toHaveLength(1);
    expect(mailer.calls[0]).toMatchObject({ kind: "complaint", recordType: "complaint", recordId: CN, to: ["acc@customer.test"] });
    for (const off of [["reports"], [], null]) {
      mailer.calls = [];
      withComplaint(off);
      const res = await post({ ...reply, idempotency_key: "fixture-key-0009" });
      expect(res.status, JSON.stringify(off)).toBe(403);
      expect((await res.json()).error).toBe("Complaints and returns are switched off for your company.");
      expect(mailer.calls).toEqual([]);
    }
  });
  it("every table the route audits against is one the contract lists, or email_history", async () => {
    const { AUDIT_TABLES } = await import("@/lib/audit-contract");
    const source = readFileSync("app/api/email/send/route.ts", "utf8");
    expect(source).toContain('(AUDIT_TABLES as readonly string[]).includes(spec.table) ? spec.table : undefined');
    expect(AUDIT_TABLES).not.toContain("credit_notes");
    expect(AUDIT_TABLES).toContain("email_history");
  });
});

describe("the send box request: nothing is sent until its Send click", () => {
  const input = { creditRef: "CN-0007", invoiceRef: "INV-0042", total: "£120.00", customer: "Customer Ltd", companyName: "Our Co", reason: "Damaged in transit" };
  it("the text names the credit note, the invoice and the stored total; no amount is worked out", () => {
    const email = creditNoteEmail(input);
    expect(email.subject).toBe("Credit note CN-0007 from Our Co");
    expect(email.body).toContain("credit note CN-0007 for £120.00, against invoice INV-0042");
    expect(email.body).toContain("Reason: Damaged in transit");
    expect(creditNoteEmail({ ...input, reason: null }).body).not.toContain("Reason");
  });
  it("a long company name can't push the subject over the route's 200 characters; the number stays; the greeting trims the name", () => {
    const long = creditNoteEmail({ ...input, companyName: "Very Long Engineering Services ".repeat(12) });
    expect(long.subject.length).toBeLessThanOrEqual(200);
    expect(long.subject.startsWith("Credit note CN-0007 from Very Long")).toBe(true);
    expect(creditNoteEmail({ ...input, customer: "  Customer Ltd " }).body.startsWith("Hello Customer Ltd,")).toBe(true);
  });
  it("building the request builds no PDF and sends nothing; the box's Send posts the credit note with its PDF", async () => {
    const build = vi.fn(async () => new Blob(["%PDF-1.7 credit"], { type: "application/pdf" }));
    const onSent = vi.fn();
    const request = creditNoteSendRequest({ ...input, noteId: CN, to: "acc@customer.test", buildPdf: build, onSent });
    expect(build).not.toHaveBeenCalled();
    expect(request).toMatchObject({ kind: "credit_note", recordId: CN, to: "acc@customer.test", mailAppOnlyAfterError: true, pdf: { filename: "credit-note-CN-0007.pdf" } });
    const fetcher = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => new Response(JSON.stringify({ status: "sent" }), { status: 200 }));
    const outcome = await sendFromBox(request, { to: "acc@customer.test", subject: request.initial!.subject, body: request.initial!.body, attach: true }, "key-00000007", fetcher as unknown as typeof fetch);
    expect(outcome).toEqual({ kind: "sent" });
    expect(build).toHaveBeenCalledTimes(1);
    const sent = JSON.parse(String(fetcher.mock.calls[0][1]?.body));
    expect(sent).toMatchObject({ kind: "credit_note", record_id: CN, attachment: { filename: "credit-note-CN-0007.pdf" } });
    expect(onSent).toHaveBeenCalledTimes(1);
  });
});

describe("the credit notes panel", () => {
  const panel = readFileSync("components/credit-notes-panel.tsx", "utf8").replace(/\r\n/g, "\n");
  it("never calls the send route itself; its button only opens the box", () => {
    expect(panel).not.toContain("/api/email/send");
    expect(panel).toContain("setEmailRequest(creditNoteSendRequest({");
    expect(panel).toContain("<SendEmailDialog request={emailRequest} onClose={() => setEmailRequest(null)} />");
    expect(panel).toContain('onClick={() => void sendToCustomer(note)}>Send to customer</Button>');
  });
  it("Send to customer shows only on an issued credit note and only when a provider is connected", () => {
    expect(panel).toContain("const connected = useEmailProviderConnected() === true;");
    expect(panel).toContain('{note.status === "issued" && connected ? <Button');
    expect(panel.match(/>Send to customer</g)).toHaveLength(1);
  });
  it("an incomplete company profile says so, in the profile error's own words, and the address lookup uses the trimmed name", () => {
    expect(panel).toContain("err instanceof CompanyProfileMissingError ? err.message : friendlyError(");
    expect(panel).toContain('.eq("name", note.customer.trim())');
  });
  it("the box stays with one credit note: a second click while it opens, is open or sends is ignored", () => {
    const fn = panel.slice(panel.indexOf("async function sendToCustomer"), panel.indexOf("const canMake"));
    expect(fn).toContain("if (!supabase || busy || emailRequest || openingSend.current || note.status !== \"issued\" || !note.credit_ref) return;");
    expect(fn.indexOf("openingSend.current = true;")).toBeLessThan(fn.indexOf("await "));
    expect(fn).toContain("} finally {" + "\n" + "      openingSend.current = false;");
    expect(panel).toContain("disabled={busy || Boolean(emailRequest)} onClick={() => void sendToCustomer(note)}>Send to customer</Button>");
  });
  it("the To is pre-filled only from this company's customers", () => {
    expect(panel).toContain('.from("customers").select("email").eq("organization_id", org).eq("name", note.customer.trim()).limit(2)');
  });
});
