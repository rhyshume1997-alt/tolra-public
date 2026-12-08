import { NextResponse } from "next/server";
import { z } from "zod";

import { ATTACHMENT_ROLES, attachmentAccess, attachmentFailure, carryRfqDocumentsToQuote } from "@/lib/rfq-intake/attachments-server";
import { clientIp, forbiddenOrigin, isErrorResponse, jsonError, readJson, requireProfile, sameOrigin } from "@/lib/server/auth";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const schema = z.object({ quoteRef: z.string().trim().min(1).max(40) }).strict();

/**
 * POST Carry the RFQ's documents onto its quote: the files the customer's RFQ e-mail came with become the quote's files (once; files already
 * there are skipped), so the drawing follows RFQ, quote and job without being attached again. As the signed-in admin or office person, switch on.
 * Microsoft is only read. Audited. Never sends anything.
 */
export async function POST(request: Request) {
  if (!sameOrigin(request)) return forbiddenOrigin();
  const auth = await requireProfile(ATTACHMENT_ROLES);
  if (isErrorResponse(auth)) return auth;
  const ctx = await attachmentAccess(auth);
  if (isErrorResponse(ctx)) return ctx;
  const json = await readJson(request, 2 * 1024);
  if (!json.ok) return json.response;
  const parsed = schema.safeParse(json.data);
  if (!parsed.success) return jsonError("Invalid request", 400);
  try {
    const result = await carryRfqDocumentsToQuote(ctx, parsed.data.quoteRef);
    if (result.attached.length) {
      const { error } = await ctx.auth.supabase.rpc("write_audit", {
        p_action: "UPLOAD_ATTACHMENT", p_entity_table: "quote_attachments", p_entity_id: parsed.data.quoteRef, p_old: null,
        p_new: { files: result.attached.length, carried_from_rfq: true }, p_metadata: { source: "inbound_email" },
        p_ip: clientIp(request), p_user_agent: request.headers.get("user-agent")?.slice(0, 256) ?? null,
      });
      if (error) console.error("[mail/attachments/carry] audit failed", error.code);
    }
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    return attachmentFailure("mail/attachments/carry", err);
  }
}
