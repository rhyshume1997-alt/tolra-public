/**
 * PR 22 (Track B): the accountant invite e-mailed by Tolra's own sender instead of the admin's mailto. Pins: (1) the sender is the
 * deployment's Resend (or the mock off Vercel), never the company's mailbox, and any failure is a plain "not sent" that leaves the link;
 * (2) nothing is sent without a click: the route e-mails only when the request says `send: true` (the "Invite and send e-mail" button),
 * once, to the invite's own address, after the invite was made; "Make link only" sends nothing; (3) the card shows the mail-app link
 * only when Tolra did not e-mail it.
 */
import { readFileSync } from "node:fs";
import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const mail = vi.hoisted(() => ({ calls: [] as Array<Record<string, unknown>>, answer: { ok: true } as { ok: true } | { ok: false; error: string } }));
const userClient = {
  rpc: vi.fn(async (fn: string) => (fn === "create_accountant_invite" ? { data: { id: "inv-1", email: "acct@firm.example", expires_at: "2026-12-14T12:00:00Z" }, error: null } : { data: null, error: null })),
  from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { name: "Alpha Ltd" }, error: null }) }) }) }),
};
vi.mock("@/lib/server/auth", () => ({
  sameOrigin: () => true,
  forbiddenOrigin: () => NextResponse.json({ error: "Forbidden" }, { status: 403 }),
  isErrorResponse: (v: unknown) => v instanceof NextResponse,
  jsonError: (m: string, s: number) => NextResponse.json({ error: m }, { status: s }),
  readJson: async (r: Request) => ({ ok: true, data: await r.json() }),
  mfaRequired: () => NextResponse.json({ error: "mfa" }, { status: 403 }),
  requireProfile: vi.fn(async () => ({ supabase: userClient, user: { id: "admin-1" }, profile: { organization_id: "org-1", role: "admin" }, session: null })),
}));
vi.mock("@/lib/server/admin-users", () => ({ requireAal2: async () => null }));
vi.mock("@/lib/integrations/accountant-invite-mail", async (original) => ({
  ...(await original<typeof import("@/lib/integrations/accountant-invite-mail")>()),
  sendAccountantInviteEmail: vi.fn(async (input: Record<string, unknown>) => { mail.calls.push(input); return mail.answer; }),
}));

import type { EmailProvider } from "@/lib/email/providers/types";

const SITE = "https://app.example.test";
const create = (body: unknown) => new Request(`${SITE}/api/integrations/accountant-invite`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

beforeEach(() => { mail.calls = []; mail.answer = { ok: true }; vi.stubEnv("NEXT_PUBLIC_SITE_URL", SITE); });

describe("POST /api/integrations/accountant-invite: e-mails only on the admin's explicit send", () => {
  it("send: true (\"Invite and send e-mail\"): Tolra's sender e-mails the invite's own address, once, with the new link", async () => {
    const { POST } = await import("@/app/api/integrations/accountant-invite/route");
    const res = await POST(create({ email: "acct@firm.example", send: true }));
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(mail.calls).toHaveLength(1);
    expect(mail.calls[0]).toEqual({ organizationId: "org-1", to: "acct@firm.example", companyName: "Alpha Ltd", url: body.url });
    expect(body).toMatchObject({ sent: true, sendProblem: null });
  });
  it("no send flag (\"Make link only\") or send: false: nothing is e-mailed; the link and mailto come back as before", async () => {
    const { POST } = await import("@/app/api/integrations/accountant-invite/route");
    for (const extra of [{}, { send: false }]) {
      const body = await (await POST(create({ email: "acct@firm.example", ...extra }))).json();
      expect(body).toMatchObject({ sent: false, sendProblem: null });
      expect(body.mailto).toMatch(/^mailto:/);
    }
    expect(mail.calls).toEqual([]);
  });
  it("a failed send still answers with the invite and the link, and says it wasn't e-mailed", async () => {
    const { POST } = await import("@/app/api/integrations/accountant-invite/route");
    const { INVITE_NOT_SENT } = await import("@/lib/integrations/accountant-invite-mail");
    mail.answer = { ok: false, error: INVITE_NOT_SENT };
    const res = await POST(create({ email: "acct@firm.example", send: true }));
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ sent: false, sendProblem: INVITE_NOT_SENT, url: expect.stringContaining("/api/integrations/accountant-invite/") });
  });
});

