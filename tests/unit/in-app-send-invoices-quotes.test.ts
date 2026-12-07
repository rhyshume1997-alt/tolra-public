/**
 * PR 4 (Track B): invoices "Issue & send" / "Send to Customer" and quotes "Send" use the in-app send box when a mail provider is
 * connected. Pins: (1) which companies count as connected (lib/email/provider-status.ts) and the read-only status route; (2) nothing
 * is sent without a click: opening the box sends nothing, the box's Send click (sendFromBox) is the only browser call to the send route;
 * (3) a failed, unclear or drafted send never marks the invoice or quote as sent; (4) the pages take the in-app way when connected.
 */
import { readFileSync } from "node:fs";
import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/supabase-admin", () => ({ createSupabaseAdminClient: () => null }));
vi.mock("@/lib/email/templates/store", () => ({ loadTemplateOverride: async () => null }));

const auth = vi.hoisted(() => ({ role: "office", support: false }));
vi.mock("@/lib/server/auth", () => ({
  isErrorResponse: (v: unknown) => v instanceof NextResponse,
  requireProfile: vi.fn(async (roles: string[]) => {
    if (!roles.includes(auth.role)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    return { supabase: {}, user: { id: "u-1" }, profile: { id: "u-1", organization_id: "o-1", role: auth.role }, session: { support: auth.support } };
  }),
}));

import { emailProviderStatus } from "@/lib/email/provider-status";
import { emailProviderConnected, recordsSent, resetEmailProviderConnected, sendPath } from "@/lib/email/provider-connected";
import { type SendEmailRequest, sendFromBox } from "@/components/email/send-email-button";
import { openDocumentSend } from "@/lib/email/document-send";

const RESEND = { RESEND_API_KEY: "re_x", EMAIL_FROM: "Tolra <noreply@example.test>" };

describe("which companies send from inside Tolra", () => {
  it("a Microsoft 365 connection counts, even one that needs reconnecting (the mailer then refuses; it never falls back)", async () => {
    for (const status of ["connected", "needs_reconnect", "error"]) {
      expect(await emailProviderStatus("o-1", { env: RESEND, microsoftStatus: async () => status })).toEqual({ connected: true, provider: "microsoft" });
    }
  });
  it("no Microsoft (or disconnected): Resend if this deployment has it, else not connected", async () => {
    expect(await emailProviderStatus("o-1", { env: RESEND, microsoftStatus: async () => null })).toEqual({ connected: true, provider: "resend" });
    expect(await emailProviderStatus("o-1", { env: RESEND, microsoftStatus: async () => "disconnected" })).toEqual({ connected: true, provider: "resend" });
    expect(await emailProviderStatus("o-1", { env: {}, microsoftStatus: async () => null })).toEqual({ connected: false, provider: null });
  });
  it("a connection that can't be read is 'not connected' (the old mail-app way, which sends nothing by itself)", async () => {
    expect(await emailProviderStatus("o-1", { env: RESEND, microsoftStatus: async () => { throw new Error("down"); } })).toEqual({ connected: false, provider: null });
  });
  it("the mock provider counts only off Vercel", async () => {
    expect(await emailProviderStatus("o-1", { env: { EMAIL_PROVIDER: "mock" } })).toEqual({ connected: true, provider: "mock" });
    expect(await emailProviderStatus("o-1", { env: { EMAIL_PROVIDER: "mock", VERCEL_ENV: "production" } })).toEqual({ connected: false, provider: null });
  });
});

describe("GET /api/email/provider-status", () => {
  beforeEach(() => { auth.role = "office"; auth.support = false; });
  it("office and admin only; a support session is never connected", async () => {
    const { GET } = await import("@/app/api/email/provider-status/route");
    auth.role = "workshop";
    expect((await GET()).status).toBe(403);
    auth.role = "office"; auth.support = true;
    expect(await (await GET()).json()).toEqual({ connected: false, provider: null });
  });
});

describe("the browser's answer", () => {
  beforeEach(() => resetEmailProviderConnected());
  it("asks once per page and treats any error as not connected", async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ connected: true }), { status: 200 }));
    expect(await emailProviderConnected(fetcher as unknown as typeof fetch)).toBe(true);
    expect(await emailProviderConnected(fetcher as unknown as typeof fetch)).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(1);
    resetEmailProviderConnected();
    expect(await emailProviderConnected((async () => new Response("{}", { status: 403 })) as unknown as typeof fetch)).toBe(false);
    resetEmailProviderConnected();
    expect(await emailProviderConnected((async () => { throw new Error("offline"); }) as unknown as typeof fetch)).toBe(false);
  });
  it("in-app only when connected, saved and not the demo", () => {
    expect(sendPath({ connected: true, saved: true, demo: false })).toBe("in_app");
    expect(sendPath({ connected: false, saved: true, demo: false })).toBe("mail_app");
    expect(sendPath({ connected: true, saved: false, demo: false })).toBe("mail_app");
    expect(sendPath({ connected: true, saved: true, demo: true })).toBe("mail_app");
  });
});

