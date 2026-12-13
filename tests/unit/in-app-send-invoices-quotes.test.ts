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

import { emailProviderStatus, resendAllowedFor, resendDomainVerified } from "@/lib/email/provider-status";
import { selectProvider } from "@/lib/email/send-company-email";
import { PROVIDER_ANSWER_MAX_AGE_MS, emailProviderAnswer, emailProviderConnected, recordsSent, resetEmailProviderConnected, sendPath } from "@/lib/email/provider-connected";
import { CHANGED_TEXT, RESEND_CONFIRM_TEXT, type SendEmailRequest, UNCERTAIN_TEXT, rememberSend, sendFromBox, sendOutcomeFrom, unsettledSend } from "@/components/email/send-email-button";
import { draftUnchanged, openDocumentSend } from "@/lib/email/document-send";

const RESEND = { RESEND_API_KEY: "re_x", EMAIL_FROM: "Tolra <noreply@example.test>", EMAIL_RESEND_ORG_IDS: "o-1" };
/** The deployment names the company in EMAIL_RESEND_ORG_IDS, and Resend reports the sender's domain verified: the only case Resend counts. */
const OWN: { resendDomainVerified: (domain: string, apiKey: string) => Promise<boolean> } = { resendDomainVerified: async () => true };

describe("which companies send from inside Tolra", () => {
  it("a Microsoft 365 connection counts, even one that needs reconnecting (the mailer then refuses; it never falls back)", async () => {
    for (const status of ["connected", "needs_reconnect", "error"]) {
      expect(await emailProviderStatus("o-1", { env: RESEND, microsoftStatus: async () => status })).toEqual({ connected: true, provider: "microsoft", setupNeeded: false });
    }
  });
  it("no Microsoft (or disconnected): Resend if this deployment has it, else not connected", async () => {
    expect(await emailProviderStatus("o-1", { env: RESEND, microsoftStatus: async () => null, ...OWN })).toEqual({ connected: true, provider: "resend", setupNeeded: false });
    expect(await emailProviderStatus("o-1", { env: RESEND, microsoftStatus: async () => "disconnected", ...OWN })).toEqual({ connected: true, provider: "resend", setupNeeded: false });
    expect(await emailProviderStatus("o-1", { env: {}, microsoftStatus: async () => null, ...OWN })).toEqual({ connected: false, provider: null, setupNeeded: true });
  });
  it("a connection that can't be read is 'not connected' (the old mail-app way, which sends nothing by itself)", async () => {
    expect(await emailProviderStatus("o-1", { env: RESEND, microsoftStatus: async () => { throw new Error("down"); } })).toEqual({ connected: false, provider: null, setupNeeded: false });
  });
  it("the mock provider counts only off Vercel", async () => {
    expect(await emailProviderStatus("o-1", { env: { EMAIL_PROVIDER: "mock" } })).toEqual({ connected: true, provider: "mock", setupNeeded: false });
    expect(await emailProviderStatus("o-1", { env: { EMAIL_PROVIDER: "mock", VERCEL_ENV: "production" } })).toEqual({ connected: false, provider: null, setupNeeded: false });
  });
  it("Resend counts only for a company the deployment names (EMAIL_RESEND_ORG_IDS) on a verified sender domain; every other company is 'Set up sending'", async () => {
    const none = { connected: false, provider: null, setupNeeded: true };
    const status = (deps: Partial<typeof OWN>, env: Record<string, string | undefined> = RESEND, org = "o-1") => emailProviderStatus(org, { env, microsoftStatus: async () => null, ...OWN, ...deps });
    expect(await status({}, { ...RESEND, EMAIL_RESEND_ORG_IDS: "o-2" })).toEqual(none);
    expect(await status({}, { ...RESEND, EMAIL_RESEND_ORG_IDS: "" })).toEqual(none);
    expect(await status({}, { ...RESEND, EMAIL_RESEND_ORG_IDS: undefined })).toEqual(none);
    expect(await status({ resendDomainVerified: async () => false })).toEqual(none);
    expect(await status({ resendDomainVerified: async () => { throw new Error("down"); } })).toEqual(none);
    // Several ids, in any case or spacing; `*` is every company; a near miss is not a match.
    expect(await status({}, { ...RESEND, EMAIL_RESEND_ORG_IDS: "o-9, O-1 ,o-3" })).toMatchObject({ connected: true, provider: "resend" });
    expect(await status({}, { ...RESEND, EMAIL_RESEND_ORG_IDS: "*" }, "o-77")).toMatchObject({ connected: true, provider: "resend" });
    expect(await status({}, { ...RESEND, EMAIL_RESEND_ORG_IDS: "o-1x" })).toEqual(none);
    expect(await status({}, RESEND, "")).toEqual(none);
    const verified = vi.fn(async () => true);
    expect(await status({ resendDomainVerified: verified })).toMatchObject({ connected: true, provider: "resend" });
    expect(verified).toHaveBeenCalledWith("example.test", "re_x");
  });
  it("the mailer never sends through Resend for a company that isn't allowed: the e-mail becomes a draft instead", async () => {
    const resend = vi.fn(() => ({ name: "resend" as const, send: vi.fn() }));
    const deps = { env: RESEND, getToken: async () => null, providers: { resend } };
    expect(await selectProvider("o-1", { ...deps, resendAllowed: async () => false })).toBeNull();
    expect(await selectProvider("o-1", { ...deps, resendAllowed: async () => { throw new Error("down"); } })).toBeNull();
    expect(await selectProvider("o-1", { ...deps, resendAllowed: async () => true })).not.toBeNull();
    expect(await resendAllowedFor("o-2", { env: RESEND, ...OWN })).toBe(false);
    expect(readFileSync("app/api/email/send/route.ts", "utf8")).toContain("resendAllowed: (org) => resendAllowedFor(org) }");
  });
  it("what a company types in Settings > Company never decides it (the address is free text): provider-status reads no company setting at all", () => {
    const source = readFileSync("lib/email/provider-status.ts", "utf8");
    expect(source).not.toMatch(/company_profile|organization_settings|companyEmail/);
    for (const route of ["app/api/email/send/route.ts", "app/api/email/approve/route.ts"]) expect(readFileSync(route, "utf8")).not.toMatch(/companyEmailReader|company_profile/);
  });
  it("Resend's domain list: only a domain listed as verified counts; any failure is no", async () => {
    const list = (body: unknown, status = 200) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
    expect(await resendDomainVerified("a.test", "k", list({ data: [{ name: "A.test", status: "verified" }] }), 1)).toBe(true);
    expect(await resendDomainVerified("b.test", "k", list({ data: [{ name: "b.test", status: "pending" }] }), 1)).toBe(false);
    expect(await resendDomainVerified("c.test", "k", list({}, 401), 1)).toBe(false);
    expect(await resendDomainVerified("d.test", "k", (async () => { throw new Error("offline"); }) as unknown as typeof fetch, 1)).toBe(false);
    // The browser suite's mock (RESEND_BASE_URL) answers the domain list too: the same base the Resend SDK sends through.
    const local = vi.fn(async () => new Response(JSON.stringify({ data: [{ name: "e.test", status: "verified" }] }), { status: 200 }));
    expect(await resendDomainVerified("e.test", "k", local as unknown as typeof fetch, 1, "http://127.0.0.1:9")).toBe(true);
    expect(local).toHaveBeenCalledWith("http://127.0.0.1:9/domains", expect.anything());
  });
});

