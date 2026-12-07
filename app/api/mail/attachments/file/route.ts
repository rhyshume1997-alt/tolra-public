import { z } from "zod";

import { ATTACHMENT_ID, servedHeaders } from "@/lib/rfq-intake/attachment-files";
import { ATTACHMENT_ROLES, attachmentAccess, attachmentFailure, openEmailAttachment, peekStream } from "@/lib/rfq-intake/attachments-server";
import { forbiddenOrigin, isErrorResponse, jsonError, requireProfile, sameOrigin } from "@/lib/server/auth";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const query = z.object({ email: z.string().uuid(), id: z.string().regex(ATTACHMENT_ID) });

/**
 * GET ?email=<inbound e-mail id>&id=<attachment id>: Open. The file's bytes, for an admin or office person of the session's company with
 * the switch on. A PDF or image (by its bytes, never the sender's type) opens in the browser; anything else downloads. Sandboxed, never
 * cached. Read only. Streamed (never held whole on the server, so files over Vercel's 4.5 MB body limit open too); the type is sniffed
 * from the first bytes. A file that passes 30 MB part-way is cut off.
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
    const file = await openEmailAttachment(ctx, parsed.data.email, parsed.data.id);
    if (!file) return jsonError("Message not found", 404);
    const { head, stream } = await peekStream(file.stream);
    return new Response(stream, { status: 200, headers: servedHeaders(file.name, head, file.size) });
  } catch (err) {
    return attachmentFailure("mail/attachments/file", err);
  }
}
