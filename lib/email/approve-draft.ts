import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { EmailProvider } from "@/lib/email/providers/types";
import { checkInput, SENDING_SWITCHED_OFF, type CompanyEmailInput, type CompanyEmailResult } from "@/lib/email/send-company-email";
import { attemptKey } from "@/lib/email/chase/attempt";
import { checkQueuedDraft, draftRecipients } from "@/lib/email/queued-draft-check";
import { recordSendAudit } from "@/lib/email/chase/send-audit";
import { customerStatement, STATEMENT_PREFIX } from "@/lib/email/customer-statement";
import { isStatementWithPdf, STATEMENT_WITH_PDF_TEXT } from "@/lib/email/statement-pdf-draft";
import { reminderCandidates, type ReminderInvoiceRow } from "@/lib/email/schedules/reminders";
import { loadCompanyName, loadTemplateOverride } from "@/lib/email/schedules/store";
import { renderInvoiceReminder } from "@/lib/email/schedules/render";
import { fmtDate, toDateInput } from "@/lib/dates";
import { gbp, fromPence, toPence } from "@/lib/money";
import { localDate } from "@/lib/email/schedules/due";
import { followupFacts } from "@/lib/email/quote-followup/run";
import { FOLLOWUP_REFUSAL, quoteFollowupVerdict } from "@/lib/email/quote-followup/rules";

type Draft = { id: string; organization_id: string; to_email: string; subject: string; body: string; status: string; related_to_type: string; related_to_id: string | null; drafted_by: string | null };
/** `provider: "resend"` is an admin's explicit choice for ONE message whose send failed for certain (never automatic); `isAdmin` comes from the session. */
export type DraftApproval = { org: string; user: string; draftId: string; subject: string; body: string; to: string; provider?: "resend"; isAdmin?: boolean };
/** `resend`: Resend built from this deployment's own configuration (null: not configured). Only used for an explicit choice. */
export type DraftApprovalDeps = { db: SupabaseClient; resend?: (org: string) => Promise<EmailProvider | null>; provider: (org: string) => Promise<EmailProvider | null | "refused">; send: (input: CompanyEmailInput, provider: EmailProvider) => Promise<CompanyEmailResult> };

/** attemptKey for a draft with no record: earlier certain failures of the same general e-mail (no record, same subject) give a new
 * key, so approving it again after a failure is a fresh attempt rather than a replay of the failed one. Any read error: the base key. */
/**
 * Puts a draft this approval claimed ("sending") back to "drafted". True only when exactly that row went back. A failed or empty update
 * can leave it stuck in "sending", where the e-mail may yet be in someone's hands: the manual ways must not come back then.
 */
async function restoreDraft(db: SupabaseClient, org: string, id: string): Promise<boolean> {
  const { data, error } = await db.from("email_history").update({ status: "drafted" }).eq("id", id).eq("organization_id", org).eq("status", "sending").select("id");
  return !error && data?.length === 1;
}
const NOT_RESTORED = "Nothing was sent, but the draft couldn't be put back in the queue. Reload and check Email history before doing anything else.";

async function recordlessAttemptKey(db: SupabaseClient, org: string, draft: Draft): Promise<string> {
  const base = `approve-draft:${draft.id}`;
  try {
    const { data, error } = await db.from("email_history").select("id").eq("organization_id", org).is("related_to_id", null).eq("related_to_type", draft.related_to_type).eq("subject", draft.subject).eq("status", "failed").neq("id", draft.id);
    return error || !Array.isArray(data) || data.length === 0 ? base : `${base}:r${data.length}`;
  } catch { return base; }
}

/** Reuses #233's reviewed-text compare/claim and stable-ledger pattern, on the existing generic Approvals queue. No new schema.
 * Inputs: the reviewed draft (id, subject, body, to) from the person's explicit Approve click; output: an HTTP status and body.
 * Sends only the stored text to the stored address after the current-data check, twice (before and after the claim). Must not change:
 * a draft that changed, an unknown outcome, or a failed check sends nothing; a chase step's draft keeps its own controls; a statement that was
 * sent with its PDF (isStatementWithPdf), back here because it was settled as not sent, is refused: the draft holds only its text. */
