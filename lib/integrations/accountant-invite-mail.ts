import "server-only";

import { type CompanyEmailDeps, checkInput, resendFromEnv } from "@/lib/email/send-company-email";
import { resendOrgAllowed } from "@/lib/email/provider-status";
import { mockProvider } from "@/lib/email/providers/mock";
import { accountantInviteText } from "@/lib/integrations/accountant-invite";

/**
 * PR 22 (Track B): the accountant invite e-mail, sent by Tolra's OWN sender (Resend with this deployment's RESEND_API_KEY and
 * EMAIL_FROM), never the company's Microsoft 365 mailbox: the invite is Tolra's ("Join <company> on Tolra"), like a sign-up e-mail.
 * EMAIL_PROVIDER=mock (tests and local runs) sends nothing and is refused on any Vercel deployment.
 *
 * Inputs: the company (for the preview-deployment recipient check), the accountant's address, the company's name and the invite link.
 * Output: { ok: true } once the provider accepted it, else { ok: false, error } in fixed words (no address or link in it): "wasn't e-mailed"
 * after a refusal, "may have been e-mailed" after an unknown answer or an error (a timeout may still have gone).
 * Called only from POST /api/integrations/accountant-invite when the admin clicked "Invite and send e-mail" (an explicit click); the
 * invite itself is the record (organization_invites), so this is not written to the company's e-mail history. Never retried here.
 * Sender isolation: the platform address is used only for a company named in EMAIL_RESEND_ORG_IDS; any other company gets INVITE_NO_SENDER
 * (copy the link). Must not change: never falls back to the company's mailbox or another provider; a failure leaves the link for the admin to copy.
 */
export type AccountantInviteMailResult = { ok: true } | { ok: false; error: string };

export const INVITE_NOT_SENT = "The invite was made, but Tolra couldn't e-mail it. Copy the link and send it yourself.";
export const INVITE_MAYBE_SENT = "The invite was made. Tolra may have e-mailed it but couldn't confirm it: check with them before sending the link yourself.";
export const INVITE_NO_SENDER = "Tolra's own e-mail isn't set up on this server, so the invite wasn't e-mailed. Copy the link and send it yourself.";

export async function sendAccountantInviteEmail(
  input: { organizationId: string; to: string; companyName: string | null; url: string },
  deps: Pick<CompanyEmailDeps, "env" | "providers"> = {},
): Promise<AccountantInviteMailResult> {
  const env = deps.env ?? process.env;
  const text = accountantInviteText(input.url, input.companyName, input.to, false);
  const provider = env.EMAIL_PROVIDER === "mock" ? (env.VERCEL_ENV ? null : (deps.providers?.mock ?? mockProvider)()) : (resendOrgAllowed(input.organizationId, env) ? resendFromEnv(env, deps) : null);
  if (!provider) return { ok: false, error: INVITE_NO_SENDER };
  const checked = checkInput({ organizationId: input.organizationId, userId: null, kind: "alert", to: [input.to], subject: text.subject, text: text.body }, env);
  if ("error" in checked) return { ok: false, error: INVITE_NOT_SENT };
  try {
    const result = await provider.send(checked.email);
    if (result.outcome === "accepted") return { ok: true };
    return { ok: false, error: result.outcome === "unknown" ? INVITE_MAYBE_SENT : INVITE_NOT_SENT };
  } catch {
    // A throw (network, timeout) is not a refusal: the e-mail may have gone.
    return { ok: false, error: INVITE_MAYBE_SENT };
  }
}
