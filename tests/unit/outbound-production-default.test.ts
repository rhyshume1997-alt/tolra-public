// Production default is unchanged: on VERCEL_ENV=production with EMAIL_RECIPIENT_DOMAINS unset (or blank) nothing is restricted, so every send
// path behaves as before this hotfix. Inputs: the recipient policy, checkInput, sendCompanyEmail and both providers with fake clients (no network).
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/supabase-admin", () => ({ createSupabaseAdminClient: () => null }));

import { microsoftProvider } from "@/lib/email/providers/microsoft";
import { resendProvider } from "@/lib/email/providers/resend";
import { recipientsRestricted, refusedRecipients } from "@/lib/email/recipient-policy";
import { checkInput, sendCompanyEmail } from "@/lib/email/send-company-email";
import type { EmailProvider } from "@/lib/email/providers/types";

const mail = { to: ["anyone@customer.test"], cc: ["other@else.test"], subject: "S", text: "T", attachments: [] };
const input = { organizationId: "org-a", userId: "u-1", kind: "quote" as const, to: ["anyone@customer.test"], subject: "Quote Q-1", text: "Hello", recordType: "quote", recordId: "rec-1" };
const UNSET = { VERCEL_ENV: "production" };

describe("production with EMAIL_RECIPIENT_DOMAINS unset: unchanged", () => {
  it.each([undefined, "", "   ", " , ,"])("variable %j on production: not restricted, nobody refused", (value) => {
    const env = { VERCEL_ENV: "production", EMAIL_RECIPIENT_DOMAINS: value };
    expect(recipientsRestricted(env)).toBe(false);
    expect(refusedRecipients(["anyone@customer.test", "x@y.test"], env)).toEqual([]);
  });
  it("a local run (no VERCEL_ENV) is unrestricted too; a preview with no list still refuses everyone", () => {
    expect(recipientsRestricted({})).toBe(false);
    expect(refusedRecipients(["a@b.test"], { VERCEL_ENV: "preview" })).toEqual(["a@b.test"]);
  });
  it("checkInput accepts any valid address", () => {
    const checked = checkInput(input, UNSET);
    expect("email" in checked).toBe(true);
  });
  it("sendCompanyEmail reaches the provider (reservation made, provider.send called)", async () => {
    const provider: EmailProvider = { name: "microsoft", send: vi.fn(async () => ({ outcome: "accepted" as const, detail: "ok" })) };
    const db = { rpc: vi.fn(async (name: string) => (name === "reserve_company_email" ? { data: { send_id: "s-1", history_id: "h-1", status: "reserved", replay: false }, error: null } : { data: null, error: null })), from: vi.fn() } as never;
    await sendCompanyEmail(input, { db, env: UNSET, getToken: async () => "token", providers: { microsoft: () => provider } }).catch(() => undefined);
    expect(provider.send).toHaveBeenCalledTimes(1);
  });
  it("the Resend provider sends (its own last-line check does not fire)", async () => {
    const client = { emails: { send: vi.fn(async () => ({ data: { id: "m-1" }, error: null })) } };
    const original = process.env.VERCEL_ENV; const originalList = process.env.EMAIL_RECIPIENT_DOMAINS;
    process.env.VERCEL_ENV = "production"; delete process.env.EMAIL_RECIPIENT_DOMAINS;
    try {
      const out = await resendProvider("re_test", "JNR <info@jnr.test>", client as never).send(mail as never);
      expect(out.outcome).toBe("accepted");
      expect(client.emails.send).toHaveBeenCalledTimes(1);
    } finally {
      if (original === undefined) delete process.env.VERCEL_ENV; else process.env.VERCEL_ENV = original;
      if (originalList !== undefined) process.env.EMAIL_RECIPIENT_DOMAINS = originalList;
    }
  });
  it("the Microsoft provider sends (its own last-line check does not fire)", async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 202 }));
    const original = process.env.VERCEL_ENV; const originalList = process.env.EMAIL_RECIPIENT_DOMAINS;
    process.env.VERCEL_ENV = "production"; delete process.env.EMAIL_RECIPIENT_DOMAINS;
    try {
      const out = await microsoftProvider("token", fetchImpl as never).send(mail as never);
      expect(out.outcome).toBe("accepted");
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    } finally {
      if (original === undefined) delete process.env.VERCEL_ENV; else process.env.VERCEL_ENV = original;
      if (originalList !== undefined) process.env.EMAIL_RECIPIENT_DOMAINS = originalList;
    }
  });
});
