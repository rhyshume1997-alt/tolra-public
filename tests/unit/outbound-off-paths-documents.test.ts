// OUTBOUND-OFF PATHS, part 2: every document / approval send path (one-click document send, job e-mail, statement draft, reopen notice,
// approval-queue send, chase approve) with EMAIL_RECIPIENT_DOMAINS = "outbound-off.invalid".
// Inputs: the REAL route handlers / lib functions, with fake auth and database; the providers are the real Microsoft Graph and Resend
// providers over a COUNTING FAKE FETCH (api.resend.com and graph.microsoft.com are never contacted). Asserts, per path: a refusal, zero
// provider calls, and no state that says "sent" (no ledger reservation completed, drafts stay drafts). Must not change: nothing leaves a
// restricted deployment.
import { NextResponse } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const S = vi.hoisted(() => ({
  rpcs: [] as string[],
  tables: {} as Record<string, Array<Record<string, unknown>>>,
  adminTables: {} as Record<string, Array<Record<string, unknown>>>,
  msToken: "fake-ms-token" as string | null,
  role: "admin",
  fake: null as null | { from: (t: string) => unknown },
}));
function chain(rows: Array<Record<string, unknown>>) {
  const q: unknown = new Proxy({}, { get: (_t, p) => (p === "then" ? (res: (v: unknown) => unknown) => res({ data: rows, error: null }) : p === "maybeSingle" || p === "single" ? async () => ({ data: rows[0] ?? null, error: null }) : () => q) });
  return q;
}
/** A filtering builder (select/eq/limit/ilike/not/is/in/order), enough for the routes under test. */
function filtering(table: string, source: Record<string, Array<Record<string, unknown>>>) {
  let rows = [...(source[table] ?? [])];
  const q: Record<string, unknown> = {
    select: () => q,
    eq: (c: string, v: unknown) => { rows = rows.filter((r) => r[c] === v); return q; },
    in: (c: string, v: unknown[]) => { rows = rows.filter((r) => v.includes(r[c])); return q; },
    ilike: (c: string, v: string) => { rows = rows.filter((r) => String(r[c]).toLowerCase() === v.toLowerCase()); return q; },
    limit: (n: number) => { rows = rows.slice(0, n); return q; },
    range: (a: number, b: number) => { rows = rows.slice(a, b + 1); return q; },
    not: () => q, is: () => q, order: () => q, neq: () => q,
    maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
    single: async () => ({ data: rows[0] ?? null, error: null }),
    then: (resolve: (v: { data: unknown[]; error: null }) => unknown) => Promise.resolve({ data: rows, error: null }).then(resolve),
  };
  return q;
}
const session = {
  from: (table: string) => (S.fake ? S.fake.from(table) : filtering(table, S.tables)),
  rpc: async (name: string) => {
    S.rpcs.push(name);
    if (name === "reserve_company_email") return { data: { send_id: "s-1", history_id: "h-1", status: "sending", replay: false }, error: null };
    if (name === "reserve_job_email") return { data: { history_id: "h-1", replay: false, status: "sending" }, error: null };
    return { data: null, error: null };
  },
};
vi.mock("@/lib/server/auth", () => ({
  sameOrigin: () => true,
  forbiddenOrigin: () => NextResponse.json({ error: "Forbidden" }, { status: 403 }),
  isErrorResponse: (v: unknown) => v instanceof NextResponse,
  jsonError: (m: string, s: number) => NextResponse.json({ error: m }, { status: s }),
  clientIp: () => "127.0.0.1",
  readJson: async (r: Request) => ({ ok: true, data: await r.json() }),
  requireProfile: vi.fn(async () => ({ supabase: session, user: { id: "u-1", email: "admin@acme.test" }, profile: { id: "u-1", organization_id: "org-a", role: S.role, secondary_role: null, full_name: "Admin" }, session: { support: false } })),
}));
vi.mock("@/lib/server/supabase-admin", () => ({ createSupabaseAdminClient: () => ({ from: (t: string) => filtering(t, S.adminTables), rpc: async (n: string) => { S.rpcs.push(`admin:${n}`); return { data: null, error: null }; } }) }));
vi.mock("@/lib/integrations/microsoft/token-source", () => ({ getDelegatedAccessToken: async () => S.msToken }));

