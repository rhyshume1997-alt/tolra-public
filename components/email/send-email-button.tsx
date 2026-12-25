"use client";

import { useEffect, useRef, useState } from "react";
import { Mail } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { type TemplateKey, type TemplateVars, renderTemplate } from "@/lib/email/templates/defaults";
import { loadTemplateOverride } from "@/lib/email/templates/store";
import { invoicePdfsTooBig } from "@/lib/email/attachment-check";
import { MORE_FIELDS, canShareEmail, manyWords } from "@/lib/email/more-documents";
import { recordsSent } from "@/lib/email/provider-connected";
import { startPdfRenderer } from "@/lib/pdf-code";
import { supabase } from "@/lib/supabase";

/** credit_note (PR 11): an issued credit note; its e-mail history row is "general" (email_history's related types have no credit note). */
/** sales_order (PR 12): the order acknowledgement sent after acceptance. */
/** complaint (p198): a reply to a customer complaint or return; no PDF, and its e-mail history row is "general". */
export type SendEmailKind = "quote" | "invoice" | "purchase_order" | "delivery_note" | "credit_note" | "sales_order" | "complaint";

/** What the dialog sends: the document, who to, the template and its values, and (optionally) how to build the PDF. */
export type SendEmailRequest = {
  kind: SendEmailKind;
  recordId: string;
  templateKey: TemplateKey;
  to: string | null | undefined;
  vars: TemplateVars;
  /** Text the person already wrote (the delivery note's e-mail editor): used instead of the template. */
  initial?: { subject: string; body: string };
  /** Builds the document's PDF (the same element the Download button renders); attached when given. */
  pdf?: { filename: string; build: () => Promise<Blob> };
  /**
   * More documents of the same kind and the same customer (supplier) in the same e-mail (lib/email/more-documents says which kinds may): the first
   * is recordId and pdf. Every PDF goes, so there is no tick to leave one out, and the server checks each document as it does the first. Not with `pack`.
   */
  also?: Array<{ recordId: string; pdf: { filename: string; build: () => Promise<Blob> } }>;
  /** The old way, kept as a secondary link: opens the person's own mail app (and, on the pages that did it, downloads the PDF). `to` is the
   * address as the person left it in the box. */
  onOpenMailApp?: (subject: string, body: string, to: string) => void;
  /**
   * Asked at Send, before the PDF is built: is the document still as it was when the box opened? false refuses the send ("changed, open
   * it again"), so the customer never gets a PDF made from details that are no longer the record's. Omitted: not checked.
   */
  unchanged?: () => Promise<boolean>;
  /** Called once the e-mail was actually sent (not for a draft, a failure or an unclear answer). */
  onSent?: () => void | Promise<void>;
  /**
   * In-app sending (a provider is connected): "Open in my mail app" is offered only after a send failed, as the way out. Omitted
   * (every caller before it): the link is always there, as before.
   */
  mailAppOnlyAfterError?: boolean;
  /**
   * Delivery notes (PR 9): the cert pack, under one "Attach the cert pack" tick (on by default). `pdfs`: more PDFs built here (the
   * Certificate of Conformity); `jobCerts`: the server also attaches the linked job's certificate files (it reads them itself).
   */
  pack?: {
    label: string; pdfs: Array<{ filename: string; build: () => Promise<Blob> }>; jobCerts: boolean;
    /** What the box was opened with (the job's number and how many certificates it listed): sent with the pack, and the server answers 409 if either has changed since. */
    expect?: { jobNo: string; certCount: number };
  };
  /** Shown instead of the pack's tick when the pack couldn't be offered because its certificates couldn't be looked up. */
  packNotice?: string;
};

/**
 * "uncertain": the provider may have sent it (a timeout or an answer that couldn't be trusted; the route answers held: true). It is
 * never recorded as sent, and sending again needs the person to confirm they checked Sent Items.
 */
export type SendOutcome = { kind: "sent"; provider?: SentProvider; sentFrom?: string } | { kind: "drafted" } | { kind: "uncertain"; message: string } | { kind: "error"; message: string };

export const UNCERTAIN_TEXT = "This e-mail may have been sent. Check Sent Items before sending it again.";
export const RESEND_CONFIRM_TEXT = "This e-mail may already have been sent. Have you checked Sent Items? Send it again anyway?";
export const CHANGED_TEXT = "This document was changed since you opened this box. Close it and open it again, so the PDF is up to date.";

