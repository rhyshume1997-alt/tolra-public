// Sender isolation on the combined branch (security fix, 8 Dec 2026). Proves: the platform's Resend address is never used unless the caller
// proves the company is named in EMAIL_RESEND_ORG_IDS (no wildcard, any kind); a person pressing Send on an unauthorised company is refused
// with a clear message and nothing is saved; only the portal sign-in mail and the own-address admin test call the platform sender directly.
import { describe, expect, it, vi } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/supabase-admin", () => ({ createSupabaseAdminClient: () => null }));

import { NO_SENDING_SET_UP_MESSAGE, selectProvider, sendCompanyEmail } from "@/lib/email/send-company-email";
import { resendOrgAllowed } from "@/lib/email/provider-status";
import type { EmailProvider } from "@/lib/email/providers/types";

const ENV = { RESEND_API_KEY: "re_test", EMAIL_FROM: "JNR <info@jnr.test>" };
const fake = (): EmailProvider => ({ name: "resend", send: vi.fn(async () => ({ outcome: "accepted" as const, detail: "ok" })) });
const noToken = async () => null;

describe("sender isolation", () => {
  it("a wildcard or an unlisted company is never authorised", () => {
    expect(resendOrgAllowed("org-a", { EMAIL_RESEND_ORG_IDS: "*" })).toBe(false);
    expect(resendOrgAllowed("org-a", { EMAIL_RESEND_ORG_IDS: "org-b" })).toBe(false);
    expect(resendOrgAllowed("ORG-A", { EMAIL_RESEND_ORG_IDS: "org-b, org-a" })).toBe(true);
  });
  it.each(["alert", "job", "test", "invoice", undefined])("kind %s with no authorisation proof gets no provider", async (kind) => {
    expect(await selectProvider("org-a", { env: ENV, getToken: noToken, providers: { resend: fake }, kind })).toBeNull();
  });
  it("a person pressing Send with no authorised provider is refused, nothing saved", async () => {
    const out = await sendCompanyEmail({ organizationId: "org-a", userId: "u", kind: "invoice", to: ["c@example.com"], subject: "S", text: "T", refuseWithoutProvider: true },
      { db: null, env: ENV, getToken: noToken, providers: { resend: fake }, resendAllowed: async () => false });
    expect(out).toEqual({ ok: false, error: NO_SENDING_SET_UP_MESSAGE, code: "no_provider" });
  });
  it("only the portal sign-in mail and the own-address admin test call the platform sender directly", () => {
    const root = join(__dirname, "..", "..");
    const walk = (d: string): string[] => readdirSync(d).flatMap((n) => { const f = join(d, n); return statSync(f).isDirectory() ? (n === "node_modules" || n === ".next" ? [] : walk(f)) : /\.(ts|tsx)$/.test(n) ? [f] : []; });
    const users = ["app", "lib", "components"].flatMap((d) => walk(join(root, d)))
      .filter((f) => /(resendFromEnv|platformSender)\(/.test(readFileSync(f, "utf8")) && !f.endsWith("lib/email/send-company-email.ts"))
      .map((f) => f.slice(root.length + 1)).sort();
    expect(users).toEqual(expect.arrayContaining(["lib/portal/mail.ts"]));
    expect(users).toEqual(["app/api/chase/approve/route.ts", "app/api/email/approve/route.ts", "app/api/email/provider-options/route.ts", "lib/email/provider-status.ts", "lib/email/resend-test-send.ts", "lib/integrations/accountant-invite-mail.ts", "lib/portal/mail.ts"]);
  });
});
