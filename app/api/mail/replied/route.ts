import { NextResponse } from "next/server";

import { loadReplied } from "@/lib/integrations/microsoft/replied";
import { getDelegatedAccessToken } from "@/lib/integrations/microsoft/token-source";
import { INBOX_FLOW_OFF, REPLY_ROLES, inboxFlowEnabled } from "@/lib/m365/route";
import { forbiddenOrigin, isErrorResponse, jsonError, requireProfile, sameOrigin } from "@/lib/server/auth";

export const dynamic = "force-dynamic";
export const maxDuration = 60; // as mail/check: renewing the Microsoft sign-in must never be cut off half way

/**
 * GET: which of the company's stored inbox e-mails have been answered, from Tolra or from Outlook (the Inbox's Replied mark and Replied box).
 * Admin and office of the session's company only, with inbox-flow:on; support access is refused, as for every read of the mailbox.
 * Outputs { replied: { [e-mail id]: { at, via } }, checkedFrom }. Must not change: read only; no company parameter; never an address, a subject,
 * a token or Microsoft's error text.
 */
export async function GET(request: Request) {
  if (!sameOrigin(request)) return forbiddenOrigin();
  const auth = await requireProfile(REPLY_ROLES);
  if (isErrorResponse(auth)) return auth;
  if (auth.session?.support) return jsonError("Support access can't send or read company mail.", 403);
  if (!(await inboxFlowEnabled(auth))) return jsonError(INBOX_FLOW_OFF, 404);
  try {
    const state = await loadReplied({ db: auth.supabase, org: auth.profile.organization_id, accessToken: () => getDelegatedAccessToken(auth.profile.organization_id) });
    return NextResponse.json(state, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("[mail/replied] failed", err instanceof Error ? err.message.slice(0, 80) : "error");
    return jsonError("Couldn't check replies just now.", 500);
  }
}