/** The answer of POST /api/email/send in words for the person. */
export function sendOutcomeFrom(status: number, payload: { status?: string; error?: string; held?: boolean; provider?: string; sent_from?: string | null }): SendOutcome {
  if (status >= 200 && status < 300 && payload.status === "sent") {
    return payload.provider === "microsoft" || payload.provider === "resend" ? { kind: "sent", provider: payload.provider, ...(typeof payload.sent_from === "string" && payload.sent_from ? { sentFrom: payload.sent_from } : {}) } : { kind: "sent" };
  }
  if (status >= 200 && status < 300 && payload.status === "drafted") return { kind: "drafted" };
  if (payload.held === true) return { kind: "uncertain", message: UNCERTAIN_TEXT };
  // A success status with an answer we can't read: the server may well have sent it, so it is not "failed" (that would offer "Open in my mail app" and a double send).
  if (status >= 200 && status < 300) return { kind: "uncertain", message: UNCERTAIN_TEXT };
  // A gateway timeout, or a server error with no answer from the route at all: the e-mail may have gone, so it is not "failed".
  if (status === 408 || status === 504 || status === 524 || (status >= 500 && !payload.status && !payload.error)) return { kind: "uncertain", message: UNCERTAIN_TEXT };
  if (status === 401) return { kind: "error", message: "Your session has ended. Sign in again." };
  return { kind: "error", message: payload.error && payload.error !== "Forbidden" && payload.error !== "Invalid request" ? payload.error : status === 403 ? "You can't send this e-mail." : "Couldn't send the e-mail. Try again." };
}

/**
 * "Sent" means only that the provider accepted the e-mail. Nothing here reads bounces yet (Track A's p184 bounce flag comes later), so the
 * words never claim it was delivered or received, and say where a bounce goes: Microsoft sends from the company's own mailbox, so a bounce
 * comes back to its Outlook inbox; Resend sends from this deployment's EMAIL_FROM with no reply-to, so the bounce goes to Tolra's sender.
 */
export type SentProvider = "microsoft" | "resend";
export const SENT_TEXT = {
  microsoft: "Sent from your mailbox. If it bounces, the bounce comes back to your Outlook inbox.",
  resend: "Sent. Delivery isn't confirmed. If it bounces, Tolra's sender gets the bounce, not you.",
} as const;
export const OUTCOME_TEXT = { sent: "Sent. Delivery isn't confirmed.", drafted: "Saved as draft for Approvals" } as const;

export function outcomeText(outcome: { kind: "sent"; provider?: SentProvider; sentFrom?: string } | { kind: "drafted" }): string {
  if (outcome.kind === "sent" && outcome.provider) return outcome.sentFrom ? `${SENT_TEXT[outcome.provider]} (From: ${outcome.sentFrom}.)` : SENT_TEXT[outcome.provider];
  return OUTCOME_TEXT[outcome.kind];
}

/** Comma, semicolon or space separated addresses. */
export const splitAddresses = (value: string) => value.split(/[\s,;]+/).map((part) => part.trim()).filter(Boolean);

async function toBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

const newKey = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);

/**
 * Sends whose result isn't settled, per document, for as long as the page is open: an error keeps its idempotency key (so a retry after
 * reopening the box is the same e-mail to the ledger), and an uncertain answer is remembered so the reopened box says "may have been
 * sent" and asks before sending again. A sent or drafted answer clears it.
 */
const unsettled = new Map<string, { key: string; uncertain: boolean }>();
type SendRef = Pick<SendEmailRequest, "kind" | "recordId" | "also">;
const recordIds = (request: SendRef) => [request.recordId, ...(request.also ?? []).map((entry) => entry.recordId)];
/** One entry per set of documents: several in one e-mail are their own send, whatever order they are in. */
const sendKey = (request: SendRef) => `${request.kind}:${recordIds(request).sort().join("+")}`;

/** This send's own unsettled entry; and "may have been sent" when any of its documents was in another e-mail that ended that way. */
export function unsettledSend(request: SendRef) {
  const own = unsettled.get(sendKey(request)) ?? null;
  if (own?.uncertain) return own;
  const ids = recordIds(request);
  for (const [stored, entry] of unsettled) {
    if (!entry.uncertain || !stored.startsWith(`${request.kind}:`)) continue;
    if (stored.slice(request.kind.length + 1).split("+").some((id) => ids.includes(id))) return { key: own?.key ?? entry.key, uncertain: true };
  }
  return own;
}

export function rememberSend(request: SendRef, key: string, outcome: SendOutcome) {
  if (outcome.kind === "sent" || outcome.kind === "drafted") unsettled.delete(sendKey(request));
  else unsettled.set(sendKey(request), { key, uncertain: outcome.kind === "uncertain" || Boolean(unsettledSend(request)?.uncertain) });
}

