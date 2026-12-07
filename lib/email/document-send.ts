"use client";

import type { SendEmailRequest } from "@/components/email/send-email-button";
import { emailProviderConnected, sendPath } from "@/lib/email/provider-connected";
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
  mailApp: (subject: string, body: string) => Promise<void>;
  openBox: (request: SendEmailRequest) => void;
  closeBox: () => void;
}): Promise<void> {
  const { request, oneClick, mailApp } = input;
  const connected = oneClick || (await emailProviderConnected());
  if (sendPath({ connected, saved: Boolean(request.recordId), demo: input.demo }) === "mail_app" || !request.recordId) {
    const email = renderTemplate(request.templateKey, request.vars, await loadTemplateOverride(supabase, request.templateKey));
    await mailApp(email.subject, email.text);
    return;
  }
  input.openBox({
    ...request,
    recordId: request.recordId,
    mailAppOnlyAfterError: !oneClick,
    onOpenMailApp: (subject, body) => { input.closeBox(); void mailApp(subject, body); },
  });
}
