import "server-only";

import { resendFromEnv } from "@/lib/email/send-company-email";
import { parseSender } from "@/lib/email/sender";
import { createSupabaseAdminClient } from "@/lib/server/supabase-admin";

/**
 * Whether this company has an e-mail provider the in-app send box can send through (Rhys: in-app sending is always on when one is
 * connected; no separate switch). Read only: nothing is sent, no token is fetched or renewed, and only a provider name leaves here.
 *
 * Inputs: the company id; optionally the environment, a reader of the company's Microsoft 365 connection status, a reader of the
 * company's own e-mail address and a Resend domain check (tests).
 * Output: { connected, provider, setupNeeded }. It follows the mailer's own choice (lib/email/send-company-email.ts selectProvider):
 *   - EMAIL_PROVIDER=mock (tests and local runs; refused on any Vercel deployment) -> "mock";
 *   - a Microsoft 365 connection row that isn't "disconnected" -> "microsoft" (one that needs reconnecting still counts: the mailer then
 *     refuses to send and the send box says so; it never falls back to another provider);
 *   - else Resend, ONLY for a company whose own address (Settings > Company, company_profile.email) is on the same domain as this
 *     deployment's sender (EMAIL_FROM) AND Resend reports that domain verified. Resend always sends from EMAIL_FROM, so without this every
 *     company would send from one company's address (review of #778). Every other company: not connected, setupNeeded, and the screens
 *     keep the mail app and say "Set up sending";
 *   - else none: the screens keep today's mail-app way.
 * If anything can't be read, the answer is "not connected" (the old mail-app way, which sends nothing by itself).
 * Must not change: this never sends, never decides who may send (POST /api/email/send does), and never turns a switch on.
 */
export type EmailProviderName = "microsoft" | "resend" | "mock";
export type EmailProviderStatus = { connected: boolean; provider: EmailProviderName | null; setupNeeded: boolean };

export type ProviderStatusDeps = {
  env?: Record<string, string | undefined>;
  /** The company's Microsoft 365 connection status (integration_connections.status), or null when it has none. */
  microsoftStatus?: (organizationId: string) => Promise<string | null>;
  /** The company's own e-mail address (organization_settings.company_profile.email), or null. */
  companyEmail?: (organizationId: string) => Promise<string | null>;
  /** Whether Resend reports this domain as verified for the API key. */
  resendDomainVerified?: (domain: string, apiKey: string) => Promise<boolean>;
};

const NONE: EmailProviderStatus = { connected: false, provider: null, setupNeeded: false };

async function readMicrosoftStatus(organizationId: string): Promise<string | null> {
  const service = createSupabaseAdminClient();
  if (!service) throw new Error("Microsoft 365 connection could not be checked");
  const { data, error } = await service.from("integration_connections").select("status").eq("organization_id", organizationId).eq("provider", "microsoft").maybeSingle();
  if (error) throw new Error("Microsoft 365 connection could not be read");
  return (data as { status?: string } | null)?.status ?? null;
}

type SettingsReader = { from: (table: string) => { select: (columns: string) => { eq: (column: string, value: string) => { maybeSingle: () => PromiseLike<{ data: unknown; error: unknown }> } } } };

async function readCompanyEmail(organizationId: string): Promise<string | null> {
  const service = createSupabaseAdminClient();
  if (!service) throw new Error("Company details could not be checked");
  return companyEmailReader(service as unknown as SettingsReader)(organizationId);
}

/** `companyEmail` read through the caller's own client (a route's signed-in session: RLS limits it to the person's company). */
export function companyEmailReader(client: { from(table: string): unknown }): (organizationId: string) => Promise<string | null> {
  return (organizationId) => readCompanyEmailWith(client as SettingsReader, organizationId);
}

async function readCompanyEmailWith(client: SettingsReader, organizationId: string): Promise<string | null> {
  const { data, error } = await client.from("organization_settings").select("company_profile").eq("organization_id", organizationId).maybeSingle();
  if (error) throw new Error("Company details could not be read");
  const email = ((data as { company_profile?: { email?: unknown } | null } | null)?.company_profile ?? {}).email;
  return typeof email === "string" ? email : null;
}

const verifiedCache = new Map<string, { verified: boolean; at: number }>();
const VERIFIED_TTL_MS = 10 * 60 * 1000;

/**
 * GET {RESEND_BASE_URL or https://api.resend.com}/domains (the same base the Resend SDK sends through): is this domain listed with
 * status "verified"? Kept for 10 minutes; any failure is "no".
 */
export async function resendDomainVerified(domain: string, apiKey: string, fetcher: typeof fetch = fetch, now = Date.now(), baseUrl = process.env.RESEND_BASE_URL || "https://api.resend.com"): Promise<boolean> {
  const cacheKey = `${baseUrl} ${domain}`;
  const cached = verifiedCache.get(cacheKey);
  if (cached && now - cached.at < VERIFIED_TTL_MS) return cached.verified;
  try {
    const response = await fetcher(`${baseUrl}/domains`, { headers: { Authorization: `Bearer ${apiKey}` }, cache: "no-store", signal: AbortSignal.timeout(5000) });
    if (!response.ok) return false;
    const json = (await response.json()) as { data?: Array<{ name?: unknown; status?: unknown }> };
    const verified = (json.data ?? []).some((d) => typeof d.name === "string" && d.name.toLowerCase() === domain && d.status === "verified");
    verifiedCache.set(cacheKey, { verified, at: now });
    return verified;
  } catch {
    return false;
  }
}

/** Whether Resend may send for this company (the same rule the send route enforces). */
export async function resendAllowedFor(organizationId: string, deps: ProviderStatusDeps = {}): Promise<boolean> {
  const env = deps.env ?? process.env;
  if (!resendFromEnv(env)) return false;
  const sender = parseSender(env.EMAIL_FROM);
  const apiKey = env.RESEND_API_KEY?.trim() ?? "";
  if (!sender || !apiKey) return false;
  try {
    const own = parseSender((await (deps.companyEmail ?? readCompanyEmail)(organizationId)) ?? undefined);
    if (!own || own.domain !== sender.domain) return false;
    return await (deps.resendDomainVerified ?? resendDomainVerified)(sender.domain, apiKey);
  } catch {
    return false;
  }
}

export async function emailProviderStatus(organizationId: string, deps: ProviderStatusDeps = {}): Promise<EmailProviderStatus> {
  const env = deps.env ?? process.env;
  if (env.EMAIL_PROVIDER === "mock") return env.VERCEL_ENV ? NONE : { connected: true, provider: "mock", setupNeeded: false };
  let microsoft: string | null;
  try {
    microsoft = await (deps.microsoftStatus ?? readMicrosoftStatus)(organizationId);
  } catch {
    return NONE;
  }
  if (microsoft && microsoft !== "disconnected") return { connected: true, provider: "microsoft", setupNeeded: false };
  if (await resendAllowedFor(organizationId, deps)) return { connected: true, provider: "resend", setupNeeded: false };
  return { connected: false, provider: null, setupNeeded: true };
}