/**
 * The send box's Send click, and nothing else: the only place the browser calls POST /api/email/send for a document. Builds the PDF
 * (when attached), sends, and calls request.onSent only when the provider accepted the e-mail (never for a draft, a failure or an
 * unclear answer). Never throws: every problem is an error outcome for the person.
 */
export async function sendFromBox(
  request: SendEmailRequest,
  fields: { to: string; subject: string; body: string; attach: boolean; attachPack?: boolean },
  idempotencyKey: string,
  fetcher: typeof fetch = fetch,
): Promise<SendOutcome> {
  const recipients = splitAddresses(fields.to);
  if (!recipients.length) return { kind: "error", message: "Enter an e-mail address to send to." };
  let posted = false;
  // The PDF library arrives while the document's records are read, not after them.
  if (request.also?.length || (fields.attach && request.pdf) || (fields.attachPack !== false && request.pack?.pdfs.length)) startPdfRenderer();
  try {
    if (request.unchanged && !(await request.unchanged())) return { kind: "error", message: CHANGED_TEXT };
    let attachment: { filename: string; content_base64: string } | undefined;
    let more: Record<string, Array<{ record_id: string; attachment: { filename: string; content_base64: string } }>> = {};
    if (request.also?.length) {
      const { kind } = request;
      if (!canShareEmail(kind)) throw new Error("These documents go one to an email, so nothing was sent.");
      if (request.pack) throw new Error("The cert pack goes with one delivery note at a time, so nothing was sent.");
      // Several documents: every PDF goes, or nothing does.
      const files = [request.pdf, ...request.also.map((entry) => entry.pdf)];
      const blobs: Blob[] = [];
      for (const file of files) if (file) blobs.push(await file.build());
      if (blobs.length !== files.length) throw new Error("One of the PDFs is missing, so nothing was sent. Close this box and try again.");
      const tooBig = invoicePdfsTooBig(blobs.reduce((sum, blob) => sum + blob.size, 0), manyWords(kind));
      if (tooBig) throw new Error(tooBig);
      const uploads = await Promise.all(blobs.map(async (blob, index) => ({ filename: files[index]!.filename, content_base64: await toBase64(blob) })));
      attachment = uploads[0];
      more = { [MORE_FIELDS[kind]]: request.also.map((entry, index) => ({ record_id: entry.recordId, attachment: uploads[index + 1] })) };
    } else if (fields.attach && request.pdf) {
      const blob = await request.pdf.build();
      if (blob.size > 5 * 1024 * 1024) throw new Error("The PDF is larger than 5 MB, too large to attach. Use Open in my mail app instead.");
      attachment = { filename: request.pdf.filename, content_base64: await toBase64(blob) };
    }
    const pack = fields.attachPack !== false && request.pack ? request.pack : null;
    const extra_attachments = pack?.pdfs.length
      ? await Promise.all(pack.pdfs.map(async (pdf) => ({ filename: pdf.filename, content_base64: await toBase64(await pdf.build()) })))
      : undefined;
    const include_job_certs = pack?.jobCerts ? true : undefined;
    const expected_pack = pack?.expect ? { job_no: pack.expect.jobNo, cert_count: pack.expect.certCount } : undefined;
    posted = true;
    const response = await fetcher("/api/email/send", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: request.kind, record_id: request.recordId, to: recipients, subject: fields.subject, text: fields.body, attachment, ...more, extra_attachments, include_job_certs, expected_pack, idempotency_key: idempotencyKey }),
    });
    const payload = (await response.json().catch(() => ({}))) as { status?: string; error?: string };
    const result = sendOutcomeFrom(response.status, payload);
    // The e-mail has gone: recording it must finish before the box says so, and a failure there never turns the answer into an error.
    if (recordsSent(result)) {
      try { await request.onSent?.(); } catch { /* the page reports its own recording problem */ }
    }
    return result;
  } catch (err) {
    // Once the request was sent, a dropped connection or a throw is an unknown outcome (the server may have sent it), never "not sent".
    if (posted) return { kind: "uncertain", message: UNCERTAIN_TEXT };
    return { kind: "error", message: err instanceof Error && err.message ? err.message : "Couldn't send the e-mail. Try again." };
  }
}

/**
 * The one-click send dialog: To (prefilled from the customer or supplier on file), subject and text from the company's template
 * (Settings > Email templates), the PDF attached, Send. The server sends from the company's Microsoft 365 mailbox when connected, else
 * Resend, else saves a draft for Approvals; the dialog says which ("Sent" / "Saved as draft for Approvals") or shows the error.
 * "Open in my mail app" keeps the old way.
 */
