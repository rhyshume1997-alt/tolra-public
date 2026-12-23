"use client";

import { toast } from "sonner";

import type { SendEmailRequest } from "@/components/email/send-email-button";
import { emailProviderAnswer, sendPath } from "@/lib/email/provider-connected";
import { renderTemplate } from "@/lib/email/templates/defaults";
import { loadTemplateOverride } from "@/lib/email/templates/store";
import { supabase } from "@/lib/supabase";

/**
 * The send buttons of a customer document (invoice "Send to Customer" / "Issue & send", quote "Yes, send"): which way they go.
 *
 * Inputs: the send box request for the document (without its mail-app fields), `oneClick` (the explicit "Email now" / "Email it now"
 * buttons, shown only without a provider), `demo`, the screen's own mail-app way (`mailApp`: mail draft, PDF download, "has it gone?")
 * and how to open and close its send box. Output: the send box opened, or the mail app.
 *   - A mail provider connected (lib/email/provider-connected.ts), or oneClick: the in-app send box (To, Subject, Message, PDF
 *     attached). NOTHING IS SENT HERE: the box sends only when the person clicks its Send button, and the request's onSent (which
 *     records the document as sent) runs only once the provider accepted it. With a provider, "Open in my mail app" shows only after
 *     a failed send.
 *   - Otherwise (no provider, an unsaved document, the demo): the mail app with the company's template, as before.
 * Must not change: this never calls the send route and never records anything as sent.
 */
export async function openDocumentSend(input: {
  request: Omit<SendEmailRequest, "recordId" | "onOpenMailApp" | "mailAppOnlyAfterError"> & { recordId?: string };
  oneClick: boolean;
  demo: boolean;
  /** The screen's mail-app way; `to` is the address as the person left it in the send box (absent: the one on file). */
  mailApp: (subject: string, body: string, to?: string) => Promise<void>;
  /** Told when the company can't send from Tolra yet (no Microsoft 365, and Resend isn't set up for its domain). Default: setupSendingHint. */
  onSetupNeeded?: () => void;
  openBox: (request: SendEmailRequest) => void;
  closeBox: () => void;
  /** The signed-in company's id; absent: the session's company is read from the database (the template read always filters by company). */
  organizationId?: string;
}): Promise<void> {
  const { request, oneClick, mailApp } = input;
  const answer = oneClick ? null : await emailProviderAnswer();
  const connected = oneClick || Boolean(answer?.connected);
  if (!connected && answer?.setupNeeded) (input.onSetupNeeded ?? setupSendingHint)();
  if (sendPath({ connected, saved: Boolean(request.recordId), demo: input.demo }) === "mail_app" || !request.recordId) {
    // Wording the caller wrote itself (several invoices in one e-mail) is used here too, as it is in the send box.
    if (request.initial) { await mailApp(request.initial.subject, request.initial.body); return; }
    const email = renderTemplate(request.templateKey, request.vars, await loadTemplateOverride(supabase, request.templateKey, input.organizationId));
    await mailApp(email.subject, email.text);
    return;
  }
  input.openBox({
    ...request,
    recordId: request.recordId,
    mailAppOnlyAfterError: !oneClick,
    onOpenMailApp: (subject, body, to) => { input.closeBox(); void mailApp(subject, body, to); },
  });
}

/**
 * For the send box's `unchanged`: true while the row's updated_at is still the one the PDF was made from. A row that can't be read, or
 * no known updated_at, counts as unchanged only when there is nothing to compare (the send route still checks the document itself).
 */
export function unchangedSince(table: "invoices" | "quotes" | "sales_orders" | "delivery_notes" | "purchase_orders", id: string, updatedAt: string | undefined): (() => Promise<boolean>) | undefined {
  if (!updatedAt || !supabase) return undefined;
  const client = supabase;
  return async () => {
    const { data, error } = await client.from(table).select("updated_at").eq("id", id).maybeSingle();
    if (error || !data) return false;
    return new Date(String((data as { updated_at?: unknown }).updated_at)).getTime() === new Date(updatedAt).getTime();
  };
}

/** unchangedSince for a document that can still be edited (a draft); a sent or issued one is locked, so there is nothing to check. */
export function draftUnchanged(table: "invoices" | "quotes", row: { id?: string; rawStatus?: string; updatedAt?: string }) {
  return row.id && row.rawStatus === "draft" ? unchangedSince(table, row.id, row.updatedAt) : undefined;
}

let setupHintShown = false;

/** "Set up sending", once per page load: the company can't send from Tolra yet, so the mail app opens as before. */
export function setupSendingHint() {
  if (setupHintShown) return;
  setupHintShown = true;
  toast.info("Set up sending: connect your company's Microsoft 365 mailbox in Admin > Integrations to send from inside Tolra. Until then your own mail app opens.");
}