describe("GET /api/email/provider-status", () => {
  beforeEach(() => { auth.role = "office"; auth.support = false; });
  it("office and admin only; a support session is never connected", async () => {
    const { GET } = await import("@/app/api/email/provider-status/route");
    auth.role = "workshop";
    expect((await GET()).status).toBe(403);
    auth.role = "office"; auth.support = true;
    expect(await (await GET()).json()).toEqual({ connected: false, provider: null, setupNeeded: false });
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
  it("an answer is kept five minutes, then asked again (a mailbox connected or lost meanwhile is seen without reloading)", async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ connected: true }), { status: 200 }));
    expect((await emailProviderAnswer(fetcher as unknown as typeof fetch, 1_000)).connected).toBe(true);
    await emailProviderAnswer(fetcher as unknown as typeof fetch, 1_000 + PROVIDER_ANSWER_MAX_AGE_MS);
    expect(fetcher).toHaveBeenCalledTimes(1);
    await emailProviderAnswer(fetcher as unknown as typeof fetch, 1_001 + PROVIDER_ANSWER_MAX_AGE_MS);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it("a failed ask is not kept (the next ask tries again); setupNeeded is passed on", async () => {
    expect(await emailProviderConnected((async () => { throw new Error("offline"); }) as unknown as typeof fetch)).toBe(false);
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ connected: false, setupNeeded: true }), { status: 200 }));
    expect(await emailProviderAnswer(fetcher as unknown as typeof fetch)).toEqual({ connected: false, provider: null, setupNeeded: true });
    expect(fetcher).toHaveBeenCalledTimes(1);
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
  it("a PDF that can't be built is an error (nothing was posted); a connection that drops after the post is 'may have been sent', never 'not sent'", async () => {
    const onSent = vi.fn();
    expect(await sendFromBox(request(onSent), fields, "key-00000003", (async () => { throw new Error("offline"); }) as unknown as typeof fetch)).toEqual({ kind: "uncertain", message: UNCERTAIN_TEXT });
    const broken = { ...request(onSent), pdf: { filename: "invoice-INV-0042.pdf", build: async () => { throw new Error("PDF failed"); } } };
    const fetcher = vi.fn();
    expect(await sendFromBox(broken, { ...fields, attach: true }, "key-00000004", fetcher as unknown as typeof fetch)).toEqual({ kind: "error", message: "PDF failed" });
    expect(fetcher).not.toHaveBeenCalled();
    expect(onSent).not.toHaveBeenCalled();
  });
  it("a lost answer (gateway timeout, or a server error that isn't the route's own answer) is 'may have been sent'; the route's own errors stay errors", () => {
    for (const status of [408, 504, 524]) expect(sendOutcomeFrom(status, {})).toEqual({ kind: "uncertain", message: UNCERTAIN_TEXT });
    expect(sendOutcomeFrom(502, {})).toEqual({ kind: "uncertain", message: UNCERTAIN_TEXT });
    expect(sendOutcomeFrom(502, { status: "failed", error: "Mailbox blocked" })).toEqual({ kind: "error", message: "Mailbox blocked" });
    expect(sendOutcomeFrom(500, { error: "Couldn't send the e-mail." })).toMatchObject({ kind: "error" });
    expect(sendOutcomeFrom(409, { error: "Issue the invoice before sending it." })).toEqual({ kind: "error", message: "Issue the invoice before sending it." });
  });
  it("onSent is finished before the box answers, and a failing onSent never turns a sent e-mail into an error", async () => {
    const order: string[] = [];
    const slow = vi.fn(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); order.push("recorded"); });
    const sent = (await sendFromBox(request(slow), fields, "key-00000007", answer(200, { status: "sent" }) as unknown as typeof fetch));
    order.push("answered");
    expect(sent).toEqual({ kind: "sent" });
    expect(order).toEqual(["recorded", "answered"]);
    const sync = vi.fn(() => { throw new Error("recording failed"); });
    expect(await sendFromBox(request(sync), fields, "key-00000008", answer(200, { status: "sent" }) as unknown as typeof fetch)).toEqual({ kind: "sent" });
    const rejects = vi.fn(async () => { throw new Error("recording failed"); });
    expect(await sendFromBox(request(rejects), fields, "key-00000009", answer(200, { status: "sent" }) as unknown as typeof fetch)).toEqual({ kind: "sent" });
  });
  it("the box ignores a second Send click while one is in flight", () => {
    const box = readFileSync("components/email/send-email-button.tsx", "utf8").replace(/\r\n/g, "\n");
    expect(box).toContain("if (!request || inFlight.current) return;");
    const sendCall = box.indexOf("await sendFromBox(request, { to, subject, body, attach, attachPack }");
    expect(sendCall).toBeGreaterThan(-1);
    expect(box.indexOf("inFlight.current = true;")).toBeLessThan(sendCall);
    expect(box.indexOf("inFlight.current = false;")).toBeGreaterThan(sendCall);
  });
  it("'Email it now' without a provider doesn't promise a send with the PDF: it says a draft goes to Approvals, without it", () => {
    const quotes = readFileSync("app/(dashboard)/quotes/page.tsx", "utf8");
    expect(quotes).toContain("Email it now: sending isn't set up, so a draft goes to Approvals, no PDF.");
    expect(quotes).not.toContain("sent from here with the PDF attached");
  });
  it("a held answer is 'may have been sent' (never sent); sending again needs a confirm and the mail-app link stays hidden", async () => {
    expect(sendOutcomeFrom(502, { status: "failed", held: true })).toEqual({ kind: "uncertain", message: UNCERTAIN_TEXT });
    expect(recordsSent({ kind: "uncertain", message: UNCERTAIN_TEXT })).toBe(false);
    const box = readFileSync("components/email/send-email-button.tsx", "utf8").replace(/\r\n/g, "\n");
    expect(box).toContain('if (outcome?.kind === "uncertain") {\n      if (!window.confirm(RESEND_CONFIRM_TEXT)) return;');
    expect(box).toContain('hideMailApp={/* never right after "may have been sent"; with a provider, only after an error */ outcome?.kind === "uncertain" ||');
    expect(RESEND_CONFIRM_TEXT).toMatch(/Sent Items/);
  });
  it("reopening the box for the same document keeps an unsettled send's key and its 'may have been sent'; a sent answer clears it", () => {
    const doc = { kind: "quote" as const, recordId: "q-unsettled" };
    rememberSend(doc, "key-a", { kind: "error", message: "x" });
    expect(unsettledSend(doc)).toEqual({ key: "key-a", uncertain: false });
    rememberSend(doc, "key-a", { kind: "uncertain", message: UNCERTAIN_TEXT });
    expect(unsettledSend(doc)).toEqual({ key: "key-a", uncertain: true });
    rememberSend(doc, "key-a", { kind: "error", message: "y" });
    expect(unsettledSend(doc)?.uncertain).toBe(true);
    rememberSend(doc, "key-b", { kind: "sent" });
    expect(unsettledSend(doc)).toBeNull();
  });
  it("a document changed since the box opened is refused before the PDF is built or anything is sent", async () => {
    const fetcher = vi.fn();
    const build = vi.fn(async () => new Blob(["%PDF-"]));
    const changed = { ...request(vi.fn()), unchanged: async () => false, pdf: { filename: "quote-Q-1.pdf", build } };
    expect(await sendFromBox(changed, { ...fields, attach: true }, "key-00000006", fetcher as unknown as typeof fetch)).toEqual({ kind: "error", message: CHANGED_TEXT });
    expect(build).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
    const quotesSrc = readFileSync("app/(dashboard)/quotes/page.tsx", "utf8");
    expect(quotesSrc).toContain('draftUnchanged("quotes", ready)');
    expect(quotesSrc).toContain("withSendDate(rawBeforeDate, ready.fixValidUntil, latestProfile.defaultQuoteTerms, toDateInput(new Date()))");
    expect(draftUnchanged("quotes", { id: "q-1", rawStatus: "sent", updatedAt: "2026-12-01T00:00:00Z" })).toBeUndefined();
    expect(draftUnchanged("quotes", { rawStatus: "draft", updatedAt: "2026-12-01T00:00:00Z" })).toBeUndefined();
  });
  it("a company that can't send from Tolra yet is told 'Set up sending' and keeps the mail-app way", () => {
    const helper = readFileSync("lib/email/document-send.ts", "utf8");
    expect(helper).toContain("if (!connected && answer?.setupNeeded) (input.onSetupNeeded ?? setupSendingHint)();");
    expect(helper).toContain('toast.info("Set up sending: ');
  });
  it("the mail-app way keeps the To the person edited in the box", () => {
    expect(readFileSync("components/email/send-email-button.tsx", "utf8")).toContain("request.onOpenMailApp?.(subject, body, to)");
    expect(readFileSync("lib/email/document-send.ts", "utf8")).toContain("onOpenMailApp: (subject, body, to) => { input.closeBox(); void mailApp(subject, body, to); },");
    for (const page of ["app/(dashboard)/invoices/page.tsx", "app/(dashboard)/quotes/page.tsx"]) {
      expect(readFileSync(page, "utf8"), page).toContain('openMailDraft(to ?? customer?.email ?? "", subject, body);');
    }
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
    expect(box).toMatch(/if \(recordsSent\(result\)\) \{\s+try \{ await request\.onSent\?\.\(\);/);
  });
  // onSent records outside run() (guarded = false), so a send that went is never left unrecorded because another action was in flight.
  for (const [page, record] of [["app/(dashboard)/invoices/page.tsx", "confirmInvoiceSent(invoice, false)"], ["app/(dashboard)/quotes/page.tsx", "confirmQuoteSent(ready, false)"]] as const) {
    it(`${page}: never calls the send route itself, goes through openDocumentSend, and records sent only from onSent`, () => {
      const source = readFileSync(page, "utf8");
      expect(source).not.toContain("/api/email/send");
      expect(source).toContain("await openDocumentSend({");
      // Both quotes and invoices return the promise (not void) so the box waits for the sent marker before it closes.
      expect(source).toContain(`onSent: () => ${record}`);
      expect(source).toContain("<SentConfirmDialog ");
      expect(source).toContain("await (guarded ? run(work) : work());");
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
