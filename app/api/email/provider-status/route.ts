import { NextResponse } from "next/server";

import { emailProviderStatus } from "@/lib/email/provider-status";
import { EMAIL_SEND_ROLES } from "@/lib/email/send-company-email";
import { isErrorResponse, requireProfile } from "@/lib/server/auth";

export const dynamic = "force-dynamic";

/**
 * GET /api/email/provider-status: whether the signed-in office or admin user's company can send from inside Tolra (a Microsoft 365
 * mailbox or Resend is connected), so the send buttons open the in-app send box instead of the mail app.
 * Output: { connected: boolean, provider: "microsoft" | "resend" | "mock" | null, setupNeeded: boolean }. Read only: nothing is sent, nothing is changed.
 * A support session is never "connected" (it can't send the company's e-mail). Sending itself is still decided by POST /api/email/send.
 */
export async function GET() {
  const auth = await requireProfile([...EMAIL_SEND_ROLES]);
  if (isErrorResponse(auth)) return auth;
  const status = auth.session?.support ? { connected: false, provider: null, setupNeeded: false } : await emailProviderStatus(auth.profile.organization_id);
  return NextResponse.json(status, { headers: { "Cache-Control": "no-store" } });
}
