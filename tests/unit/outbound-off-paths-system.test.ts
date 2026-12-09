// OUTBOUND-OFF PATHS, part 3: invitations, scheduled timesheet e-mails, the customer portal sign-in mail, the test-send routes, the
// Microsoft test route (read only), and the paths the switch does NOT cover (error alerts, Supabase Auth e-mails: asserted as GAPs).
// With EMAIL_RECIPIENT_DOMAINS = "outbound-off.invalid", every path that goes through lib/email/send-company-email (checkInput) must be
// refused before the Microsoft Graph / Resend provider is called. Providers are the real ones over a COUNTING FAKE FETCH / fake Resend
// client: no mail can leave. Must not change: a restricted deployment writes to nobody outside its list.
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { NextResponse } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const S = vi.hoisted(() => ({
  rpcs: [] as string[],
  tables: {} as Record<string, Array<Record<string, unknown>>>,
  msToken: "fake-ms-token" as string | null,
  resendSends: 0,
  authMail: [] as string[],
}));
function filtering(table: string) {
  let rows = [...(S.tables[table] ?? [])];
  const q: Record<string, unknown> = {
    select: () => q,
    eq: (c: string, v: unknown) => { rows = rows.filter((r) => r[c] === v); return q; },
    limit: () => q, order: () => q, not: () => q, is: () => q, in: () => q,
    maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
    single: async () => ({ data: rows[0] ?? null, error: null }),
    then: (resolve: (v: { data: unknown[]; error: null }) => unknown) => Promise.resolve({ data: rows, error: null }).then(resolve),
  };
  return q;
}
const session = {
  from: (t: string) => filtering(t),
  rpc: async (name: string) => {
    S.rpcs.push(name);
    if (name === "integration_invite_create") return { data: { id: "inv-1", expires_at: "2027-01-01T00:00:00Z", recipient: "acct@example.com" }, error: null };
    if (name === "create_accountant_invite") return { data: { id: "ai-1", email: "acct@example.com", expires_at: "2027-01-01T00:00:00Z" }, error: null };
    if (name === "reserve_company_email") return { data: { send_id: "s-1", history_id: "h-1", status: "sending", replay: false }, error: null };
    return { data: null, error: null };
  },
};
vi.mock("@/lib/server/auth", () => ({
  sameOrigin: () => true,
  forbiddenOrigin: () => NextResponse.json({ error: "Forbidden" }, { status: 403 }),
  isErrorResponse: (v: unknown) => v instanceof NextResponse,
  jsonError: (m: string, s: number) => NextResponse.json({ error: m }, { status: s }),
  clientIp: () => "127.0.0.1",
  mfaRequired: () => NextResponse.json({ error: "mfa" }, { status: 403 }),
  readJson: async (r: Request) => ({ ok: true, data: await r.json() }),
  requireProfile: vi.fn(async () => ({ supabase: session, user: { id: "u-1", email: "admin@acme.test" }, profile: { id: "u-1", organization_id: "org-a", role: "admin", secondary_role: null }, session: { support: false } })),
}));
vi.mock("@/lib/server/admin-users", () => ({ requireAal2: async () => null, requireRecentAal2: async () => null }));
vi.mock("@/lib/server/supabase-admin", () => ({ createSupabaseAdminClient: () => ({ from: (t: string) => filtering(t), rpc: () => Object.assign(Promise.resolve({ data: true, error: null }), { abortSignal: () => Promise.resolve({ data: true, error: null }) }) }) }));
vi.mock("@/lib/integrations/microsoft/token-source", () => ({ getDelegatedAccessToken: async () => S.msToken }));
vi.mock("@/lib/integrations/server", async (original) => ({ ...(await original<typeof import("@/lib/integrations/server")>()), xeroReady: async () => ({ config: {}, key: Buffer.alloc(32) }) }));
vi.mock("@/lib/integrations/app-credentials", async (original) => ({ ...(await original<typeof import("@/lib/integrations/app-credentials")>()), siteOrigin: () => "https://app.test" }));
vi.mock("@/lib/integrations/invite", async (original) => ({
  ...(await original<typeof import("@/lib/integrations/invite")>()),
  allowedInviteRedirect: () => true, inviteRateOk: async () => true, logInviteRefusal: async () => "corr-1",
  issueInviteCode: async () => ({ ok: true, organizationId: "org-a", recipient: "acct@example.com", companyName: "Acme", code: "12345678" }),
  peekInvite: async () => ({ companyName: "Acme", recipientHint: "a***@example.com" }),
}));
// Supabase Auth's own e-mails (reset, invite) go out through Supabase, not Tolra's providers: a counting fake.
vi.mock("@supabase/supabase-js", async (original) => ({
  ...(await original<typeof import("@supabase/supabase-js")>()),
  createClient: () => ({ auth: { resetPasswordForEmail: async (email: string) => { S.authMail.push(`reset:${email}`); return { error: null }; } } }),
}));
const alertClient = vi.hoisted(() => ({ send: vi.fn(async () => ({ data: { id: "a-1" }, error: null })) }));
vi.mock("@/lib/resend", () => ({ resend: { emails: alertClient } }));

