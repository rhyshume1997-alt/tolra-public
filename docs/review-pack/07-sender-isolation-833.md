# Sender isolation (#833) — implementation and automated tests, real code

No real send test was run (no Microsoft or Resend call was made). Proof is automated: when a company is unauthorised, neither provider is called and nothing is reserved or saved.

Test run on this branch: `npx vitest run tests/unit/sender-isolation.test.ts tests/unit/send-job.test.ts` = 47 passed (sender-isolation 22, send-job 25).

## Implementation: lib/email/send-company-email.ts (resendOrgAllowed, resendForCompany, selectProvider)
```ts
export function resendOrgAllowed(organizationId: string, env: Record<string, string | undefined>): boolean {
  const id = organizationId.trim().toLowerCase();
  if (!id) return false;
  const listed = (env.EMAIL_RESEND_ORG_IDS ?? "").split(/[\s,]+/).map((entry) => entry.trim().toLowerCase()).filter(Boolean);
  return id !== "*" && listed.includes(id);
}

/** Resend for this company only when the operator allows it (the explicit admin "send with Resend" choice uses this too). */
export function resendForCompany(organizationId: string, env: Record<string, string | undefined> = process.env, deps: Pick<CompanyEmailDeps, "providers"> = {}): EmailProvider | null {
  return resendOrgAllowed(organizationId, env) ? resendFromEnv(env, deps) : null;
}

export const NO_SENDING_SET_UP_MESSAGE = "This company has no authorised way to send e-mail from Tolra. Connect Microsoft 365 under Settings > Integrations (an admin does this), or use Open in my mail app. Nothing was sent and nothing was saved.";
export async function selectProvider(organizationId: string, deps: CompanyEmailDeps = {}): Promise<EmailProvider | null | "refused"> {
  const env = deps.env ?? process.env;
  if (env.EMAIL_PROVIDER === "mock") return env.VERCEL_ENV ? "refused" : (deps.providers?.mock ?? mockProvider)();
  const token = await (deps.getToken ?? ((org: string) => getDelegatedAccessToken(org, { forSending: true })))(organizationId);
  if (token) return deps.providers?.microsoft ? deps.providers.microsoft(token) : microsoftProvider(token, deps.fetch ?? fetch);
  // Fail closed for EVERY kind: the platform's Resend address is used only when the caller proves this company is authorised
  // (resendAllowed -> EMAIL_RESEND_ORG_IDS names the company). A caller that forgot it gets no provider, never the platform's address.
  if (!deps.resendAllowed || !(await deps.resendAllowed(organizationId).catch(() => false))) return null;
  return resendFromEnv(env, deps);
}

/**
 * Whether the deployment's operator allows Resend for this company: EMAIL_RESEND_ORG_IDS, a comma (or space) separated list of organisation
 * ids. Only an explicitly named organisation is authorised: `*` is NOT honoured (the sender identity in EMAIL_FROM belongs to one
 * business, so the list must name only that business). Unset or empty: no company. Ids compare case-insensitively. Read from the
```

