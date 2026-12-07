import { NextResponse } from "next/server";
import { z } from "zod";

import { emailPdfTexts } from "@/lib/rfq-intake/attachment-text-server";
import { attachmentFailure, attachmentGuard } from "@/lib/rfq-intake/attachments-server";
import { isErrorResponse, jsonError } from "@/lib/server/auth";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * GET ?email=<inbound e-mail id>: the text of the e-mail's attached PDFs (at most 5, 10 MB each), and the drawing revision the file names,
 * subject or text give. For the RFQ-to-quote parse and Draft with AI. Admin and office with inbox-flow:on. Read only. Never a price.
 */
export async function GET(request: Request) {
  const ctx = await attachmentGuard(request);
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