import { POST as inviteCreatePOST } from "@/app/api/integrations/invite/route";
import { POST as inviteRefPOST } from "@/app/api/integrations/invite/[ref]/route";
import { POST as accountantInvitePOST } from "@/app/api/integrations/accountant-invite/route";
import { POST as testSendPOST } from "@/app/api/integrations/resend/test-send/route";
import { POST as msTestPOST } from "@/app/api/integrations/microsoft/test/route";
import { POST as authResetPOST } from "@/app/api/auth/reset/route";
import { sendInviteCodeEmail, sendInviteLinkEmail } from "@/lib/integrations/invite-mail";
import { sendAccountantInviteEmail } from "@/lib/integrations/accountant-invite-mail";
import { sendPortalSigninEmail } from "@/lib/portal/mail";
import { resendTestSend, resetTestSendLimiter } from "@/lib/email/resend-test-send";
import { runTimesheets } from "@/lib/email/schedules/timesheet";
import { dueOccurrence } from "@/lib/email/schedules/due";
import { type EmailScheduleRow } from "@/lib/email/schedules/store";
import { sendCompanyEmail } from "@/lib/email/send-company-email";
import { reportServerError } from "@/lib/server/error-alert";
import { getProfile } from "@/lib/integrations/microsoft/client";
import { FakeDb } from "../support/fake-db";
import { DEFAULT_TIME_SETTINGS, type AttendanceEvent } from "@/lib/time-sheet";

const loadTimeData = vi.hoisted(() => vi.fn());
vi.mock("@/lib/time-data", async (original) => ({ ...(await original<typeof import("@/lib/time-data")>()), loadTimeData: (...args: unknown[]) => loadTimeData(...args) }));

const ORG = "org-a";
const OFF = { EMAIL_RECIPIENT_DOMAINS: "outbound-off.invalid", RESEND_API_KEY: "re_fake", EMAIL_FROM: "JNR <info@jnr.test>", EMAIL_RESEND_ORG_IDS: ORG };

