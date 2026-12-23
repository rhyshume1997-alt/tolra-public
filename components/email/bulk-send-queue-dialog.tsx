"use client";

/**
 * BOUNDARY (module 6, e-mail): the box where a person reviews several customers' (or suppliers') e-mails and sends them with one button.
 * Inputs: `request` (null: closed): the ticked documents of one kind, how to read the records and word an e-mail, and how to record documents as
 * sent. Outputs: e-mails sent one at a time through POST /api/email/send (sendFromBox), and `onRecorded` with the documents the database confirmed.
 * The rules and the state are in lib/email/bulk-send-queue.
 * Must not change: opening the box, making PDFs or typing never sends; only "Send N emails", "Retry failed" and "Check again" do. Every e-mail is
 * shown, with its recipient, subject, PDFs and warnings, above the Send button, which is at the end of the list. A draft for Approvals is never
 * shown as sent. An email that went but couldn't be recorded is remembered while the page is open, like one that may have gone: the next review
 * starts it unticked, and including it (the tick, or saving its address) asks first. Closing while sending asks first, and leaving the screen cancels what is left.
 */
import { useEffect, useState, useSyncExternalStore } from "react";
import { FileText, Mail } from "lucide-react";

import { RESEND_CONFIRM_TEXT, type SendEmailRequest, UNCERTAIN_TEXT, outcomeText, rememberSend, sendFromBox, unsettledSend } from "@/components/email/send-email-button";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { SelectBox } from "@/components/ui/select-box";
import { nowIso } from "@/lib/dates";
import { pdfErrorMessage } from "@/lib/download-pdf";
import {
  type BulkEmail, type BulkEmailStatus, type BulkSendAnswer, type BulkSendDocument, type BulkSendKind, type BulkSendParty, type BulkSendPartyKind, type BulkSendState,
  BulkSendQueue, DRAFTED_TEXT, UNCLEAR_TEXT, addressToSave, buildQueuePdfs, canChange, emailProblems, emailWarnings, onFileFor, planBulkEmails, queueSizeProblem, queueSummary, sortOutDocuments, stopReason, willSend,
} from "@/lib/email/bulk-send-queue";
import { gbp } from "@/lib/money";
import { ValidationError } from "@/lib/validation/schemas";

/** Keep it in state: a new object starts the review again. */
export type BulkSendRequest<T = unknown> = {
  kind: BulkSendKind;
  party: BulkSendPartyKind;
  documents: ReadonlyArray<BulkSendDocument<T>>;
  /** Every customer (supplier) record of the company, archived ones too (fetchCustomers). */
  loadParties: () => Promise<BulkSendParty[]>;
  /** The first wording of the e-mail for these documents of one party. "(1 of 2)" is added here when there are several. */
  compose: (records: T[]) => { subject: string; body: string };
  /** Records the documents as sent; answers with the ids the database confirmed (lib/invoice-sent recordInvoicesSent). */
  recordSent: (ids: string[], sentAt: string) => Promise<{ confirmed: string[] }>;
  /** After each sent e-mail: the ones that were recorded, to show on the page. */
  onRecorded?: (ids: string[], sentAt: string) => void;
  /** Saves the address on the record as the signed-in person. Only a save that refuses when someone else changed the record (saveCustomer), so it is ignored for suppliers, whose save has no such check. */
  saveEmail?: (party: BulkSendParty, email: string) => Promise<BulkSendParty>;
};

const errorText = (err: unknown) => (err instanceof ValidationError ? err.message : pdfErrorMessage(err));
const saveErrorText = (err: unknown) => (err instanceof ValidationError ? err.message : "Try again, or change it on the record's own page.");

/** The address save this box may offer: customers only (the supplier save can't tell that someone else changed the record). */
const addressSaver = <T,>(request: BulkSendRequest<T>) => (request.party === "customer" ? request.saveEmail : undefined);

