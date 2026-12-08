import { NextResponse } from "next/server";

import { resendAllowedFor } from "@/lib/email/provider-status";
import { resendFromEnv } from "@/lib/email/send-company-email";
import { isErrorResponse, requireProfile } from "@/lib/server/auth";

/** Whether the explicit "send via Resend instead" choice may be offered: an admin of the company, Resend's keys configured, and the company one the deployment allows Resend for (EMAIL_RESEND_ORG_IDS). Booleans only. */
export async function GET() {
  const auth = await requireProfile(["admin", "office"]);
  if (isErrorResponse(auth)) return auth;
  const admin = auth.profile.role === "admin" && !auth.session?.support;
  const resend = admin && resendFromEnv(process.env) !== null && (await resendAllowedFor(auth.profile.organization_id));
  return NextResponse.json({ admin, resend }, { headers: { "Cache-Control": "no-store" } });
}
