/**
 * BOUNDARY (module 4, Invoices): the customer's statement of account as a PDF.
 * GET ?customer_id=: the figures the browser prints (lib/email/customer-statement.ts), read through the caller's own session. Writes nothing.
 * POST: sends one statement e-mail with its PDF. A PERSON PRESSED SEND in the box where they read it (components/customers/customer-statement-actions);
 * nothing else calls this. POST /api/email/statement (the draft for Approvals, which can't hold a file) is separate and unchanged.
 * Must not change: the same checks as POST /api/email/send. Same origin; office and admin of the company only; never a support session; the customer
 * must be this company's and its name not shared; recipients are the customer's address on file, the company's own people or EMAIL_RECIPIENT_DOMAINS;
 * the PDF is at most 5 MB, starts with %PDF-, has this statement's own file name and carries its version; the figures are read again here and must
 * still be the ones the person saw; one e-mail per idempotency key in the send ledger; without an authorised provider nothing is sent or saved.
 */
import { NextResponse } from "next/server";
import { z } from "zod";

import { MAX_PDF_BYTES } from "@/lib/email/attachment-check";
import { recordSendAudit } from "@/lib/email/chase/send-audit";
import { customerStatementDocument } from "@/lib/email/customer-statement";
import { resendAllowedFor } from "@/lib/email/provider-status";
import { type CompanyEmailResult, EMAIL_SEND_ROLES, IDEMPOTENCY_KEY, cleanAddress, onRecipientAllowlist, sendCompanyEmail, stripHeader } from "@/lib/email/send-company-email";
import { StatementError } from "@/lib/invoices/customer-statement-figures";
import { forbiddenOrigin, isErrorResponse, jsonError, readJson, requireProfile, sameOrigin } from "@/lib/server/auth";

const MAX_BODY_BYTES = 7_200_000;
const customerIdSchema = z.string().uuid();
const schema = z.object({
  customer_id: customerIdSchema,
  to: z.array(z.string().trim().max(254)).min(1).max(5),
  subject: z.string().min(1).max(200).refine((value) => value === stripHeader(value), "Review a subject without extra spaces or line breaks."),
  text: z.string().min(1).max(20_000),
  // A statement always goes with its PDF.
  attachment: z.object({ filename: z.string().trim().min(1).max(120).regex(/\.pdf$/i), content_base64: z.string().min(8).max(7_000_000) }),
  /** The version of the figures the person saw and the PDF was made from. */
  version: z.string().regex(/^[0-9a-f]{64}$/),
  idempotency_key: z.string().regex(IDEMPOTENCY_KEY),
});

const STATUS: Record<Extract<CompanyEmailResult, { ok: false }>["code"], number> = {
  invalid: 400, recipient_refused: 403, rate_limited: 429, no_provider: 503, provider_error: 502,
};
const NO_STORE = { headers: { "Cache-Control": "no-store" } };

/** Why the statement couldn't be made, in the person's words; anything unexpected says only that. */
function statementProblem(err: unknown) {
  if (err instanceof StatementError) return jsonError(err.message.replace("Nothing was drafted.", "No statement was made."), err.status);
  return jsonError("The statement couldn't be made. Try again.", 502);
}

export async function GET(request: Request) {
  const auth = await requireProfile([...EMAIL_SEND_ROLES]);
  if (isErrorResponse(auth)) return auth;
  const customerId = customerIdSchema.safeParse(new URL(request.url).searchParams.get("customer_id"));
  if (!customerId.success) return jsonError("Invalid request", 400);
  try {
    const { figures, filename, version } = await customerStatementDocument(auth.supabase, auth.profile.organization_id, customerId.data);
    return NextResponse.json({ figures, filename, version }, NO_STORE);
  } catch (err) { return statementProblem(err); }
}

export async function POST(request: Request) {
  if (!sameOrigin(request)) return forbiddenOrigin();
  const auth = await requireProfile([...EMAIL_SEND_ROLES]);
  if (isErrorResponse(auth)) return auth;
  if (auth.session?.support) return jsonError("Support access can't send e-mail.", 403);
  const { supabase, profile, user } = auth;

  const json = await readJson(request, MAX_BODY_BYTES);
  if (!json.ok) return json.response;
  const parsed = schema.safeParse(json.data);
  if (!parsed.success) return jsonError("Invalid request", 400);
  const input = parsed.data;
  const to = input.to.map(cleanAddress);
  if (to.includes(null)) return jsonError("One of the e-mail addresses isn't valid.", 400);
  const recipients = to as string[];

  let statement: Awaited<ReturnType<typeof customerStatementDocument>>;
  try {
    statement = await customerStatementDocument(supabase, profile.organization_id, input.customer_id);
  } catch (err) { return statementProblem(err); }

  // The customer's address on file, the company's own people, or the allowlist: the rule of POST /api/email/send.
  const allowed = new Set<string>(statement.figures.email ? [statement.figures.email] : []);
  const outside = () => recipients.filter((address) => !allowed.has(address) && !onRecipientAllowlist(address, process.env.EMAIL_RECIPIENT_DOMAINS));
  if (outside().length) {
    const { data: people } = await supabase.from("user_profiles").select("email, workshop_email").eq("organization_id", profile.organization_id);
    for (const person of (people ?? []) as Array<{ email?: unknown; workshop_email?: unknown }>) {
      for (const address of [cleanAddress(person.email), cleanAddress(person.workshop_email)]) if (address) allowed.add(address);
    }
  }
  if (outside().length) return jsonError("This can only be sent to the customer's e-mail address on file or to your own team. Update the customer's e-mail first.", 403);

  const content = Buffer.from(input.attachment.content_base64, "base64");
  if (content.length > MAX_PDF_BYTES) return jsonError("The PDF is larger than 5 MB, too large to attach.", 413);
  if (content.subarray(0, 5).toString("latin1") !== "%PDF-") return jsonError("The attachment isn't a PDF.", 400);
  // A payment, a new invoice, a changed address or a new day since the box was opened: the PDF is out of date.
  if (input.version !== statement.version) return NextResponse.json({ status: "changed", error: "This customer's account changed since you opened this box, so nothing was sent. Close it and open it again." }, { status: 409 });
  if (input.attachment.filename !== statement.filename || !content.includes(statement.version, 0, "latin1")) return jsonError("The attachment isn't this customer's statement.", 400);

  const result = await sendCompanyEmail(
    {
      organizationId: profile.organization_id, userId: user.id, kind: "statement", to: recipients, subject: input.subject, text: input.text,
      recordType: "general", recordId: statement.recordId, attachments: [{ filename: statement.filename, content, contentType: "application/pdf" }],
      idempotencyKey: input.idempotency_key, requireLedger: true, refuseWithoutProvider: true,
    },
    { db: supabase, resendAllowed: (org) => resendAllowedFor(org) },
  );
  if (!result.ok) {
    await recordSendAudit(supabase, { outcome: result.uncertain ? "unknown" : "failed", historyId: input.customer_id, entityTable: "customers", channel: "email-send", code: result.code });
    return NextResponse.json({ status: "failed", error: result.error, code: result.code, ...(result.uncertain ? { held: true } : {}) }, { status: STATUS[result.code] });
  }
  return NextResponse.json({ status: result.mode, provider: result.provider, history_id: result.historyId ?? null, sent_from: result.sentFrom ?? null }, NO_STORE);
}