/** The send box's request for these documents; the wording travels apart from it, so the template fields aren't used. */
function boxRequest(kind: BulkSendKind, documents: ReadonlyArray<Pick<BulkSendDocument, "id" | "pdf" | "unchanged"> & { blob?: Blob }>): SendEmailRequest {
  const [first, ...others] = documents.map((document) => ({ recordId: document.id ?? "", pdf: { filename: document.pdf.filename, build: async () => document.blob ?? document.pdf.build() } }));
  const checks = documents.flatMap((document) => (document.unchanged ? [document.unchanged] : []));
  return {
    kind, ...first, ...(others.length ? { also: others } : {}), templateKey: "invoice", vars: {}, to: null,
    ...(checks.length ? { unchanged: async () => (await Promise.all(checks.map((check) => check()))).every(Boolean) } : {}),
  };
}

/** One e-mail of the queue through the same send as the single box, with the route's answer kept to tell "this one" from "every one". */
export async function sendQueuedEmail(kind: BulkSendKind, email: BulkEmail, idempotencyKey: string, fetcher: typeof fetch = fetch): Promise<BulkSendAnswer> {
  let stop: string | null = null;
  const watched = (async (...args: Parameters<typeof fetch>) => {
    const response = await fetcher(...args);
    const payload = (await response.clone().json().catch(() => null)) as { error?: string; code?: string } | null;
    stop = stopReason(response.status, payload ?? {});
    return response;
  }) as typeof fetch;
  const request = boxRequest(kind, email.documents);
  const outcome = await sendFromBox(request, { to: email.to, subject: email.subject, body: email.body, attach: true }, idempotencyKey, watched);
  rememberSend(request, idempotencyKey, outcome);
  const rest = stop ? { stop } : {};
  switch (outcome.kind) {
    case "sent": return { status: "sent", message: outcomeText(outcome) };
    case "drafted": return { status: "drafted", message: DRAFTED_TEXT };
    case "uncertain": return { status: "unclear", message: UNCLEAR_TEXT, ...rest };
    case "error": return { status: "failed", message: outcome.message, ...rest };
  }
}

const newKey = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);

/**
 * Records a sent e-mail's documents. Each counts as "may already have gone" until the database confirmed it, in the same memory as the send box's
 * unclear answers: what was sent but not recorded still shows as not sent on the page, and must not go again without asking.
 */
async function recordAndRemember(kind: BulkSendKind, recordSent: BulkSendRequest["recordSent"], ids: string[], sentAt: string) {
  for (const id of ids) rememberSend({ kind, recordId: id }, newKey(), { kind: "uncertain", message: UNCERTAIN_TEXT });
  const answer = await recordSent(ids, sentAt);
  for (const id of ids) if (answer.confirmed.includes(id)) rememberSend({ kind, recordId: id }, newKey(), { kind: "sent" });
  return answer;
}

/** Reads the records and makes the PDFs, then the queue to review. Sends nothing. */
async function prepareQueue<T>(request: BulkSendRequest<T>, onProgress: (text: string) => void, live: () => boolean): Promise<BulkSendQueue<T>> {
  const { ready, leftOut } = sortOutDocuments(request.documents, request.party);
  const tooMany = queueSizeProblem(ready.length);
  if (tooMany) throw new ValidationError(tooMany);
  const parties = ready.length ? await request.loadParties() : [];
  const pdfs = await buildQueuePdfs(ready, (done) => { if (live()) onProgress(`Making PDFs (${done} of ${ready.length})`); }, live, errorText);
  const mayHaveGone = (ids: string[]) => Boolean(unsettledSend(boxRequest(request.kind, ready.filter((document) => ids.includes(document.id))))?.uncertain);
  const emails = planBulkEmails({ kind: request.kind, documents: pdfs.built, parties, compose: request.compose, mayHaveGone });
  return new BulkSendQueue<T>({ emails, leftOut: [...leftOut, ...pdfs.leftOut] }, {
    parties, send: (email, key) => sendQueuedEmail(request.kind, email, key),
    recordSent: (ids, sentAt) => recordAndRemember(request.kind, request.recordSent, ids, sentAt), onRecorded: request.onRecorded, saveEmail: addressSaver(request), errorText: saveErrorText, now: nowIso, newKey,
  });
}

