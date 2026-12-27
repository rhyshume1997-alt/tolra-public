import { NextResponse } from "next/server";
import { z } from "zod";

import { emailPdfTexts } from "@/lib/rfq-intake/attachment-text-server";
import { ATTACHMENT_ROLES, attachmentAccess, attachmentFailure } from "@/lib/rfq-intake/attachments-server";
import { forbiddenOrigin, isErrorResponse, jsonError, requireProfile, sameOrigin } from "@/lib/server/auth";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * GET ?email=<inbound e-mail id>: text from up to five PDFs (10 MB each, including scans) and five STEP summaries (20 MB each),
 * and the drawing revision the file names,
 * subject or text give. For the RFQ-to-quote parse and Draft with AI. Admin and office with inbox-flow:on. Read only. Never a price.
 */
export async function GET(request: Request) {
  if (!sameOrigin(request)) return forbiddenOrigin();
  const auth = await requireProfile(ATTACHMENT_ROLES);
  if (isErrorResponse(auth)) return auth;
  const ctx = await attachmentAccess(auth);
  if (isErrorResponse(ctx)) return ctx;
  const email = z.string().uuid().safeParse(new URL(request.url).searchParams.get("email"));
  if (!email.success) return jsonError("Invalid request", 400);
  try {
    const out = await emailPdfTexts(ctx, email.data);
    if (!out) return jsonError("Message not found", 404);
    return NextResponse.json(out, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return attachmentFailure("mail/attachments/text", err);
  }
}
