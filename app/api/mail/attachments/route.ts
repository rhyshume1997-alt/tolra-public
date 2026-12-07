import { NextResponse } from "next/server";
import { z } from "zod";

import { ATTACHMENT_ROLES, attachmentAccess, attachmentFailure, listEmailAttachments } from "@/lib/rfq-intake/attachments-server";
import { forbiddenOrigin, isErrorResponse, jsonError, requireProfile, sameOrigin } from "@/lib/server/auth";

export const dynamic = "force-dynamic";

/**
 * GET ?email=<inbound e-mail id>: the stored e-mail's attachments (name, type, size, whether Tolra can fetch it), for an admin or office
 * person of the session's company with the switch inbox-flow:on. Read only: Microsoft is asked with GET, nothing in the mailbox changes.
 * Until proposal p187 is applied the list always comes live from Microsoft.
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
    const list = await listEmailAttachments(ctx, email.data);
    if (!list) return jsonError("Message not found", 404);
    return NextResponse.json(list, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return attachmentFailure("mail/attachments", err);
  }
}
