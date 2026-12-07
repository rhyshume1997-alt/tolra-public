import "server-only";

import { resendFromEnv } from "@/lib/email/send-company-email";
import { createSupabaseAdminClient } from "@/lib/server/supabase-admin";

/**
 * Whether this company has an e-mail provider the in-app send box can send through (Rhys: in-app sending is always on when one is
 * connected; no separate switch). Read only: nothing is sent, no token is fetched or renewed, and only a provider name leaves here.
 *
 * Inputs: the company id; optionally the environment and a reader of the company's Microsoft 365 connection status (tests).
 * Output: { connected, provider }. It follows the mailer's own choice (lib/email/send-company-email.ts selectProvider):
 *   - EMAIL_PROVIDER=mock (tests and local runs; refused on any Vercel deployment) -> "mock";
 *   - a Microsoft 365 connection row that isn't "disconnected" -> "microsoft" (one that needs reconnecting still counts: the mailer then
 *     refuses to send and the send box says so; it never falls back to another provider);
 *   - else Resend configured for this deployment -> "resend";
 *   - else none: the screens keep today's mail-app way.
 * If the connection can't be read, the answer is "not connected" (the old mail-app way, which sends nothing by itself).
 * Must not change: this never sends, never decides who may send (POST /api/email/send does), and never turns a switch on.
 */
export type EmailProviderName = "microsoft" | "resend" | "mock";
export type EmailProviderStatus = { connected: boolean; provider: EmailProviderName | null };

export type ProviderStatusDeps = {
  env?: Record<string, string | undefined>;
  /** The company's Microsoft 365 connection status (integration_connections.status), or null when it has none. */
  microsoftStatus?: (organizationId: string) => Promise<string | null>;
};

async function readMicrosoftStatus(organizationId: string): Promise<string | null> {
  const service = createSupabaseAdminClient();
  if (!service) throw new Error("Microsoft 365 connection could not be checked");
  const { data, error } = await service.from("integration_connections").select("status").eq("organization_id", organizationId).eq("provider", "microsoft").maybeSingle();
  if (error) throw new Error("Microsoft 365 connection could not be read");
  return (data as { status?: string } | null)?.status ?? null;
}

export async function emailProviderStatus(organizationId: string, deps: ProviderStatusDeps = {}): Promise<EmailProviderStatus> {
  const env = deps.env ?? process.env;
  if (env.EMAIL_PROVIDER === "mock") return env.VERCEL_ENV ? { connected: false, provider: null } : { connected: true, provider: "mock" };
  let microsoft: string | null;
  try {
    microsoft = await (deps.microsoftStatus ?? readMicrosoftStatus)(organizationId);
  } catch {
    return { connected: false, provider: null };
  }
  if (microsoft && microsoft !== "disconnected") return { connected: true, provider: "microsoft" };
  return resendFromEnv(env) ? { connected: true, provider: "resend" } : { connected: false, provider: null };
}