## Automated tests: tests/unit/sender-isolation.test.ts
```ts
// Sender isolation (security fix, 8 Dec 2026). Inputs: selectProvider / sendCompanyEmail with a fake database and fake providers (no network).
// Proves: a company with no Microsoft 365 connection is never sent from the platform's Resend address unless the operator named it in
// EMAIL_RESEND_ORG_IDS; a broken Microsoft connection never falls back to Resend; a person pressing Send on an unauthorised company is
// refused with a clear message and nothing is written or sent. Must not change: the refusals above.
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/supabase-admin", () => ({ createSupabaseAdminClient: () => null }));

import { NO_SENDING_SET_UP_MESSAGE, resendForCompany, resendOrgAllowed, selectProvider, sendCompanyEmail } from "@/lib/email/send-company-email";
import type { EmailProvider } from "@/lib/email/providers/types";

const ENV = { RESEND_API_KEY: "re_test", EMAIL_FROM: "JNR <info@jnr.test>" };
const fakeResend = (): EmailProvider => ({ name: "resend", send: vi.fn(async () => ({ outcome: "accepted" as const, detail: "ok" })) });
const fakeMs = (): EmailProvider => ({ name: "microsoft", send: vi.fn(async () => ({ outcome: "accepted" as const, detail: "ok" })) });
const noToken = async () => null;

describe("selectProvider: Resend only for a company the operator named", () => {
  it("no Microsoft connection and no allow-list gives no provider, even with Resend's own keys set", async () => {
    expect(await selectProvider("org-a", { env: ENV, getToken: noToken })).toBeNull();
  });
  it("an allow-list naming another company does not help this one", async () => {
    expect(await selectProvider("org-a", { env: { ...ENV, EMAIL_RESEND_ORG_IDS: "org-b" }, getToken: noToken })).toBeNull();
  });
  it("the named company may use Resend (ids compare case-insensitively, commas or spaces)", async () => {
    const env = { ...ENV, EMAIL_RESEND_ORG_IDS: "ORG-B, Org-A" };
    const allowed = async (o: string) => resendOrgAllowed(o, env);
    expect(await selectProvider("org-a", { env, getToken: noToken, resendAllowed: allowed, providers: { resend: fakeResend } })).toMatchObject({ name: "resend" });
    expect(await selectProvider("org-c", { env, getToken: noToken, resendAllowed: allowed, providers: { resend: fakeResend } })).toBeNull();
  });
  it("an empty id is never allowed", () => {
    expect(resendOrgAllowed("", { EMAIL_RESEND_ORG_IDS: "*" })).toBe(false);
    expect(resendOrgAllowed("org-a", {})).toBe(false);
  });
  it("a wildcard authorises nobody: only an explicitly named organisation may use the sender", async () => {
    const env = { ...ENV, EMAIL_RESEND_ORG_IDS: "*" };
    expect(resendOrgAllowed("org-a", env)).toBe(false);
    expect(resendOrgAllowed("*", env)).toBe(false);
    const allowed = async (o: string) => resendOrgAllowed(o, env);
    expect(await selectProvider("org-a", { env, getToken: noToken, resendAllowed: allowed, providers: { resend: fakeResend } })).toBeNull();
    expect(resendForCompany("org-a", env, { providers: { resend: fakeResend } })).toBeNull();
  });
  it("Microsoft 365 wins whenever the company has a usable connection, with or without the allow-list", async () => {
    expect(await selectProvider("org-a", { env: ENV, getToken: async () => "tok", providers: { microsoft: fakeMs } })).toMatchObject({ name: "microsoft" });
    expect(await selectProvider("org-a", { env: { ...ENV, EMAIL_RESEND_ORG_IDS: "org-a" }, getToken: async () => "tok", providers: { microsoft: fakeMs } })).toMatchObject({ name: "microsoft" });
  });
  it("a broken Microsoft connection stops the send: no Resend, even for an allowed company", async () => {
    const env = { ...ENV, EMAIL_RESEND_ORG_IDS: "org-a" };
    await expect(selectProvider("org-a", { env, getToken: async () => { throw new Error("needs to be connected again"); }, providers: { resend: fakeResend } })).rejects.toThrow();
  });
  it("without Resend's own keys even an allowed company has no provider", async () => {
    expect(await selectProvider("org-a", { env: { EMAIL_RESEND_ORG_IDS: "org-a" }, getToken: noToken })).toBeNull();
  });
  it("resendForCompany (the explicit admin choice) follows the same rule", () => {
    expect(resendForCompany("org-a", ENV)).toBeNull();
    expect(resendForCompany("org-a", { ...ENV, EMAIL_RESEND_ORG_IDS: "org-a" })).not.toBeNull();
    expect(resendForCompany("org-b", { ...ENV, EMAIL_RESEND_ORG_IDS: "org-a" })).toBeNull();
  });
});

describe("sendCompanyEmail: a person pressing Send", () => {
  const input = { organizationId: "org-a", userId: "u-1", kind: "quote" as const, to: ["customer@example.com"], subject: "Quote Q-1", text: "Hello", recordType: "quote", recordId: "rec-1", refuseWithoutProvider: true };
  const dbThatMustNotBeUsed = { rpc: vi.fn(), from: vi.fn() } as never;

  it("an unauthorised company is refused with the plain message; nothing is reserved, saved or sent", async () => {
    const resend = fakeResend();
    const out = await sendCompanyEmail(input, { db: dbThatMustNotBeUsed, env: ENV, getToken: noToken, providers: { resend: () => resend } });
    expect(out).toEqual({ ok: false, error: NO_SENDING_SET_UP_MESSAGE, code: "no_provider" });
    expect(resend.send).not.toHaveBeenCalled();
    expect((dbThatMustNotBeUsed as { rpc: ReturnType<typeof vi.fn> }).rpc).not.toHaveBeenCalled();
    expect(NO_SENDING_SET_UP_MESSAGE).toMatch(/Microsoft 365/);
    expect(NO_SENDING_SET_UP_MESSAGE).toMatch(/Nothing was sent/);
  });
  it.each(["quote", "invoice", "purchase_order", "delivery_note", "statement", "rfq", "invoice_reminder", "timesheet", "job"] as const)(
    "kind %s: an unauthorised company is refused too", async (kind) => {
      const resend = fakeResend();
      const out = await sendCompanyEmail({ ...input, kind }, { db: dbThatMustNotBeUsed, env: ENV, getToken: noToken, providers: { resend: () => resend } });
      expect(out).toMatchObject({ ok: false, code: "no_provider" });
      expect(resend.send).not.toHaveBeenCalled();
    });
  it("a Microsoft-connected company whose mailbox needs reconnecting is refused and Resend is not used", async () => {
    const resend = fakeResend();
    const out = await sendCompanyEmail(input, { db: dbThatMustNotBeUsed, env: { ...ENV, EMAIL_RESEND_ORG_IDS: "org-a" }, getToken: async () => { throw new Error("needs to be connected again"); }, providers: { resend: () => resend } });
    expect(out).toMatchObject({ ok: false, code: "provider_error" });
    expect((out as { error: string }).error).toMatch(/no other provider was used/);
    expect(resend.send).not.toHaveBeenCalled();
  });
  it("a scheduled or draft-only message keeps its behaviour: a draft, never a refusal and never a send", async () => {
    const calls: string[] = [];
    const db = { rpc: async (fn: string) => { calls.push(fn); return { data: { send_id: "s-1", history_id: "h-1", status: "drafted", replay: false }, error: null }; }, from: () => { throw new Error("no table"); } } as never;
    const resend = fakeResend();
    const out = await sendCompanyEmail({ ...input, userId: null }, { db, env: { ...ENV, EMAIL_RESEND_ORG_IDS: "org-a" }, getToken: noToken, providers: { resend: () => resend } });
    expect(out).toMatchObject({ ok: true, mode: "drafted", provider: "none" });
    expect(resend.send).not.toHaveBeenCalled();
    expect(calls).toEqual(["reserve_company_email", "record_company_email_provenance"]);
  });
});

// The platform sender (RESEND_API_KEY + EMAIL_FROM used with no company check) is for exactly two fixed-purpose callers. Any new importer
// of resendFromEnv fails this test, so it cannot become a route around the company restriction without a reviewed change here.
```

