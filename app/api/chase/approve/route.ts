import { NextResponse } from "next/server";
import { z } from "zod";

import { approveChaseDraft } from "@/lib/email/chase/approve";
import { localDate } from "@/lib/email/schedules/due";
import { EMAIL_SEND_ROLES, onRecipientAllowlist, resendFromEnv, selectProvider, sendCompanyEmail } from "@/lib/email/send-company-email";
import { resendAllowedFor } from "@/lib/email/provider-status";
import { forbiddenOrigin, isErrorResponse, jsonError, readJson, requireProfile, sameOrigin } from "@/lib/server/auth";
import { createSupabaseAdminClient } from "@/lib/server/supabase-admin";

/**
 * POST /api/chase/approve { history_id, subject?, body? }: "Approve and send" a chase draft from the Approvals queue (migration 138).
 * Office and admin of the company only (requireProfile: an admin also needs the second step when required); a support session is refused.
 * Every check is lib/email/chase/approve.ts's. Sends through the company mailer (Microsoft 365, else Resend) in the person's own session;
 * with no mailer set up it answers 409 { status: "no_provider" } and writes nothing (the draft stays for Copy / mail app / Mark as Sent).
 */
const schema = z.object({
  history_id: z.string().uuid(),
  expected_to: z.string().min(1).max(2000),
  expected_subject: z.string().max(400),
  expected_body: z.string().max(100_000),
  provider: z.literal("resend").optional(),
}).strict();

export async function POST(request: Request) {
  if (!sameOrigin(request)) return forbiddenOrigin();
  const auth = await requireProfile([...EMAIL_SEND_ROLES]);
  if (isErrorResponse(auth)) return auth;
  if (auth.session?.support) return jsonError("Support access can't send e-mail.", 403);
  const { supabase, profile, user } = auth;
  const admin = createSupabaseAdminClient();
  if (!admin) return jsonError("Service unavailable", 503);

  const json = await readJson(request, 256 * 1024);
  if (!json.ok) return json.response;
  const parsed = schema.safeParse(json.data);
  if (!parsed.success) return jsonError("Invalid request", 400);

  const { data: schedule } = await admin.from("email_schedules").select("timezone").eq("organization_id", profile.organization_id).eq("kind", "invoice_reminder").maybeSingle();
  const zone = (schedule as { timezone?: string } | null)?.timezone || "Europe/London";
  const result = await approveChaseDraft(
    { organizationId: profile.organization_id, userId: user.id, draftId: parsed.data.history_id, expectedTo: parsed.data.expected_to, expectedSubject: parsed.data.expected_subject, expectedBody: parsed.data.expected_body, today: localDate(new Date(), zone), provider: parsed.data.provider, isAdmin: profile.role === "admin" },
    {
      db: supabase,
      admin,
      // Resend only for a company the deployment names in EMAIL_RESEND_ORG_IDS (and a verified sender domain), for the automatic choice and the admin's alike.
      provider: (org) => selectProvider(org, { resendAllowed: (o) => resendAllowedFor(o) }),
      send: (input, provider) => sendCompanyEmail(input, { db: supabase, ...(provider ? { provider: provider as never } : {}) }),
      resend: async (org) => ((await resendAllowedFor(org)) ? resendFromEnv(process.env) : null),
      allowlisted: (address) => onRecipientAllowlist(address, process.env.EMAIL_RECIPIENT_DOMAINS),
    },
  );
  if (result.status === "sent") return NextResponse.json({ status: "sent", history_id: result.historyId, recorded: result.recorded });
  if (result.status === "no_provider") return NextResponse.json({ status: "no_provider", error: result.message }, { status: 409 });
  return NextResponse.json({ status: "refused", error: result.message }, { status: result.http });
}