export function SendEmailDialog({ request, onClose }: { request: SendEmailRequest | null; onClose: () => void }) {
  const [to, setTo] = useState("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [attach, setAttach] = useState(true);
  const [attachPack, setAttachPack] = useState(true);
  const [sending, setSending] = useState(false);
  const [outcome, setOutcome] = useState<SendOutcome | null>(null);
  const edited = useRef(false);
  const key = useRef(newKey());
  const inFlight = useRef(false);

  useEffect(() => {
    if (!request) return;
    edited.current = false;
    // Closing and reopening the box for the same document keeps an unsettled send's key and its "may have been sent" notice.
    const open = unsettledSend(request);
    key.current = open?.key ?? newKey();
    setOutcome(open?.uncertain ? { kind: "uncertain", message: UNCERTAIN_TEXT } : null);
    setAttach(Boolean(request.pdf));
    setAttachPack(Boolean(request.pack));
    setTo(request.to ?? "");
    if (request.initial) {
      setSubject(request.initial.subject.replace(/[\r\n]+/g, " "));
      setBody(request.initial.body);
      return;
    }
    const first = renderTemplate(request.templateKey, request.vars);
    setSubject(first.subject);
    setBody(first.text);
    let live = true;
    void loadTemplateOverride(supabase, request.templateKey).then((override) => {
      if (!live || !override || edited.current) return;
      const email = renderTemplate(request.templateKey, request.vars, override);
      setSubject(email.subject);
      setBody(email.text);
    });
    return () => { live = false; };
  }, [request]);

  async function send() {
    if (!request || inFlight.current) return;
    // After "may have been sent", sending again is a deliberate second e-mail: it needs a confirm, and then a new key (the old one is
    // held by the ledger and would only answer "held" again).
    if (outcome?.kind === "uncertain") {
      if (!window.confirm(RESEND_CONFIRM_TEXT)) return;
      key.current = newKey();
    }
    inFlight.current = true;
    setSending(true);
    setOutcome(null);
    const result = await sendFromBox(request, { to, subject, body, attach, attachPack }, key.current);
    inFlight.current = false;
    setOutcome(result);
    rememberSend(request, key.current, result);
    // A definite answer ends this e-mail: a new click is a new e-mail. An unclear one keeps the key, so a retry can't send it twice.
    if (result.kind === "sent" || result.kind === "drafted") key.current = newKey();
    setSending(false);
  }

  return (
    <Dialog open={Boolean(request)} onOpenChange={(open) => { if (!open && !sending) onClose(); }}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Send by e-mail</DialogTitle>
          <DialogDescription>Sent from your company&apos;s e-mail. If sending isn&apos;t set up yet, it is saved as a draft in Approvals.</DialogDescription>
        </DialogHeader>
        {request ? (
          <SendEmailForm to={to} subject={subject} body={body} attach={attach} canAttach={Boolean(request.pdf) && !request.also?.length} pdfName={request.pdf?.filename}
            allAttached={request.also?.length && request.pdf ? [request.pdf.filename, ...request.also.map((entry) => entry.pdf.filename)] : undefined}
            sending={sending} outcome={outcome}
            onTo={(value) => { edited.current = true; setTo(value); }}
            onSubject={(value) => { edited.current = true; setSubject(value.replace(/[\r\n]+/g, " ")); }}
            onBody={(value) => { edited.current = true; setBody(value); }}
            onAttach={setAttach} onSend={() => void send()} onClose={onClose}
            packLabel={request.pack?.label} attachPack={attachPack} onAttachPack={setAttachPack} packNotice={request.pack ? undefined : request.packNotice}
            onOpenMailApp={request.onOpenMailApp ? () => request.onOpenMailApp?.(subject, body, to) : undefined}
            hideMailApp={/* never right after "may have been sent"; with a provider, only after an error */ outcome?.kind === "uncertain" ||(Boolean(request.mailAppOnlyAfterError) && outcome?.kind !== "error")}
            mailto={`mailto:${encodeURIComponent(splitAddresses(to).join(","))}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`} />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

/** The dialog's fields and buttons (no state of its own, so a test can render it). */
export function SendEmailForm(props: {
  to: string; subject: string; body: string; attach: boolean; canAttach: boolean; pdfName?: string; sending: boolean; outcome: SendOutcome | null;
  onTo: (value: string) => void; onSubject: (value: string) => void; onBody: (value: string) => void; onAttach: (value: boolean) => void;
  onSend: () => void; onClose: () => void; onOpenMailApp?: () => void; mailto: string;
  /** Leave out "Open in my mail app" (in-app sending, until a send has failed). */
  hideMailApp?: boolean;
  /** Several documents in one e-mail: every PDF that goes with it, listed (none can be left out here). */
  allAttached?: string[];
  /** A delivery note's cert pack tick: shown only with a label. */
  packLabel?: string; attachPack?: boolean; onAttachPack?: (value: boolean) => void;
  /** Said in place of the tick when the pack couldn't be offered because its certificates couldn't be looked up. */
  packNotice?: string;
}) {
  const done = props.outcome?.kind === "sent" || props.outcome?.kind === "drafted";
  return (
    <div className="grid gap-3">
      <label className="grid gap-1 text-xs font-semibold text-slate-700">To
        <Input type="text" inputMode="email" value={props.to} placeholder="No e-mail address on file: type one" disabled={props.sending || done} onChange={(event) => props.onTo(event.target.value)} />
      </label>
      <label className="grid gap-1 text-xs font-semibold text-slate-700">Subject
        <Input value={props.subject} maxLength={200} disabled={props.sending || done} onChange={(event) => props.onSubject(event.target.value)} />
      </label>
      <label className="grid gap-1 text-xs font-semibold text-slate-700">Message
        <Textarea className="min-h-48" value={props.body} disabled={props.sending || done} onChange={(event) => props.onBody(event.target.value)} />
      </label>
      {props.canAttach ? (
        <label className="flex items-center gap-2 text-sm text-slate-700">
          <input type="checkbox" checked={props.attach} disabled={props.sending || done} onChange={(event) => props.onAttach(event.target.checked)} />
          Attach {props.pdfName ?? "the PDF"}
        </label>
      ) : null}
      {props.allAttached?.length ? (
        <div className="text-sm text-slate-700" data-testid="attached-pdfs">
          <p className="font-semibold">{props.allAttached.length} PDFs attached</p>
          <ul className="mt-1 flex max-h-20 flex-wrap gap-x-4 gap-y-0.5 overflow-y-auto" aria-label="Attached PDFs">
            {props.allAttached.map((name) => <li key={name}>{name}</li>)}
          </ul>
        </div>
      ) : null}
      {props.packLabel ? (
        <label className="flex items-center gap-2 text-sm text-slate-700">
          <input type="checkbox" checked={props.attachPack !== false} disabled={props.sending || done} onChange={(event) => props.onAttachPack?.(event.target.checked)} />
          {props.packLabel}
        </label>
      ) : null}
      {props.packNotice && !props.packLabel ? <p role="status" data-testid="cert-pack-notice" className="rounded-md border border-amber-200 bg-amber-50 p-2 text-sm text-amber-900">{props.packNotice}</p> : null}
      {props.outcome ? (
        <p role={props.outcome.kind === "error" || props.outcome.kind === "uncertain" ? "alert" : "status"} className={`rounded-md border p-2 text-sm ${props.outcome.kind === "error" ? "border-red-200 bg-red-50 text-red-800" : props.outcome.kind === "uncertain" ? "border-amber-200 bg-amber-50 text-amber-900" : "border-emerald-200 bg-emerald-50 text-emerald-800"}`}>
          {props.outcome.kind === "error" || props.outcome.kind === "uncertain" ? props.outcome.message : outcomeText(props.outcome)}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        {done
          ? <Button className="bg-brand text-brand-ink" onClick={props.onClose}>Close</Button>
          : <Button className="bg-brand text-brand-ink" disabled={props.sending} onClick={props.onSend}><Mail className="mr-1 size-4" />{props.sending ? "Sending..." : props.outcome?.kind === "uncertain" ? "Send again..." : "Send"}</Button>}
        {props.hideMailApp ? null : props.onOpenMailApp
          ? <Button variant="link" className="px-1 text-sm" disabled={props.sending} onClick={props.onOpenMailApp}>Open in my mail app</Button>
          : <a className="px-1 text-sm text-brand-accent underline" href={props.mailto}>Open in my mail app</a>}
      </div>
    </div>
  );
}

/** A button that opens the send dialog for one document (for screens with no send flow of their own). */
export function SendEmailButton({ request, label = "Email", disabled, variant = "outline" }: { request: () => SendEmailRequest | null; label?: string; disabled?: boolean; variant?: "outline" | "default" }) {
  const [open, setOpen] = useState<SendEmailRequest | null>(null);
  return (
    <>
      <Button variant={variant} disabled={disabled} onClick={() => setOpen(request())}><Mail className="mr-1 size-4" />{label}</Button>
      <SendEmailDialog request={open} onClose={() => setOpen(null)} />
    </>
  );
}