const calls: Array<{ url: string; method: string }> = [];
const isSend = (c: { url: string; method: string }) => /\/sendMail$/.test(c.url) || (/api\.resend\.com\/emails/.test(c.url) && c.method === "POST");
const sends = () => calls.filter(isSend);
const fakeFetch = vi.fn(async (input: unknown, init?: { method?: string }) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : (input as Request).url;
  calls.push({ url, method: (init?.method ?? (input as Request).method ?? "GET").toUpperCase() });
  if (/api\.resend\.com\/domains/.test(url)) return Response.json({ data: [{ name: "jnr.test", status: "verified" }] });
  if (/api\.resend\.com\/emails/.test(url)) return Response.json({ id: "re-1" });
  if (/\/me(\?|$)/.test(url)) return Response.json({ id: "u", mail: "box@acme.test", displayName: "Box" });
  return new Response(null, { status: 202 });
});
const json = (path: string, body: unknown) => new Request(`https://app.test${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

beforeEach(() => {
  calls.length = 0; fakeFetch.mockClear(); S.rpcs = []; S.msToken = "fake-ms-token"; S.authMail = []; alertClient.send.mockClear(); resetTestSendLimiter();
  S.tables = { organizations: [{ id: ORG, name: "Acme Ltd" }] };
  vi.stubGlobal("fetch", fakeFetch);
  for (const [k, v] of Object.entries(OFF)) vi.stubEnv(k, v);
  vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://app.test");
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

const providers = ["microsoft", "resend"] as const;
const setProvider = (p: (typeof providers)[number]) => { S.msToken = p === "microsoft" ? "fake-ms-token" : null; };

describe("invitations", () => {
  for (const p of providers) {
    it(`Xero connect link e-mail (sendInviteLinkEmail) via ${p}: not sent, no provider call, nothing reserved`, async () => {
      setProvider(p);
      const out = await sendInviteLinkEmail({ organizationId: ORG, userId: "u-1", inviteId: "inv-1", to: "acct@example.com", companyName: "Acme", url: "https://app.test/x" }, { db: session as never });
      expect(out.ok).toBe(false);
      expect(sends()).toEqual([]);
      expect(S.rpcs).not.toContain("reserve_company_email");
    });
    it(`Xero connect code e-mail (sendInviteCodeEmail) via ${p}: not sent, no provider call`, async () => {
      setProvider(p);
      const out = await sendInviteCodeEmail({ organizationId: ORG, to: "acct@example.com", companyName: "Acme", code: "12345678" });
      expect(out.ok).toBe(false);
      expect(sends()).toEqual([]);
    });
  }
  it("POST /api/integrations/invite: 502, the new invite is revoked again, 'sent' is never reported", async () => {
    const res = await inviteCreatePOST(json("/api/integrations/invite", { email: "acct@example.com" }));
    expect(res.status).toBe(502);
    expect(await res.json()).not.toHaveProperty("sent");
    expect(S.rpcs).toContain("integration_invite_revoke");
    expect(sends()).toEqual([]);
  });
  it("POST /api/integrations/invite/[ref] action=send (public code e-mail): 503 mail_failed, no provider call", async () => {
    const form = new FormData(); form.set("action", "send");
    const res = await inviteRefPOST(new Request("https://app.test/api/integrations/invite/ref", { method: "POST", body: form }), { params: Promise.resolve({ ref: "a".repeat(22) }) });
    expect(res.status).toBe(503);
    expect(sends()).toEqual([]);
  });
  it("accountant invite e-mail (sendAccountantInviteEmail, Tolra's Resend sender): not sent, Resend never called", async () => {
    const out = await sendAccountantInviteEmail({ organizationId: ORG, to: "acct@example.com", companyName: "Acme", url: "https://app.test/i" });
    expect(out.ok).toBe(false);
    expect(sends()).toEqual([]);
  });
  it("POST /api/integrations/accountant-invite with send:true: 201 with sent:false and a sendProblem; Resend never called", async () => {
    const res = await accountantInvitePOST(json("/api/integrations/accountant-invite", { email: "acct@example.com", send: true }));
    const body = await res.json();
    expect(body.sent).toBe(false);
    expect(body.sendProblem).toEqual(expect.any(String));
    expect(sends()).toEqual([]);
  });
});

describe("scheduled timesheet e-mails (lib/email/schedules/timesheet.ts, run by /api/cron/email-schedules and /api/cron/daily)", () => {
  const A = "user-a";
  const ev = (action: AttendanceEvent["action"], iso: string, n: number): AttendanceEvent => ({ id: `e${n}`, user_id: A, action, at: iso, source: "clock" });
  const schedule: EmailScheduleRow = { id: "sch-2", organization_id: ORG, kind: "timesheet", enabled: true, frequency: "weekly", weekday: 1, time_of_day: "09:00", run_at: null, timezone: "Europe/London", recipients: null, last_run_at: null, updated_at: "2026-10-01T00:00:00Z" };
  const now = new Date("2026-10-26T09:05:00Z");
  for (const p of providers) {
    it(`via ${p}: every e-mail is refused (recipient_refused), nothing is sent, timesheet_sends is not written`, async () => {
      setProvider(p);
      loadTimeData.mockResolvedValue({ events: [ev("in", "2026-10-19T07:00:00Z", 1), ev("out", "2026-10-19T15:30:00Z", 2)], labour: [], settings: { ...DEFAULT_TIME_SETTINGS }, bankHolidays: new Map(), jobs: {} });
      const db = new FakeDb({
        organization_members: [{ organization_id: ORG, user_id: "boss", role: "admin", secondary_role: null, active: true, support: false, expires_at: null }],
        user_profiles: [{ id: "boss", email: "boss@jnr.test", full_name: "Boss" }, { id: A, email: "a@jnr.test", full_name: "Alex" }],
        organizations: [{ id: ORG, name: "JNR" }],
      });
      const out = await runTimesheets(db as never, schedule, dueOccurrence(schedule, now)!, now, {
        send: (input, deps) => sendCompanyEmail(input, { ...deps, db: session as never }),
      });
      expect(out).toMatchObject({ sent: 0, drafted: 0, failed: 1 });
      expect(out.error).toContain("recipient_refused");
      expect(sends()).toEqual([]);
      expect(S.rpcs).not.toContain("reserve_company_email");
      expect(db.rows("timesheet_sends")).toEqual([]);
    });
  }
});

describe("customer portal sign-in mail (lib/portal/mail.ts, the platform's Resend sender)", () => {
  it("returns false and never calls Resend", async () => {
    const send = vi.fn(async () => ({ data: { id: "x" }, error: null }));
    const { resendProvider } = await import("@/lib/email/providers/resend");
    const ok = await sendPortalSigninEmail({ to: "customer@example.com", companyName: "Acme", customerName: "C", link: "https://app.test/p", code: "12345678" },
      { env: OFF, providers: { resend: (key: string, from: string) => resendProvider(key, from, { emails: { send } } as never) } });
    expect(ok).toBe(false);
    expect(send).not.toHaveBeenCalled();
    expect(sends()).toEqual([]);
  });
});

describe("test-send routes", () => {
  it("POST /api/integrations/resend/test-send: 403 recipient_refused, Resend never called, no audit row claiming a send", async () => {
    const res = await testSendPOST(json("/api/integrations/resend/test-send", {}));
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ ok: false, code: "recipient_refused" });
    expect(sends()).toEqual([]);
    expect(S.rpcs).not.toContain("write_audit");
  });
  it("resendTestSend (lib): same, with a fake Resend provider whose send is counted", async () => {
    const send = vi.fn(async () => ({ outcome: "accepted" as const, detail: "ok" }));
    const out = await resendTestSend({ organizationId: ORG, adminEmail: "admin@acme.test" }, { env: OFF, providers: { resend: () => ({ name: "resend", send }) } });
    expect(out).toMatchObject({ status: 403, outcome: null, body: { ok: false, code: "recipient_refused" } });
    expect(send).not.toHaveBeenCalled();
  });
  it("POST /api/integrations/microsoft/test is read only: it asks Graph for GET /me and sends nothing", async () => {
    const profile = await getProfile("fake-token", fakeFetch as never);
    expect(profile.mailbox).toBe("box@acme.test");
    expect(calls.every((c) => c.method === "GET")).toBe(true);
    for (const file of ["app/api/integrations/microsoft/test/route.ts", "lib/integrations/microsoft/connect.ts"]) expect(readFileSync(file, "utf8"), file).not.toMatch(/sendMail|sendCompanyEmail|resendFromEnv/);
    expect(typeof msTestPOST).toBe("function");
  });
});

// ---- Paths the switch does NOT cover (GAPs). These assert today's behaviour so the audit is reproducible; if one is fixed, flip it. ----
describe("Paths the switch does not cover: error alert fixed; Supabase Auth mails exempt on purpose (docs/release/RELEASE_CANDIDATE_PLAN.md) by EMAIL_RECIPIENT_DOMAINS", () => {
  it("FIXED (was GAP-1) error alerts are refused when the switch is set and the alert address is not on the list", async () => {
    vi.stubEnv("ALERT_EMAIL_TO", "owner@example.com");
    vi.stubEnv("VERCEL_ENV", "");
    const out = await reportServerError({ route: "/api/x", error: new Error("boom"), source: "server" });
    expect(out).toEqual({ sent: false, reason: "outbound-off" });
    expect(alertClient.send).not.toHaveBeenCalled();
  });
  it("an alert to an address ON the list still goes (the switch is a list, not a total ban)", async () => {
    vi.stubEnv("ALERT_EMAIL_TO", "owner@listed.test");
    vi.stubEnv("EMAIL_RECIPIENT_DOMAINS", "listed.test");
    vi.stubEnv("VERCEL_ENV", "");
    const out = await reportServerError({ route: "/api/y", error: new Error("boom2"), source: "server" });
    expect(out).toEqual({ sent: true, reason: "sent" });
  });
  it("EXEMPT (documented) password reset e-mail (POST /api/auth/reset) is sent by Supabase Auth, outside Tolra's providers: not refused", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://fake.supabase.test");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon");
    const res = await authResetPOST(new Request("https://app.test/api/auth/reset", { method: "POST", headers: { "content-type": "application/json", origin: "https://app.test" }, body: JSON.stringify({ identifier: "someone@example.com" }) }));
    expect(res.status).toBe(200);
    expect(S.authMail).toEqual(["reset:someone@example.com"]); // NOT refused
  });
  it("EXEMPT (documented) the admin reset link and the accountant 'new login' invite are also Supabase Auth e-mails with no reference to the recipient policy (static)", () => {
    for (const [file, call] of [["app/api/admin/users/reset-link/route.ts", "resetPasswordForEmail"], ["app/api/integrations/accountant-invite/[token]/route.ts", "inviteUserByEmail"], ["app/api/auth/reset/route.ts", "resetPasswordForEmail"]] as const) {
      const src = readFileSync(file, "utf8");
      expect(src, file).toContain(call);
      expect(src, file).not.toMatch(/EMAIL_RECIPIENT_DOMAINS|recipient-policy|refusedRecipients|checkInput/);
    }
  });
});

describe("inventory: nothing outside the guarded funnel calls a mail provider (static)", () => {
  it("only the listed files reach Graph sendMail/reply/forward or a Resend client", () => {
    const send = /graph\.microsoft\.com\/v1\.0\/me\/sendMail|\/sendMail"|emails\.send\(/;
    const expected = ["lib/email/providers/microsoft.ts", "lib/email/providers/resend.ts", "lib/m365/graph.ts", "lib/server/error-alert.ts"];
    const hits = execSync(`grep -rlE '${send.source.replace(/'/g, "")}' app lib --include=*.ts --include=*.tsx || true`, { encoding: "utf8" }).split("\n").filter(Boolean).sort();
    expect(hits).toEqual(expected.sort());
  });
});