export async function approveDraft(input: DraftApproval, deps: DraftApprovalDeps): Promise<{ status: number; body: { status: string; error?: string; history_id?: string; provider?: "microsoft" | "resend"; manual?: true } }> {
  // manual: true only when this draft is known to still be a draft and nothing went (refused for certain), so the page may offer the
  // manual ways (Copy / Open in email app). Never for "already sent or being sent", an unknown outcome or a draft that is gone: another
  // person may have sent it, and a manual send would reach the customer twice.
  const fail = (status: number, error: string, manual = false) => ({ status, body: { status: "failed", error, ...(manual ? { manual: true as const } : {}) } });
  const { db } = deps;
  if (input.provider === "resend" && !input.isAdmin) return fail(403, "Only an admin can choose another provider for a failed email.");
  const { data: row, error } = await db.from("email_history").select("id, organization_id, to_email, subject, body, status, related_to_type, related_to_id, drafted_by").eq("id", input.draftId).eq("organization_id", input.org).maybeSingle();
  const draft = row as Draft | null;
  if (error || !draft || draft.organization_id !== input.org) return fail(404, "Draft not found.");
  if (draft.status === "unknown" || draft.status === "sending") return fail(409, "This email's outcome is not known yet. It is held for checking: it will not be retried or sent another way until a person has checked Email history and settled it.");
  if (draft.status !== "drafted" || input.subject !== draft.subject || input.body !== draft.body || input.to !== draft.to_email) return fail(409, "The draft changed. Reload and review it before sending.", draft.status === "drafted");
  if (isStatementWithPdf(draft.related_to_id)) return fail(409, STATEMENT_WITH_PDF_TEXT);
  // The same current-data check runs before the claim and again after it (a customer address or balance changed in between voids it).
  type Verified = { kind: CompanyEmailInput["kind"] } | { out: ReturnType<typeof fail> };
  const verify = async (): Promise<Verified> => {
  try {
    // A general draft may have no record at all (related_to_id null): it is never a statement.
    const related = draft.related_to_id ?? "";
    if (draft.related_to_type === "general" && related.startsWith(STATEMENT_PREFIX)) {
      const customerId = related.slice(STATEMENT_PREFIX.length).split(":")[0];
      const current = await customerStatement(db, input.org, customerId);
      if (current.recordId !== draft.related_to_id || current.to !== draft.to_email) return { out: fail(409, "The customer balance or address changed. Make a new statement and review it.") };
      return { kind: "statement" as const };
    } else if (draft.related_to_type === "invoice" && draft.drafted_by === null && related) {
      // Existing chase drafts retain their own pause/claim workflow in #233; this only handles the baseline scheduled reminders.
      const chase = await db.from("chase_sends").select("id").eq("draft_history_id", draft.id).eq("organization_id", input.org).limit(1);
      if (!chase.error || !["42P01", "PGRST205", "PGRST204"].includes(chase.error.code)) return { out: fail(409, "Use the existing chase approval controls for this reminder.") };
      const { data: invoice, error: invoiceError } = await db.from("invoices").select("id, organization_id, invoice_ref, customer, total, amount_paid, credited_amount, refunded_amount, status, due_date, payment_unverified").eq("id", related).eq("organization_id", input.org).maybeSingle();
      if (invoiceError || !invoice) return { out: fail(404, "Invoice not found.") };
      const current = reminderCandidates([invoice as ReminderInvoiceRow], toDateInput(new Date()))[0];
      if (!current) return { out: fail(409, "This invoice is no longer overdue or needs checking. Do not send this reminder.") };
      const { data: customers, error: customerError } = await db.from("customers").select("name, email, contact_name").eq("organization_id", input.org).ilike("name", current.customer.replace(/[\\%_]/g, "\\$&")).limit(2);
      if (customerError || customers?.length !== 1 || String(customers[0].email).trim().toLowerCase() !== draft.to_email.toLowerCase()) return { out: fail(409, "Check this reminder's customer and email address before sending it manually.", true) };
      const [companyName, override] = await Promise.all([loadCompanyName(db, input.org), loadTemplateOverride(db, input.org, "invoice_reminder")]);
      const received = Number(current.amount_paid) || 0;
      const rendered = renderInvoiceReminder({ reference: current.invoice_ref ?? "", total: gbp(fromPence(toPence(current.balance) + toPence(received)), 2), dueDate: fmtDate(current.due_date), daysOverdue: current.daysOverdue, companyName, customerName: current.customer, contactName: customers[0].contact_name, amountPaid: received, paidText: gbp(received, 2), balanceText: gbp(current.balance, 2) }, override);
      if (rendered.text !== draft.body || rendered.subject !== draft.subject) return { out: fail(409, "The invoice, date, template or draft changed. Regenerate the reminder, or review and send it manually.", true) };
      return { kind: "invoice_reminder" as const };
    }
    // Quote follow-up draft (SQL proposal p201): re-check the quote as it is NOW before anything is sent (accepted, rejected, expired,
    // undelivered or answered since the draft was made, or perhaps sent in another quote's e-mail: refused). EVERY quote draft is looked up, whoever drafted it. Only a table that is
    // definitely missing (p201 not applied, so no follow-up draft can exist) lets a quote draft carry on as an ordinary one; any other
    // failure to look it up refuses the send (fail closed).
    if (draft.related_to_type === "quote" && related) {
      const followup = await db.from("quote_followup_sends").select("id").eq("draft_history_id", draft.id).eq("organization_id", input.org).limit(1);
      if (followup.error && !["42P01", "PGRST205"].includes(String(followup.error.code))) return { out: fail(409, "This quote e-mail couldn't be checked against its follow-up record. Nothing was sent. Try again; do not send it by hand until it can be checked.") };
      if (!followup.error && (followup.data ?? []).length > 0) {
        const { data: quote, error: quoteError } = await db.from("quotes").select("id, status, valid_until, sent_at, total_value").eq("id", related).eq("organization_id", input.org).maybeSingle();
        if (quoteError || !quote) return { out: fail(404, "Quote not found.") };
        const q = quote as { id: string; status: string | null; valid_until: string | null; sent_at: string | null };
        const { data: sched } = await db.from("email_schedules").select("timezone").eq("organization_id", input.org).eq("kind", "quote_followup").maybeSingle();
        const facts = await followupFacts(db, input.org, [{ id: q.id, sent_at: q.sent_at }]);
        const zone = (sched as { timezone?: string } | null)?.timezone || "Europe/London";
        const verdict = quoteFollowupVerdict(q, { today: localDate(new Date(), zone), zone, afterDays: 0, undelivered: facts.undelivered.has(q.id), repliedAfterSent: facts.replied.has(q.id), alreadyDrafted: false, sentTogether: facts.together.has(q.id) });
        if (verdict !== "ok") return { out: fail(409, FOLLOWUP_REFUSAL[verdict]) };
      }
    }
    // PR 10: any other draft (a document, RFQ, job or general one saved while no provider was connected): its record and recipient
    // are checked against current data (lib/email/queued-draft-check.ts). A chase step's draft is refused there.
    const checked = await checkQueuedDraft(db, input.org, draft, process.env);
    return "kind" in checked ? { kind: checked.kind } : { out: fail(checked.status, checked.error, !checked.final) };
  } catch { return { out: fail(409, "The current customer or invoice data could not be checked. Nothing was sent.") }; }
  };
  const verified = await verify();
  if ("out" in verified) return verified.out;
  const kind = verified.kind;
  // "a@x, b@y" is several addresses: each is validated (checkInput) and all of them get the e-mail. The check below compares after the same split.
  const recipients = draftRecipients(draft.to_email);
  const key = draft.related_to_id
    ? await attemptKey(db, input.org, `approve-draft:${draft.id}`, draft.related_to_id, draft.id)
    : await recordlessAttemptKey(db, input.org, draft);
  const mail: CompanyEmailInput = { organizationId: input.org, userId: input.user, kind, to: recipients, subject: draft.subject, text: draft.body, recordType: draft.related_to_type, recordId: draft.related_to_id ?? undefined, idempotencyKey: key, requireLedger: true };
  const checked = checkInput(mail, process.env);
  const expected = [...new Set(recipients.map((address) => address.toLowerCase()))];
  if ("error" in checked && checked.code === "recipient_refused") return fail(403, SENDING_SWITCHED_OFF);
  if ("error" in checked || !("email" in checked) || checked.email.subject !== draft.subject || checked.email.to.join(",") !== expected.join(",")) return fail(400, "Save a valid subject, address and complete message before approving.", true);
  let provider: Awaited<ReturnType<DraftApprovalDeps["provider"]>>;
  if (input.provider === "resend") {
    // A draft with no record can't be matched to an earlier failed send, so it is never sent another way (it stays for manual sending).
    const earlier = draft.related_to_id
      ? await db.from("email_history").select("status").eq("organization_id", input.org).eq("related_to_id", draft.related_to_id).in("status", ["failed", "unknown"])
      : { data: [], error: null };
    const statuses = earlier.error ? ["unknown"] : (earlier.data ?? []).map((r: { status: string }) => r.status);
    if (statuses.includes("unknown")) return fail(409, "An earlier attempt has an unknown outcome. Check Email history first; nothing is sent another way until it is settled.");
    if (!statuses.includes("failed")) return fail(409, "Another provider can only be chosen for an email whose send failed.", true);
    try { provider = (await deps.resend?.(input.org)) ?? null; } catch { provider = null; }
    if (!provider) return fail(503, "Resend is not set up for this company, so it can't be used. The draft stays for manual sending.", true);
  } else {
    try { provider = await deps.provider(input.org); } catch { return fail(502, "Microsoft 365 needs attention. Nothing was sent and no other provider was used. An admin can choose Resend for this message if it is set up."); }
  }
  if (!provider || provider === "refused") return fail(503, "Sending is not set up here. The draft stays for manual sending.", true);
  const claim = db.from("email_history").update({ status: "sending" }).eq("id", draft.id).eq("organization_id", input.org).eq("status", "drafted").eq("subject", input.subject).eq("body", input.body).eq("to_email", input.to);
  const { data: claimed, error: claimError } = await (draft.related_to_id ? claim.eq("related_to_id", draft.related_to_id) : claim.is("related_to_id", null)).select("id");
  if (claimError || claimed?.length !== 1) return fail(409, "The draft changed or is already being sent. Reload before doing anything else.");
  // Last look before anything leaves: the claimed row must still be exactly what was reviewed. Any difference voids the approval.
  const { data: claimedRow, error: recheckError } = await db.from("email_history").select("to_email, subject, body, status").eq("id", draft.id).eq("organization_id", input.org).maybeSingle();
  const now = claimedRow as { to_email: string; subject: string; body: string; status: string } | null;
  if (recheckError || !now || now.status !== "sending" || now.to_email !== draft.to_email || now.subject !== draft.subject || now.body !== draft.body) {
    const restored = await restoreDraft(db, input.org, draft.id);
    await recordSendAudit(db, { outcome: "changed", historyId: draft.id, channel: "email-approve" });
    return restored ? fail(409, "The draft changed after you approved it. Nothing was sent. Review it and approve again.", true) : fail(409, NOT_RESTORED);
  }
  const again = await verify();
  if ("out" in again || again.kind !== kind) {
    const restored = await restoreDraft(db, input.org, draft.id);
    await recordSendAudit(db, { outcome: "changed", historyId: draft.id, channel: "email-approve" });
    if (!restored) return fail(409, NOT_RESTORED);
    return "out" in again ? again.out : fail(409, "The customer or invoice changed after you approved it. Nothing was sent.", true);
  }
  if (input.provider === "resend") await recordSendAudit(db, { outcome: "provider_override", historyId: draft.id, channel: "email-approve", provider: "resend" });
  let answer: CompanyEmailResult;
  try { answer = await deps.send(mail, provider); } catch { answer = { ok: false, code: "provider_error", error: "Outcome unknown. Check Email history; do not resend.", uncertain: true }; }
  if (answer.ok && answer.mode === "sent" && answer.historyId) {
    const { error: removeError } = await db.from("email_history").delete().eq("id", draft.id).eq("organization_id", input.org).eq("status", "sending");
    // The sent history/ledger keeps the exact text and approving user. A failed cleanup must never trigger another send.
    // provider: which one accepted it, so the page can say where a bounce goes (nothing reads bounces yet).
    const sentBy = answer.provider === "microsoft" || answer.provider === "resend" ? { provider: answer.provider } : {};
    return { status: 200, body: { status: "sent", history_id: answer.historyId, ...sentBy, ...(removeError ? { error: "Sent, but queue cleanup needs checking. Do not resend." } : {}) } };
  }
  const uncertain = answer.ok || answer.uncertain;
  // The settle is counted like every other write here: no error but no row changed (someone else moved it) is not "settled" either.
  const { data: settledRows, error: settleWriteError } = await db.from("email_history").update({ status: uncertain ? "unknown" : "drafted" }).eq("id", draft.id).eq("organization_id", input.org).eq("status", "sending").select("id");
  const settleError = Boolean(settleWriteError) || settledRows?.length !== 1;
  // Failed (the provider refused it for certain) and unknown (held) both leave an audit row: ids and codes only. A lost audit write changes nothing else.
  await recordSendAudit(db, { outcome: uncertain || settleError ? "unknown" : "failed", historyId: draft.id, channel: "email-approve", code: answer.ok ? "unexpected_ok" : answer.code, provider: provider.name });
  const status = uncertain || settleError || answer.ok ? 502 : answer.code === "rate_limited" ? 429 : answer.code === "invalid" ? 400 : answer.code === "recipient_refused" ? 403 : answer.code === "no_provider" ? 503 : 502;
  // A certain refusal settled back to a draft (not rate-limited: try again shortly) may be sent by hand; an unknown outcome never. Decided
  // by what happened (the provider refused it for certain and the draft is back), not by the status code: a plain provider refusal is a 502.
  const refusedForCertain = !uncertain && !settleError && !answer.ok && answer.code !== "rate_limited";
  return fail(status, uncertain || settleError ? "Outcome unknown. Check Email history; do not resend." : !answer.ok ? answer.error : "Sending stopped. Check the draft before retrying.", refusedForCertain);
}