describe("nothing is sent without a click, and a failed send is never marked sent", () => {
  const request = (onSent: () => void): SendEmailRequest => ({
    kind: "invoice", recordId: "11111111-1111-4111-8111-111111111111", templateKey: "invoice", to: "acc@customer.test", vars: {}, onSent,
  });
  const fields = { to: "acc@customer.test", subject: "Invoice INV-0042", body: "Hello", attach: false };
  const answer = (status: number, body: Record<string, unknown>) => vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => new Response(JSON.stringify(body), { status }));

  it("only an accepted send calls onSent (which records the sent date / moves the quote to Sent)", async () => {
    const onSent = vi.fn();
    const fetcher = answer(200, { status: "sent" });
    expect(await sendFromBox(request(onSent), fields, "key-00000001", fetcher as unknown as typeof fetch)).toEqual({ kind: "sent" });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0][0]).toBe("/api/email/send");
    expect(onSent).toHaveBeenCalledTimes(1);
  });
  it.each([
    ["the provider refused it", 502, { status: "failed", error: "Mailbox blocked" }],
    ["the outcome is unclear (held)", 502, { status: "failed", held: true }],
    ["no provider: saved as a draft for Approvals", 200, { status: "drafted" }],
    ["the person isn't allowed", 403, { error: "Forbidden" }],
  ])("%s: not marked sent", async (_label, status, body) => {
    const onSent = vi.fn();
    const outcome = await sendFromBox(request(onSent), fields, "key-00000002", answer(status, body) as unknown as typeof fetch);
    expect(recordsSent(outcome)).toBe(false);
    expect(onSent).not.toHaveBeenCalled();
  });
  it("a network failure or a PDF that can't be built is an error, not sent", async () => {
    const onSent = vi.fn();
    expect((await sendFromBox(request(onSent), fields, "key-00000003", (async () => { throw new Error("offline"); }) as unknown as typeof fetch)).kind).toBe("error");
    const broken = { ...request(onSent), pdf: { filename: "invoice-INV-0042.pdf", build: async () => { throw new Error("PDF failed"); } } };
    const fetcher = vi.fn();
    expect(await sendFromBox(broken, { ...fields, attach: true }, "key-00000004", fetcher as unknown as typeof fetch)).toEqual({ kind: "error", message: "PDF failed" });
    expect(fetcher).not.toHaveBeenCalled();
    expect(onSent).not.toHaveBeenCalled();
  });
  it("no address: nothing is sent", async () => {
    const fetcher = vi.fn();
    expect((await sendFromBox(request(vi.fn()), { ...fields, to: " " }, "key-00000005", fetcher as unknown as typeof fetch)).kind).toBe("error");
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("the send box calls the send route only from its Send button", () => {
    const box = readFileSync("components/email/send-email-button.tsx", "utf8");
    expect(box.match(/fetch\w*\("\/api\/email\/send"/g)).toHaveLength(1);
    expect(box.match(/sendFromBox\(/g)).toHaveLength(2); // its definition and the dialog's send()
    expect(box.match(/void send\(\)/g)).toHaveLength(1);
    expect(box).toContain("onSend={() => void send()}");
    expect(box).toContain("if (recordsSent(result)) request.onSent?.();");
  });
  for (const [page, record] of [["app/(dashboard)/invoices/page.tsx", "confirmInvoiceSent(invoice)"], ["app/(dashboard)/quotes/page.tsx", "confirmQuoteSent(ready)"]] as const) {
    it(`${page}: never calls the send route itself, goes through openDocumentSend, and records sent only from onSent`, () => {
      const source = readFileSync(page, "utf8");
      expect(source).not.toContain("/api/email/send");
      expect(source).toContain("await openDocumentSend({");
      expect(source).toContain(`onSent: () => void ${record}`);
      expect(source).toContain("<SentConfirmDialog ");
    });
  }
  it("lib/email/document-send.ts never calls the send route or records anything", () => {
    const source = readFileSync("lib/email/document-send.ts", "utf8");
    expect(source).not.toContain("/api/email/send");
    expect(source).not.toMatch(/onSent\?*\(/);
  });
});

describe("openDocumentSend: which way a send button goes (nothing is sent by it)", () => {
  const base = { kind: "invoice" as const, recordId: "11111111-1111-4111-8111-111111111111", templateKey: "invoice" as const, to: "acc@customer.test", vars: { document_number: "INV-0042" } };
  const run = async (connected: boolean, extra: Partial<Parameters<typeof openDocumentSend>[0]> = {}) => {
    resetEmailProviderConnected();
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => { calls.push(url); return new Response(JSON.stringify({ connected }), { status: 200 }); }));
    const mailApp = vi.fn(async () => {});
    const openBox = vi.fn();
    const onSent = vi.fn();
    await openDocumentSend({ request: { ...base, onSent }, oneClick: false, demo: false, mailApp, openBox, closeBox: vi.fn(), ...extra });
    vi.unstubAllGlobals();
    return { calls, mailApp, openBox, onSent };
  };
  it("connected: opens the send box (mail app only after an error); only the status was asked, nothing sent or recorded", async () => {
    const { calls, mailApp, openBox, onSent } = await run(true);
    expect(calls).toEqual(["/api/email/provider-status"]);
    expect(openBox).toHaveBeenCalledTimes(1);
    expect(openBox.mock.calls[0][0]).toMatchObject({ kind: "invoice", recordId: base.recordId, mailAppOnlyAfterError: true });
    expect(mailApp).not.toHaveBeenCalled();
    expect(onSent).not.toHaveBeenCalled();
  });
  it("not connected: today's mail app with the company's template; no box, nothing sent", async () => {
    const { calls, mailApp, openBox, onSent } = await run(false);
    expect(calls).toEqual(["/api/email/provider-status"]);
    expect(openBox).not.toHaveBeenCalled();
    expect(mailApp).toHaveBeenCalledTimes(1);
    expect(String((mailApp.mock.calls[0] as unknown[])[0])).toContain("INV-0042");
    expect(onSent).not.toHaveBeenCalled();
  });
  it("an unsaved document or the demo: the mail app; oneClick (\"Email now\", shown without a provider): the box with the mail-app link", async () => {
    expect((await run(true, { request: { ...base, recordId: undefined, onSent: vi.fn() } })).openBox).not.toHaveBeenCalled();
    expect((await run(true, { demo: true })).openBox).not.toHaveBeenCalled();
    const oneClick = await run(false, { oneClick: true });
    expect(oneClick.openBox.mock.calls[0][0]).toMatchObject({ mailAppOnlyAfterError: false });
  });
});
