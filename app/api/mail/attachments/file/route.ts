import { z } from "zod";

import { ATTACHMENT_ID, servedHeaders } from "@/lib/rfq-intake/attachment-files";
import { ATTACHMENT_ROLES, attachmentAccess, attachmentFailure, fetchEmailAttachment } from "@/lib/rfq-intake/attachments-server";
import { forbiddenOrigin, isErrorResponse, jsonError, requireProfile, sameOrigin } from "@/lib/server/auth";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const query = z.object({ email: z.string().uuid(), id: z.string().regex(ATTACHMENT_ID) });

/**
 * GET ?email=<inbound e-mail id>&id=<attachment id>: Open. The file's bytes, for an admin or office person of the session's company with
 * the switch on. A PDF or image (by its bytes, never the sender's type) opens in the browser; anything else downloads. Sandboxed, never
 * cached. Read only.
 */
export async function GET(request: Request) {
  if (!sameOrigin(request)) return forbiddenOrigin();
  const auth = await requireProfile(ATTACHMENT_ROLES);
  if (isErrorResponse(auth)) return auth;
  const ctx = await attachmentAccess(auth);
  if (isErrorResponse(ctx)) return ctx;
  const params = new URL(request.url).searchParams;
  const parsed = query.safeParse({ email: params.get("email"), id: params.get("id") });
  if (!parsed.success) return jsonError("Invalid request", 400);
  try {
    const file = await fetchEmailAttachment(ctx, parsed.data.email, parsed.data.id);
    if (!file) return jsonError("Message not found", 404);
    return new Response(Buffer.from(file.bytes), { status: 200, headers: servedHeaders(file.name, file.bytes) });
  } catch (err) {
    return attachmentFailure("mail/attachments/file", err);
  }
}
