import { NextResponse } from "next/server";
import { z } from "zod";

import { ATTACHMENT_ID } from "@/lib/rfq-intake/attachment-files";
import { ATTACHMENT_ROLES, attachToJob, attachToQuote, attachmentFailure, attachmentAccess, fetchEmailAttachment } from "@/lib/rfq-intake/attachments-server";
import { clientIp, forbiddenOrigin, isErrorResponse, jsonError, readJson, requireProfile, sameOrigin } from "@/lib/server/auth";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const schema = z.discriminatedUnion("target", [
  z.object({ target: z.literal("quote"), email: z.string().uuid(), id: z.string().regex(ATTACHMENT_ID), quoteId: z.string().uuid(), kind: z.enum(["file", "customer_po"]).default("file") }).strict(),
  z.object({
    target: z.literal("job"), email: z.string().uuid(), id: z.string().regex(ATTACHMENT_ID), jobId: z.string().uuid(),
    // Addendum j: add it as the next revision of one of the job's current drawings (admin only, in the database).
    supersede: z.object({ drawingId: z.string().uuid(), revision: z.string().trim().min(1).max(20) }).strict().optional(),
  }).strict(),
]);

/**
 * POST Attach to quote / Attach to job: copies one e-mail attachment into today's quote attachments (kind file or customer_po) or job
 * drawings, as the signed-in admin or office person (their own row and storage rules), with the switch on. Only PDF, PNG, JPEG or WebP
 * (by the bytes) up to 20 MB, as those buckets allow. Audited. Microsoft is only read.
 */
export async function POST(request: Request) {
  if (!sameOrigin(request)) return forbiddenOrigin();
  const auth = await requireProfile(ATTACHMENT_ROLES);
  if (isErrorResponse(auth)) return auth;
  const ctx = await attachmentAccess(auth);
  if (isErrorResponse(ctx)) return ctx;
  const json = await readJson(request, 4 * 1024);
  if (!json.ok) return json.response;
  const parsed = schema.safeParse(json.data);
  if (!parsed.success) return jsonError("Invalid request", 400);
  const body = parsed.data;
  try {
    const file = await fetchEmailAttachment(ctx, body.email, body.id);
    if (!file) return jsonError("Message not found", 404);
    const result = body.target === "quote"
      ? { target: "quote" as const, ...(await attachToQuote(ctx.auth, body.quoteId, file, body.kind)) }
      : { target: "job" as const, ...(await attachToJob(ctx.auth, body.jobId, file, body.supersede)) };
    // The names the database's audit_event_allowed (076, 095) and lib/audit-contract accept: a quote's file is UPLOAD_ATTACHMENT on
    // quote_attachments; a job's drawing is UPLOAD_DRAWING on jobs (as the job worksheet records it). job_files is not an audit table:
    // write_audit refused every job attach and the event was lost (Neon on #767).
    const { error } = await ctx.auth.supabase.rpc("write_audit", {
      p_action: body.target === "quote" ? "UPLOAD_ATTACHMENT" : "UPLOAD_DRAWING",
      p_entity_table: body.target === "quote" ? "quote_attachments" : "jobs",
      p_entity_id: body.target === "quote" ? body.quoteId : body.jobId,
      p_old: null,
      p_new: { file: file.name, size: file.bytes.byteLength, from_email: body.email, ...(body.target === "quote" ? { kind: body.kind } : { supersedes: body.supersede?.drawingId ?? null, revision: body.supersede?.revision ?? null }) },
      p_metadata: { source: "inbound_email" },
      p_ip: clientIp(request),
      p_user_agent: request.headers.get("user-agent")?.slice(0, 256) ?? null,
    });
    if (error) console.error("[mail/attachments/attach] audit failed", error.code);
    return NextResponse.json({ ok: true, name: file.name, ...result });
  } catch (err) {
    return attachmentFailure("mail/attachments/attach", err);
  }
}
