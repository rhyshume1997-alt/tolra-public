import { NextResponse } from "next/server";
import { z } from "zod";

import { replyRecipients, replyToMessage } from "@/lib/m365/graph";
import { INBOX_FLOW_OFF, REPLY_ROLES, allRecipientsAllowed, graphFailure, mailGuard, mailKey, needsInboxFlow, sendAndLog } from "@/lib/m365/route";
import { isErrorResponse, jsonError, readJson } from "@/lib/server/auth";

const schema = z.object({
  inboundEmailId: z.string().uuid(),
  comment: z.string().trim().min(1).max(10000),
  // The exact addresses the person saw (and may have edited) in the dialog: sent to only these, each checked first (Codex #769).
  to: z.array(z.string().trim().toLowerCase().email().max(320)).min(1).max(10).optional(),
  // The person's Subject box; else "Re: <the e-mail's subject>".
  subject: z.string().trim().min(1).max(200).optional(),
});

async function storedMail(ctx: Exclude<Awaited<ReturnType<typeof mailGuard>>, Response>, inboundEmailId: string) {
  const { data } = await ctx.auth.supabase
    .from("inbound_emails")
    .select("graph_message_id, subject, rfq_id")
    .eq("id", inboundEmailId)
    .eq("organization_id", ctx.auth.profile.organization_id)
    .maybeSingle();
  return data;
}

/**
 * GET ?inboundEmailId=: who a reply would go to (Reply-To, else the sender) and its default subject, so the dialog shows exactly that
 * before anything is sent. Read only; the same people as POST.
 */
export async function GET(request: Request) {
  const ctx = await mailGuard(request, REPLY_ROLES);
  if (isErrorResponse(ctx)) return ctx;
  // New with the Clarify To box: only with inbox-flow:on, for admin and office alike.
  if (await needsInboxFlow(ctx.auth, true)) return jsonError(INBOX_FLOW_OFF, 404);
  const id = z.string().uuid().safeParse(new URL(request.url).searchParams.get("inboundEmailId"));
  if (!id.success) return jsonError("Invalid request", 400);
  const mail = await storedMail(ctx, id.data);
  if (!mail) return jsonError("Message not found", 404);
  try {
    const to = await replyRecipients(mail.graph_message_id, ctx.config);
    return NextResponse.json({ to, subject: `Re: ${mail.subject ?? ""}`.trim().slice(0, 200) }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return graphFailure("mail/reply", err);
  }
}

/** Replies to a stored inbound message, from the connected mailbox. */
export async function POST(request: Request) {
  // Admin and office (office needs proposal p188 in the database; until then it is refused there, nothing sent).
  const ctx = await mailGuard(request, REPLY_ROLES);
  if (isErrorResponse(ctx)) return ctx;

  const json = await readJson(request, 32 * 1024);
  if (!json.ok) return json.response;
  const parsed = schema.safeParse(json.data);
  if (!parsed.success) return jsonError("Invalid request", 400);
  const { inboundEmailId, comment, to } = parsed.data;
  // An admin's plain reply works as on main; office, or a chosen To/Subject, only with inbox-flow:on.
  if (await needsInboxFlow(ctx.auth, Boolean(to || parsed.data.subject))) return jsonError(INBOX_FLOW_OFF, 404);

  const mail = await storedMail(ctx, inboundEmailId);
  if (!mail) return jsonError("Message not found", 404);

  // Who Microsoft's own reply goes to (Reply-To, else the sender), always asked for now: the documented behaviour of `toRecipients` on
  // /reply is to add to it, and nobody can prove from here that it replaces it (Neon #769), so we never rely on replacing.
  let original: string[];
  try {
    original = await replyRecipients(mail.graph_message_id, ctx.config);
  } catch (err) {
    return graphFailure("mail/reply", err);
  }
  // The addresses the person was shown and sent (`to`) must contain every one of those: they can add people, not take the customer
  // off. Then the set that is checked, logged, keyed and sent is the same set whether Microsoft adds or replaces.
  const chosen = to ? [...new Set(to)] : original;
  const dropped = original.filter((address) => !chosen.includes(address));
  if (dropped.length) return jsonError(`This reply also goes to ${dropped.join(", ")}. Keep it in To.`, 422);
  const recipients = chosen;
  if (!(await allRecipientsAllowed(ctx.auth, recipients))) return jsonError("Recipient not allowed", 403);

  const subject = parsed.data.subject ?? `Re: ${mail.subject ?? ""}`.trim().slice(0, 200);
  return sendAndLog(
    ctx,
    request,
    "mail/reply",
    { kind: "reply", key: mailKey("reply", to ? [inboundEmailId, ...[...recipients].sort()] : inboundEmailId, subject, comment), recipients, subject, body: comment, rfqId: mail.rfq_id },
    // With nobody added, Microsoft's own default is used; with people added, the full list (the original's addresses plus the extra ones),
    // so the result is the same list that was checked and logged whether Microsoft adds to or replaces its default.
    () => replyToMessage(mail.graph_message_id, comment, ctx.config, recipients.length > original.length ? recipients : undefined, parsed.data.subject ? subject : undefined),
  );
}