export function BulkSendQueueDialog<T>({ request, onClose }: { request: BulkSendRequest<T> | null; onClose: () => void }) {
  const [prepared, setPrepared] = useState<{ request: BulkSendRequest<T>; queue: BulkSendQueue<T> | null; error: string | null } | null>(null);
  const [progress, setProgress] = useState("");

  useEffect(() => {
    if (!request) return;
    let live = true;
    let made: BulkSendQueue<T> | null = null;
    prepareQueue(request, setProgress, () => live).then(
      (queue) => { if (live) { made = queue; setPrepared({ request, queue, error: null }); } },
      (err: unknown) => { if (live) { console.error(err); setPrepared({ request, queue: null, error: errorText(err) }); } },
    );
    // Leaving the screen: the e-mail being sent finishes, nothing after it goes.
    return () => { live = false; made?.cancel(); };
  }, [request]);

  const current = prepared && prepared.request === request ? prepared : null;
  const queue = current?.queue ?? null;

  function requestClose() {
    if (queue?.getSnapshot().phase !== "sending") { onClose(); return; }
    if (queue.getSnapshot().cancelling) return;
    // The box stays until the one being sent has answered, so its result is always seen.
    if (window.confirm("Emails are still being sent. Cancel the ones that haven't gone? The one being sent now will finish, then you can close this box.")) queue.cancel();
  }

  return (
    <Dialog open={request !== null} onOpenChange={(open) => { if (!open) requestClose(); }}>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>Review and send emails</DialogTitle>
          <DialogDescription>One email for each {request?.party ?? "customer"}. Nothing goes until you press Send at the end of the list.</DialogDescription>
        </DialogHeader>
        {request && queue ? <QueueView queue={queue} party={request.party} canSave={Boolean(addressSaver(request))} onClose={requestClose} />
          : current?.error ? <p role="alert" className="rounded-md border border-red-200 bg-red-50 p-2 text-sm text-red-800">{current.error} Nothing was sent. Close this box and try again.</p>
            : <p role="status" className="text-sm text-slate-600">{progress || "Getting the emails ready"}</p>}
      </DialogContent>
    </Dialog>
  );
}

