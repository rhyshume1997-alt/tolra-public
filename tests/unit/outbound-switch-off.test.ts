// Outbound sending can be switched off for a whole deployment without touching inbound mail: EMAIL_RECIPIENT_DOMAINS set to a domain nobody
// uses makes every send refuse before any provider is called, and the inbound mailbox pass has no sending code at all.
// Inputs: sendCompanyEmail with fake providers (no network). Must not change: a restricted deployment writes to nobody outside its list.
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/supabase-admin", () => ({ createSupabaseAdminClient: () => null }));

import { sendCompanyEmail } from "@/lib/email/send-company-email";
import type { EmailProvider } from "@/lib/email/providers/types";

const provider = (name: "microsoft" | "resend"): EmailProvider => ({ name, send: vi.fn(async () => ({ outcome: "accepted" as const, detail: "ok" })) });
const OFF = { EMAIL_RECIPIENT_DOMAINS: "outbound-off.invalid", RESEND_API_KEY: "re_test", EMAIL_FROM: "JNR <info@jnr.test>", EMAIL_RESEND_ORG_IDS: "org-a" };
const input = { organizationId: "org-a", userId: "u-1", kind: "quote" as const, to: ["customer@example.com"], subject: "Quote Q-1", text: "Hello", recordType: "quote", recordId: "rec-1", refuseWithoutProvider: true };

describe("outbound switched off by EMAIL_RECIPIENT_DOMAINS", () => {
  it.each(["quote", "invoice", "purchase_order", "delivery_note", "rfq", "job", "invoice_reminder"] as const)("kind %s: refused for a Microsoft-connected company; nothing sent", async (kind) => {
    const ms = provider("microsoft"); const resend = provider("resend");
    const db = { rpc: vi.fn(), from: vi.fn() } as never;
    const out = await sendCompanyEmail({ ...input, kind }, { db, env: OFF, getToken: async () => "token", providers: { microsoft: () => ms, resend: () => resend } });
    expect(out).toMatchObject({ ok: false, code: "recipient_refused" });
    expect(ms.send).not.toHaveBeenCalled(); expect(resend.send).not.toHaveBeenCalled();
    expect((db as { rpc: ReturnType<typeof vi.fn> }).rpc).not.toHaveBeenCalled();
  });
  it("the same send on an unrestricted deployment reaches the provider (so the switch is the only difference)", async () => {
    const ms = provider("microsoft");
    const db = { rpc: vi.fn(async () => ({ data: { send_id: "s-1", history_id: "h-1", status: "reserved", replay: false }, error: null })), from: vi.fn() } as never;
    await sendCompanyEmail(input, { db, env: { RESEND_API_KEY: "x" }, getToken: async () => "token", providers: { microsoft: () => ms } }).catch(() => undefined);
    expect((db as { rpc: ReturnType<typeof vi.fn> }).rpc).toHaveBeenCalled();
  });
  it("inbound sync has no sending code: the mailbox pass and the poll route never import or call the senders", () => {
    for (const file of ["lib/integrations/microsoft/inbox.ts", "app/api/cron/mail-poll/route.ts", "app/api/mail/poll/route.ts"]) {
      const src = readFileSync(file, "utf8");
      expect(src, file).not.toMatch(/sendCompanyEmail|\/sendMail|sendmail|resendFromEnv|reserve_mail_send/i);
    }
  });
});