import { POST as emailSendPOST } from "@/app/api/email/send/route";
import { POST as sendJobPOST } from "@/app/api/send-job/route";
import { POST as statementPOST } from "@/app/api/email/statement/route";
import { POST as reopenNotifyPOST } from "@/app/api/reopen-requests/notify/route";
import { POST as approvePOST } from "@/app/api/email/approve/route";
import { POST as chaseApprovePOST } from "@/app/api/chase/approve/route";
import { approveDraft } from "@/lib/email/approve-draft";
import { approveChaseDraft } from "@/lib/email/chase/approve";
import { microsoftProvider } from "@/lib/email/providers/microsoft";
import { resendProvider } from "@/lib/email/providers/resend";
import { onRecipientAllowlist, selectProvider, sendCompanyEmail } from "@/lib/email/send-company-email";
import { FakeDb } from "../support/fake-db";

const ORG = "org-a";
const DOC = "11111111-1111-4111-8111-111111111111";
const OFF = { EMAIL_RECIPIENT_DOMAINS: "outbound-off.invalid", RESEND_API_KEY: "re_fake", EMAIL_FROM: "JNR <info@jnr.test>", EMAIL_RESEND_ORG_IDS: ORG };

// Every call that could deliver mail, whichever provider: Graph sendMail, Resend POST /emails.
const calls: Array<{ url: string; method: string }> = [];
const isSend = (c: { url: string; method: string }) => /\/sendMail$/.test(c.url) || (/api\.resend\.com\/emails/.test(c.url) && c.method === "POST");
const sends = () => calls.filter(isSend);
const fakeFetch = vi.fn(async (input: unknown, init?: { method?: string }) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : (input as Request).url;
  calls.push({ url, method: (init?.method ?? (input as Request).method ?? "GET").toUpperCase() });
  if (/api\.resend\.com\/domains/.test(url)) return Response.json({ data: [{ name: "jnr.test", status: "verified" }] });
  if (/api\.resend\.com\/emails/.test(url)) return Response.json({ id: "re-1" });
  return new Response(null, { status: 202 });
});
const json = (path: string, body: unknown) => new Request(`https://app.test${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const noSentState = () => {
  for (const name of ["complete_company_email", "complete_job_email", "chase_record_sent", "admin:chase_record_sent"]) expect(S.rpcs, name).not.toContain(name);
};

beforeEach(() => {
  calls.length = 0; fakeFetch.mockClear(); S.rpcs = []; S.msToken = "fake-ms-token"; S.role = "admin"; S.fake = null;
  const row = { id: DOC, organization_id: ORG, customer: "Customer Ltd", supplier: "Supplier Ltd", customer_id: null, customer_email: "buyer@acme.test", status: "issued", quote_ref: "Q-1", invoice_ref: "INV-1", po_ref: "PO-1", po_number: "PO-1", dn_number: "DN-1", credit_ref: "CN-1", so_number: "SO-1" };
  S.tables = {
    quotes: [row], invoices: [row], purchase_orders: [row], delivery_notes: [row], credit_notes: [row], sales_orders: [row], complaints: [row],
    customers: [{ organization_id: ORG, name: "Customer Ltd", email: "buyer@acme.test" }], suppliers: [{ organization_id: ORG, name: "Supplier Ltd", email: "buyer@acme.test" }],
    user_profiles: [{ organization_id: ORG, email: "me@acme.test", workshop_email: null }],
    organization_settings: [{ organization_id: ORG, hidden_nav: ["complaints:on"] }],
    jobs: [{ id: DOC, organization_id: ORG, customer: "Customer Ltd", customer_email: "buyer@acme.test" }],
    reopen_requests: [{ id: DOC, organization_id: ORG, record_ref: "J-1", reason: "Fix", requested_by: "u-1", requested_at: new Date().toISOString(), status: "pending", approval_mode: "admin", reopened_at: null }],
  };
  S.adminTables = { organization_members: [{ organization_id: ORG, user_id: "a-1", role: "admin", secondary_role: null, active: true, support: false }], user_profiles: [{ id: "a-1", email: "boss@acme.test", active: true }] };
  vi.stubGlobal("fetch", fakeFetch);
  for (const [k, v] of Object.entries(OFF)) vi.stubEnv(k, v);
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

const KINDS = ["quote", "invoice", "purchase_order", "delivery_note", "credit_note", "sales_order", "complaint"] as const;
const emailBody = (kind: string) => ({ kind, record_id: DOC, to: ["buyer@acme.test"], subject: "Doc", text: "Hello", idempotency_key: "fixture-key-0001" });

describe("document send: POST /api/email/send (quote, invoice, PO, delivery note, credit note, sales order, complaint)", () => {
  for (const provider of ["microsoft", "resend"] as const) {
    it.each(KINDS)(`%s via ${provider}: 403 recipient_refused, no provider call, nothing reserved or recorded as sent`, async (kind) => {
      S.msToken = provider === "microsoft" ? "fake-ms-token" : null;
      const res = await emailSendPOST(json("/api/email/send", emailBody(kind)));
      expect(res.status).toBe(403);
      const body = await res.json();
      expect(body).toMatchObject({ status: "failed", code: "recipient_refused" });
      expect(sends()).toEqual([]);
      expect(S.rpcs).not.toContain("reserve_company_email");
      noSentState();
    });
  }
  it("control: unrestricted, the same Microsoft send does reach Graph once (the switch is the only difference)", async () => {
    vi.stubEnv("EMAIL_RECIPIENT_DOMAINS", "");
    const res = await emailSendPOST(json("/api/email/send", emailBody("invoice")));
    expect(res.status).toBe(200);
    expect(sends().length).toBe(1);
  });
});

describe("job e-mail: POST /api/send-job", () => {
  for (const provider of ["microsoft", "resend"] as const) {
    it(`via ${provider}: 403, no provider call, reserve_job_email never called`, async () => {
      S.msToken = provider === "microsoft" ? "fake-ms-token" : null;
      const res = await sendJobPOST(json("/api/send-job", { job_id: DOC, recipient_email: "buyer@acme.test", subject: "Job", body: "Hello" }));
      expect(res.status).toBe(403);
      expect(sends()).toEqual([]);
      expect(S.rpcs).not.toContain("reserve_job_email");
      noSentState();
    });
  }
});

describe("statement and reopen notice", () => {
  it("POST /api/email/statement (draft only): refused, no provider call, no draft saved", async () => {
    S.tables.customers = [{ id: DOC, organization_id: ORG, name: "Customer Ltd", email: "buyer@acme.test" }];
    const res = await statementPOST(json("/api/email/statement", { customer_id: DOC, idempotency_key: "22222222-2222-4222-8222-222222222222" }));
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(sends()).toEqual([]);
    expect(S.rpcs).not.toContain("reserve_company_email");
    expect(JSON.stringify(await res.json())).not.toMatch(/"drafted"|"sent"/);
  });
  for (const provider of ["microsoft", "resend"] as const) {
    it(`POST /api/reopen-requests/notify (admin alert e-mail) via ${provider}: emailed:false, no provider call`, async () => {
      S.msToken = provider === "microsoft" ? "fake-ms-token" : null;
      const res = await reopenNotifyPOST(json("/api/reopen-requests/notify", { requestId: DOC }));
      expect(await res.json()).toEqual({ emailed: false, reason: "recipient_refused" });
      expect(sends()).toEqual([]);
      expect(S.rpcs).not.toContain("reserve_company_email");
    });
  }
});

// The approval queue and chase approve, with the REAL sendCompanyEmail and REAL providers (counting fake fetch / fake Resend client).
const resendClient = { emails: { send: vi.fn(async () => ({ data: { id: "re-1" }, error: null })) } };
const realProvider = (name: "microsoft" | "resend") => (name === "microsoft" ? microsoftProvider("fake-ms-token", fakeFetch as never) : resendProvider("re_fake", "JNR <info@jnr.test>", resendClient as never));
const providerCalls = () => sends().length + resendClient.emails.send.mock.calls.length;

describe("approval queue: lib/email/approve-draft.ts (approve and send a saved draft)", () => {
  const draftDb = () => {
    const fake = new FakeDb({
      customers: [{ id: "c-1", organization_id: ORG, name: "Acme Ltd", email: "buyer@acme.test" }],
      quotes: [{ id: DOC, organization_id: ORG, customer: "Acme Ltd" }],
      user_profiles: [{ id: "u-1", organization_id: ORG, email: "office@ourco.test", workshop_email: null }],
      email_history: [{ id: "d-1", organization_id: ORG, to_email: "buyer@acme.test", subject: "Quote Q-1", body: "Please find our quote.", status: "drafted", drafted_by: "u-1", related_to_type: "quote", related_to_id: DOC }],
    });
    return { fake, db: { from: (t: string) => fake.from(t), rpc: async (n: string) => { S.rpcs.push(n); return { data: null, error: null }; } } };
  };
  for (const name of ["microsoft", "resend"] as const) {
    it(`via ${name}: refused, the provider is never called, the draft stays a draft (never 'sent')`, async () => {
      resendClient.emails.send.mockClear();
      const { fake, db } = draftDb();
      const out = await approveDraft({ org: ORG, user: "u-1", draftId: "d-1", subject: "Quote Q-1", body: "Please find our quote.", to: "buyer@acme.test" },
        { db: db as never, provider: async () => realProvider(name), send: (mail, provider) => sendCompanyEmail(mail, { db: db as never, provider, env: OFF }) });
      expect(out.status).toBeGreaterThanOrEqual(400);
      expect(out.body.status).toBe("failed");
      expect(providerCalls()).toBe(0);
      expect(fake.rows("email_history")).toHaveLength(1);
      expect(fake.rows("email_history")[0]).toMatchObject({ status: "drafted" });
      expect(S.rpcs).not.toContain("reserve_company_email");
      noSentState();
    });
  }
  it("route: POST /api/email/approve (real selectProvider, Microsoft-connected company) refuses and calls no provider", async () => {
    S.tables.email_history = [{ id: DOC, organization_id: ORG, to_email: "buyer@acme.test", subject: "Quote Q-1", body: "Please find our quote.", status: "drafted", drafted_by: "u-1", related_to_type: "quote", related_to_id: DOC }];
    const res = await approvePOST(json("/api/email/approve", { draft_id: DOC, subject: "Quote Q-1", body: "Please find our quote.", to: "buyer@acme.test" }));
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(sends()).toEqual([]);
    expect(S.rpcs).not.toContain("reserve_company_email");
    expect(JSON.stringify(await res.json())).not.toMatch(/"status":"sent"/);
  });
});

describe("chase approve: lib/email/chase/approve.ts and POST /api/chase/approve", () => {
  const chaseDbs = () => {
    const db = new FakeDb({
      email_history: [{ id: DOC, organization_id: ORG, to_email: "pay@acme.test", subject: "Overdue invoice INV-1", body: "Please pay", status: "drafted", related_to_type: "invoice", related_to_id: "inv-1" }],
      chase_sends: [{ id: "cs-1", organization_id: ORG, invoice_id: "inv-1", status: "drafted", draft_history_id: DOC }],
      invoices: [{ id: "inv-1", organization_id: ORG, customer: "Acme Ltd", invoice_ref: "INV-1", status: "sent", total: 120, amount_paid: 0, credited_amount: 0, refunded_amount: 0, payment_unverified: false }],
      customers: [{ id: "c1", organization_id: ORG, name: "Acme Ltd", email: "pay@acme.test" }],
      chase_pauses: [], email_schedules: [], user_profiles: [{ organization_id: ORG, email: "office@jnr.test" }],
    });
    const rpc = async (n: string) => { S.rpcs.push(n); return { data: null, error: null }; };
    const admin = Object.assign(new FakeDb({ email_history: [] }), { rpc: async (n: string) => { S.rpcs.push(`admin:${n}`); return { data: { recorded: true }, error: null }; } });
    return { db, dbx: Object.assign(db, { rpc }), admin };
  };
  for (const name of ["microsoft", "resend"] as const) {
    it(`via ${name}: refused (403), provider never called, draft restored to 'drafted', chase_record_sent never called`, async () => {
      resendClient.emails.send.mockClear();
      const { db, dbx, admin } = chaseDbs();
      const out = await approveChaseDraft(
        { organizationId: ORG, userId: "u-1", draftId: DOC, today: "2026-11-13", expectedTo: "pay@acme.test", expectedSubject: "Overdue invoice INV-1", expectedBody: "Please pay" },
        { db: dbx as never, admin: admin as never, provider: async () => realProvider(name), send: (input, provider) => sendCompanyEmail(input, { db: dbx as never, provider: provider as never, env: OFF }), allowlisted: (a) => onRecipientAllowlist(a, OFF.EMAIL_RECIPIENT_DOMAINS) });
      expect(out).toMatchObject({ status: "refused", http: 403 });
      expect(providerCalls()).toBe(0);
      expect(db.rows("email_history")[0]).toMatchObject({ status: "drafted" });
      expect(S.rpcs).not.toContain("admin:chase_record_sent");
      noSentState();
    });
  }
  it("route: POST /api/chase/approve with the real selectProvider refuses and calls no provider", async () => {
    const { db } = chaseDbs();
    S.fake = db;
    S.adminTables = { ...S.adminTables, email_schedules: [] };
    const res = await chaseApprovePOST(json("/api/chase/approve", { history_id: DOC, expected_to: "pay@acme.test", expected_subject: "Overdue invoice INV-1", expected_body: "Please pay" }));
    expect(await res.clone().json()).toMatchObject({ status: "refused", error: expect.stringContaining("switched off") });
    expect(db.rows("email_history")[0]).toMatchObject({ status: "drafted" });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(sends()).toEqual([]);
    expect(JSON.stringify(await res.json())).not.toMatch(/"status":"sent"/);
  });
});

describe("sendCompanyEmail itself (the funnel every document, invoice reminder, PO, delivery note, RFQ and job send goes through)", () => {
  it.each(["quote", "invoice", "purchase_order", "delivery_note", "rfq", "job", "invoice_reminder", "sales_order", "statement", "complaint", "credit_note", "alert", "timesheet"] as const)("kind %s: refused with recipient_refused before any selection, provider call or ledger write", async (kind) => {
    const providers = { microsoft: () => realProvider("microsoft"), resend: () => realProvider("resend") };
    const db = { rpc: vi.fn(), from: vi.fn() } as never;
    const out = await sendCompanyEmail({ organizationId: ORG, userId: "u-1", kind, to: ["buyer@acme.test"], subject: "S", text: "T", recordType: "general", recordId: "r-1" },
      { db, env: OFF, getToken: async () => "fake-ms-token", providers: providers as never, resendAllowed: async () => true });
    expect(out).toMatchObject({ ok: false, code: "recipient_refused" });
    expect(providerCalls()).toBe(0);
    expect((db as unknown as { rpc: ReturnType<typeof vi.fn> }).rpc).not.toHaveBeenCalled();
  });
  it("a caller-supplied provider (deps.provider) cannot bypass it either", async () => {
    const p = realProvider("microsoft");
    const out = await sendCompanyEmail({ organizationId: ORG, userId: "u-1", kind: "quote", to: ["buyer@acme.test"], subject: "S", text: "T" }, { db: { rpc: vi.fn(), from: vi.fn() } as never, env: OFF, provider: p });
    expect(out).toMatchObject({ ok: false, code: "recipient_refused" });
    expect(providerCalls()).toBe(0);
  });
  it("last line of defence: the providers themselves refuse when a path forgot checkInput", async () => {
    for (const name of ["microsoft", "resend"] as const) {
      const out = await realProvider(name).send({ to: ["buyer@acme.test"], cc: [], subject: "S", text: "T", attachments: [] });
      expect(out).toMatchObject({ outcome: "failed", detail: "recipient_refused" });
    }
    expect(providerCalls()).toBe(0);
    expect(await selectProvider(ORG, { env: OFF, getToken: async () => "t" })).toBeTruthy(); // selection alone is not a send
  });
});