function QueueView<T>({ queue, party, canSave, onClose }: { queue: BulkSendQueue<T>; party: BulkSendPartyKind; canSave: boolean; onClose: () => void }) {
  const state = useSyncExternalStore(queue.subscribe, queue.getSnapshot, queue.getSnapshot);
  const sending = state.phase === "sending";
  // Closing or reloading the tab while sending asks first.
  useEffect(() => {
    if (!sending) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [sending]);

  const going = state.emails.filter(willSend).length;
  const failed = state.emails.filter((email) => email.status === "failed");
  const retryable = failed.filter(willSend).length;
  const settled = state.emails.filter((email) => ["sent", "drafted", "failed", "unclear"].includes(email.status)).length;
  const run = state.emails.filter((email) => !["review", "skipped", "cancelled"].includes(email.status)).length;
  const unrecorded = state.emails.flatMap((email) => email.unrecorded);
  /** Including an e-mail that may already have gone, however it is included, asks first. */
  const sureToInclude = (email: BulkEmail<T>) => !email.mayHaveGone || window.confirm(RESEND_CONFIRM_TEXT);
  const word = (count: number) => `${count} email${count === 1 ? "" : "s"}`;

  return (
    <div className="grid gap-4">
      {state.leftOut.length ? (
        <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900" data-testid="bulk-left-out">
          <p className="font-semibold">Left out</p>
          <ul className="mt-1 space-y-0.5">
            {state.leftOut.map((document, index) => <li key={`${document.reference}-${index}`}><span className="font-mono">{document.reference}</span>{document.partyName.trim() ? `, ${document.partyName.trim()}` : ""}: {document.reason}</li>)}
          </ul>
        </div>
      ) : null}
      {state.emails.length ? null : <p className="text-sm text-slate-600">There is nothing here that can be emailed.</p>}
      <ol className="grid gap-3" aria-label="Emails to send">
        {state.emails.map((email) => (
          <EmailCard key={email.id} email={email} state={state} party={party} canSave={canSave} onEdit={queue.edit} onSave={() => { if (sureToInclude(email)) void queue.saveEmail(email.id); }} onCheck={() => void queue.checkAgain(email.id)}
            onInclude={(include) => { if (!include || sureToInclude(email)) queue.setInclude(email.id, include); }} />
        ))}
      </ol>
      <div className={`grid gap-2 border-t border-line bg-surface pt-3 ${state.phase === "review" ? "" : "sticky -bottom-5 -mb-5 pb-5 sm:-bottom-7 sm:-mb-7 sm:pb-7"}`}>
        {state.stopped ? <p role="alert" className="rounded-md border border-red-200 bg-red-50 p-2 text-sm text-red-800">{state.stopped}</p> : null}
        {unrecorded.length ? <p role="alert" className="rounded-md border border-red-200 bg-red-50 p-2 text-sm text-red-800">These were emailed, but Tolra couldn&apos;t mark them as sent: {unrecorded.join(", ")}. Refresh the page and check before sending them again.</p> : null}
        <p role="status" className="text-sm text-slate-700">
          {state.phase === "review" ? `${word(going)} will be sent, ${state.emails.length - going} skipped.`
            : sending ? `${settled} of ${run} done.${state.cancelling ? " Cancelling the rest once this one finishes." : ""}`
              : `Finished: ${queueSummary(state.emails)}.`}
        </p>
        <div className="flex flex-wrap justify-end gap-2">
          {sending ? <Button variant="outline" disabled={state.cancelling} onClick={queue.cancel}>{state.cancelling ? "Cancelling" : "Cancel remaining"}</Button>
            : <Button variant="outline" onClick={onClose}>{state.phase === "review" ? "Cancel" : "Close"}</Button>}
          {state.phase === "review" ? (
            <Button className="bg-brand text-brand-ink hover:bg-brand-hover" disabled={!going || state.savingId !== null} onClick={() => void queue.start()}><Mail className="mr-1 size-4" />Send {word(going)}</Button>
          ) : null}
          {state.phase === "done" && failed.length ? (
            <Button className="bg-brand text-brand-ink hover:bg-brand-hover" disabled={!retryable || state.savingId !== null} onClick={() => void queue.retryFailed()}>Retry failed ({retryable})</Button>
          ) : null}
        </div>
      </div>
    </div>
  );
}

const STATUS_WORDS: Record<Exclude<BulkEmailStatus, "review">, string> = {
  queued: "Queued", sending: "Sending", sent: "Sent", drafted: "Draft for Approvals, not sent", failed: "Failed", unclear: "Unclear, may have gone", skipped: "Skipped", cancelled: "Cancelled",
};
const STATUS_LOOK: Partial<Record<BulkEmailStatus, string>> = {
  sent: "border-emerald-200 bg-emerald-50 text-emerald-800", failed: "border-red-200 bg-red-50 text-red-800",
  unclear: "border-amber-200 bg-amber-50 text-amber-900", drafted: "border-amber-200 bg-amber-50 text-amber-900",
};
const PLAIN_LOOK = "border-line bg-slate-50 text-slate-700";

function EmailCard<T>({ email, state, party, canSave, onEdit, onInclude, onSave, onCheck }: {
  email: BulkEmail<T>; state: BulkSendState<T>; party: BulkSendPartyKind; canSave: boolean;
  onEdit: (id: string, change: { to?: string; subject?: string }) => void; onInclude: (include: boolean) => void; onSave: () => void; onCheck: () => void;
}) {
  const saving = state.savingId === email.id;
  const open = canChange(state.phase, email.status) && !saving;
  const onFile = onFileFor(email.documents, state.parties);
  const problems = open ? emailProblems(email) : [];
  const warnings = open ? emailWarnings(email, onFile, party) : [];
  const toSave = open ? addressToSave(email, onFile) : null;
  const name = email.parts > 1 ? `${email.partyName}, email ${email.part} of ${email.parts}` : email.partyName;
  const status = email.status === "review" ? (willSend(email) ? "Ready to send" : "Will be skipped") : STATUS_WORDS[email.status];
  const look = STATUS_LOOK[email.status] ?? PLAIN_LOOK;
  return (
    <li className="grid gap-2 rounded-lg border border-line p-3" data-testid="bulk-email" data-status={email.status}>
      <div className="flex flex-wrap items-center gap-2">
        <SelectBox aria-label={`Include the email to ${name}`} checked={willSend(email)} disabled={!open || problems.length > 0} onChange={(event) => onInclude(event.target.checked)} />
        <p className="min-w-0 flex-1 font-semibold text-ink">{name}</p>
        <span className={`rounded-full border px-2 py-0.5 text-xs font-semibold ${look}`}>{status}</span>
      </div>
      <div className="grid gap-2">
        <label className="grid gap-1 text-xs font-semibold text-slate-700">To
          <Input className="font-normal" type="text" inputMode="email" value={email.to} placeholder="No email address" disabled={!open} aria-label={`To, ${name}`} onChange={(event) => onEdit(email.id, { to: event.target.value })} />
        </label>
        <label className="grid gap-1 text-xs font-semibold text-slate-700">Subject
          <Input className="font-normal" value={email.subject} maxLength={200} disabled={!open} aria-label={`Subject, ${name}`} onChange={(event) => onEdit(email.id, { subject: event.target.value })} />
        </label>
      </div>
      <ul className="grid gap-0.5 text-sm text-slate-700" aria-label={`PDFs attached, ${name}`}>
        {email.documents.map((document) => (
          <li key={document.id} className="flex items-center gap-2">
            <FileText className="size-4 shrink-0 text-slate-500" /><span className="min-w-0 flex-1 break-words">{document.pdf.filename}</span>
            {document.amount !== undefined ? <span className="tabular-nums">{gbp(document.amount, 2)}</span> : null}
          </li>
        ))}
      </ul>
      {email.total !== null ? <p className="text-right text-sm font-semibold tabular-nums text-ink">Total {gbp(email.total, 2)}</p> : null}
      <details className="text-sm text-slate-700">
        <summary className="cursor-pointer text-brand-accent">Read the message</summary>
        <p className="mt-1 whitespace-pre-wrap rounded-md border border-line p-2">{email.body}</p>
      </details>
      {problems.length ? <ul className="rounded-md border border-red-200 bg-red-50 p-2 text-sm text-red-800">{problems.map((problem) => <li key={problem}>{problem}</li>)}</ul> : null}
      {warnings.length || toSave ? (
        <div className="grid gap-2 rounded-md border border-amber-200 bg-amber-50 p-2 text-sm text-amber-900">
          <ul>{warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>
          {toSave && canSave ? (
            <div>
              <Button variant="outline" size="sm" disabled={state.savingId !== null} onClick={onSave}>Save to {email.partyName} and include</Button>
              {onFile.party?.email.trim() ? <p className="mt-1">This replaces {onFile.party.email.trim()} on their record.</p> : null}
            </div>
          ) : toSave ? <p>To use it, first save it on the {party === "customer" ? "Customers" : "Suppliers"} page.</p> : null}
        </div>
      ) : null}
      {saving ? <p role="status" className="text-sm text-slate-600">Saving the address</p> : null}
      {email.message ? (
        <div className={`rounded-md border p-2 text-sm ${look}`}>
          <p>{email.message}</p>
          {email.status === "unclear" && state.phase === "done" ? <Button className="mt-2" variant="outline" size="sm" onClick={onCheck}>Check again</Button> : null}
        </div>
      ) : null}
    </li>
  );
}