describe("sendAccountantInviteEmail: Tolra's own sender only", () => {
  const input = { organizationId: "org-1", to: "acct@firm.example", companyName: "Alpha Ltd", url: `${SITE}/api/integrations/accountant-invite/${"A".repeat(43)}` };
  const real = async () => (await vi.importActual<typeof import("@/lib/integrations/accountant-invite-mail")>("@/lib/integrations/accountant-invite-mail"));
  const capture = (outcome: "accepted" | "failed" | "unknown" | "throw") => {
    const sent: Array<{ to: string[]; subject: string; text: string; from?: string }> = [];
    const resend = (apiKey: string, from: string): EmailProvider => ({ name: "resend", send: async (email) => { if (outcome === "throw") throw new Error("down"); sent.push({ to: email.to, subject: email.subject, text: email.text, from }); return { outcome, detail: "" }; } } as EmailProvider);
    return { sent, resend };
  };
  it("sends through the deployment's Resend with the invite's text and link", async () => {
    const { sendAccountantInviteEmail } = await real();
    const { sent, resend } = capture("accepted");
    expect(await sendAccountantInviteEmail(input, { env: { RESEND_API_KEY: "re_x", EMAIL_FROM: "Tolra <noreply@example.test>", EMAIL_RESEND_ORG_IDS: "org-1" }, providers: { resend } })).toEqual({ ok: true });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: ["acct@firm.example"], subject: "Join Alpha Ltd on Tolra (read only)", from: "Tolra <noreply@example.test>" });
    expect(sent[0].text).toContain(input.url);
  });
  it("no Resend on this server, or the mock on a deployment: not sent, in fixed words", async () => {
    const { INVITE_NO_SENDER, sendAccountantInviteEmail } = await real();
    expect(await sendAccountantInviteEmail(input, { env: {} })).toEqual({ ok: false, error: INVITE_NO_SENDER });
    expect(await sendAccountantInviteEmail(input, { env: { EMAIL_PROVIDER: "mock", VERCEL_ENV: "preview" } })).toEqual({ ok: false, error: INVITE_NO_SENDER });
  });
  it("a refusal is \"not sent\"; an unknown answer or an error (a timeout) is \"may have been sent\"; never retried, no address or link in it", async () => {
    const { INVITE_MAYBE_SENT, INVITE_NOT_SENT, sendAccountantInviteEmail } = await real();
    const env = { RESEND_API_KEY: "re_x", EMAIL_FROM: "Tolra <noreply@example.test>", EMAIL_RESEND_ORG_IDS: "org-1" };
    expect(await sendAccountantInviteEmail(input, { env, providers: { resend: capture("failed").resend } })).toEqual({ ok: false, error: INVITE_NOT_SENT });
    for (const outcome of ["unknown", "throw"] as const) {
      expect(await sendAccountantInviteEmail(input, { env, providers: { resend: capture(outcome).resend } }), outcome).toEqual({ ok: false, error: INVITE_MAYBE_SENT });
    }
    expect(INVITE_MAYBE_SENT).toMatch(/may have e-mailed/);
    for (const text of [INVITE_NOT_SENT, INVITE_MAYBE_SENT]) expect(text).not.toMatch(/@|http/);
  });
  it("never uses the company's mailbox: no Microsoft provider or token is reached", () => {
    const source = readFileSync("lib/integrations/accountant-invite-mail.ts", "utf8");
    expect(source).not.toMatch(/selectProvider|microsoftProvider|getDelegatedAccessToken|sendCompanyEmail/);
  });
});

describe("the card", () => {
  const card = readFileSync("components/accountant-invite-card.tsx", "utf8");
  it("sends only from the \"Invite and send e-mail\" click; Enter (the form's submit) and \"Make link only\" ask for no e-mail", () => {
    expect(card.match(/void create\(true\)/g)).toHaveLength(1);
    expect(card).toContain('onSubmit={(e) => { e.preventDefault(); if (!busy && email.trim()) void create(false); }}');
    expect(card).toContain('<Button type="button" disabled={busy || !email.trim()} onClick={() => void create(true)}>Invite and send e-mail</Button>');
    expect(card).toContain('<Button type="submit" variant="outline" disabled={busy || !email.trim()}>Make link only</Button>');
    expect(card.match(/type="submit"/g)).toHaveLength(1);
    expect(card).not.toMatch(/useEffect\([^)]*create\(/);
  });
  it("the mail-app link shows only when Tolra did not e-mail it", () => {
    expect(card).toContain("{made.sent ? null : <a href={made.mailto}");
  });
});
