import { NextResponse } from "next/server";
import { z } from "zod";

import { accountantInviteUrl, accountantMailto } from "@/lib/integrations/accountant-invite";
import { siteOrigin } from "@/lib/integrations/app-credentials";
import { newInviteToken } from "@/lib/integrations/invite";
import { DbError } from "@/lib/integrations/server";
import { requireAal2 } from "@/lib/server/admin-users";
import { forbiddenOrigin, isErrorResponse, jsonError, mfaRequired, readJson, requireProfile, sameOrigin } from "@/lib/server/auth";

/**
 * Admin > Integrations > "Invite your accountant" (C3, migration 129). Admin only, the second sign-in step always (aal2), own company,
 * never a support session (the database checks all of it again: create_accountant_invite). Makes a random token, keeps only its SHA-256;
 * the role is always viewer and the invite lasts 7 days. Answers with the link for the admin to copy or send. PR 22: with `send: true`
 * (the admin clicked "Invite and send e-mail") Tolra's own sender e-mails the link to the invite's address, once, after the invite is
 * made (lib/integrations/accountant-invite-mail.ts); a failure leaves the invite and the link, and says so (`sent`, `sendProblem`).
 * The Xero connect link is NOT part of this invite any more (proposal 151: it is e-mailed to a named address and needs an e-mailed code); a
 * leftover connectXero in the request is ignored. The link is built on NEXT_PUBLIC_SITE_URL.
 */
const createSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  connectXero: z.boolean().optional(),
  send: z.boolean().optional(),
});

const NEEDS_129 = "Not available until database update 129 is applied.";

function dbError(error: { message: string; code?: string; hint?: string }) {
  return new DbError(error.message, error.code, error.hint);
}

export async function POST(request: Request) {
  if (!sameOrigin(request)) return forbiddenOrigin();
  const auth = await requireProfile(["admin"]);
  if (isErrorResponse(auth)) return auth;
  if (auth.session?.support) return jsonError("Support access can't invite anyone.", 403);
  const refused = await requireAal2(auth);
  if (refused) return refused;
  const json = await readJson(request, 4 * 1024);
  if (!json.ok) return json.response;
  const parsed = createSchema.safeParse(json.data);
  if (!parsed.success) return jsonError("Enter the accountant's e-mail address.", 400);
  const origin = siteOrigin();
  if (!origin) return jsonError("Not set up yet: the server's site address (NEXT_PUBLIC_SITE_URL) is missing.", 503);

  const { token, tokenHash } = newInviteToken();
  const { data, error } = await auth.supabase.rpc("create_accountant_invite", { p_email: parsed.data.email, p_token_hash: tokenHash });
  if (error) {
    const err = dbError(error as { message: string; code?: string; hint?: string });
    if (err.code === "PGRST202" || err.code === "42883") return jsonError(NEEDS_129, 503);
    if (err.code === "42501") return err.hint === "mfa_required" ? mfaRequired() : jsonError("Forbidden", 403);
    if (err.code === "23505") return jsonError(err.message, 409);
    if (err.code === "22023") return jsonError("Enter the accountant's e-mail address.", 400);
    console.error("[integrations] accountant invite failed:", err.code ?? "error");
    return jsonError("Couldn't make the invite. Try again.", 500);
  }
  const invite = (data ?? {}) as { id?: string; email?: string; expires_at?: string };

  const { data: org } = await auth.supabase.from("organizations").select("name").eq("id", auth.profile.organization_id).maybeSingle();
  const url = accountantInviteUrl(origin, token, null);
  const email = invite.email ?? parsed.data.email;
  const companyName = (org as { name?: string } | null)?.name ?? null;
  // The mailer is loaded only when the admin asked for the e-mail ("Invite and send e-mail").
  const mail = parsed.data.send
    ? await (await import("@/lib/integrations/accountant-invite-mail")).sendAccountantInviteEmail({ organizationId: auth.profile.organization_id, to: email, companyName, url })
    : null;
  return NextResponse.json({
    id: invite.id ?? null, email, url, expiresAt: invite.expires_at ?? null, xero: false, xeroProblem: null,
    mailto: accountantMailto(url, companyName, email, false),
    sent: mail?.ok === true, sendProblem: mail && !mail.ok ? mail.error : null,
  }, { status: 201, headers: { "cache-control": "no-store" } });
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Revoke an open accountant invite: DELETE ?id=<invite id>. Admin only, own company, never a support session; the company's two-step rule
 * applies (the database checks it again: revoke_accountant_invite). One already used, revoked, expired or another company's: 404.
 */
export async function DELETE(request: Request) {
  if (!sameOrigin(request)) return forbiddenOrigin();
  const auth = await requireProfile(["admin"]);
  if (isErrorResponse(auth)) return auth;
  if (auth.session?.support) return jsonError("Support access can't cancel an invite.", 403);
  const id = new URL(request.url).searchParams.get("id") ?? "";
  if (!UUID.test(id)) return jsonError("Invalid request", 400);
  const { data, error } = await auth.supabase.rpc("revoke_accountant_invite", { p_invite: id });
  if (error) {
    const err = dbError(error as { message: string; code?: string; hint?: string });
    if (err.code === "PGRST202" || err.code === "42883") return jsonError(NEEDS_129, 503);
    if (err.code === "42501") return err.hint === "mfa_required" ? mfaRequired() : jsonError("Forbidden", 403);
    console.error("[integrations] accountant invite revoke failed:", err.code ?? "error");
    return jsonError("Couldn't cancel the invite. Try again.", 500);
  }
  if (data !== true) return jsonError("That invite is no longer open.", 404);
  return NextResponse.json({ ok: true });
}