## Callers pinned (only these may call resendFromEnv): tests/unit/sender-isolation.test.ts lines 100-125
```ts
// of resendFromEnv fails this test, so it cannot become a route around the company restriction without a reviewed change here.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
describe("platform sender exceptions are explicit", () => {
  const walk = (dir: string): string[] => readdirSync(dir).flatMap((n) => {
    const f = join(dir, n);
    return statSync(f).isDirectory() ? (n === "node_modules" || n === ".next" ? [] : walk(f)) : /\.(ts|tsx)$/.test(n) ? [f] : [];
  });
  it("only the portal sign-in mail and the own-address admin test send call resendFromEnv directly", () => {
    const root = join(__dirname, "..", "..");
    const users = ["app", "lib", "components"].flatMap((d) => walk(join(root, d)))
      .filter((f) => /resendFromEnv\(/.test(readFileSync(f, "utf8")) && !f.endsWith("lib/email/send-company-email.ts"))
      .map((f) => f.slice(root.length + 1)).sort();
    expect(users).toEqual(["app/api/chase/approve/route.ts", "app/api/email/approve/route.ts", "app/api/email/provider-options/route.ts", "lib/email/provider-status.ts", "lib/email/resend-test-send.ts", "lib/integrations/accountant-invite-mail.ts"]);
  });
});
```
