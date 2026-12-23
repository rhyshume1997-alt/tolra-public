"use client";

/**
 * BOUNDARY (module 4, Delivery notes / Purchase orders): the "Email selected" button of these lists. (Invoices have their own, with "Mark as sent".)
 * Inputs: the ticked rows that are still in the filtered list, the page's own one-document send, and how to make the request for several
 * (`prepare`). Outputs: one of three ways. One ticked row: the page's own send, as its row button does. Several for one customer (supplier): one
 * send box with every PDF. Several customers (suppliers), or more than one e-mail holds: the review box, one e-mail for each.
 * Must not change: NOTHING IS SENT here, only the Send button of the box that opens sends; one box holds one customer's (supplier's) documents only
 * (planBulkEmails, the same rule as the server); a document that can't go is named, and a PDF that can't be made stops the lot; a document is
 * recorded as sent only after the e-mail went, and what the database didn't confirm is named.
 */
import { useState } from "react";
import { toast } from "sonner";

import { type BulkSendRequest, BulkSendQueueDialog } from "@/components/email/bulk-send-queue-dialog";
import { type SendEmailRequest, SendEmailDialog } from "@/components/email/send-email-button";
import { Button } from "@/components/ui/button";
import { nowIso } from "@/lib/dates";
import { DEMO_MODE } from "@/lib/demo";
import { pdfErrorMessage } from "@/lib/download-pdf";
import { type BulkEmail, type LeftOutDocument, buildQueuePdfs, emailWarnings, onFileFor, planBulkEmails, sortOutDocuments } from "@/lib/email/bulk-send-queue";
import { partyKeyOf } from "@/lib/email/more-documents";
import { emailProviderConnected } from "@/lib/email/provider-connected";
import { listWords } from "@/lib/invoices/invoice-bundle";
import type { DocumentNoun } from "@/lib/pdf-batch";
import { ValidationError } from "@/lib/validation/schemas";

const errorText = (err: unknown) => (err instanceof ValidationError ? err.message : pdfErrorMessage(err));
const leftOutText = (documents: readonly LeftOutDocument[]) => documents.map((document) => `${document.reference}: ${document.reason}`).join(" ");

/** The send box for one e-mail with several documents. The PDFs shown to the person are the ones that go. */
function sendBox<T>(email: BulkEmail<T>, request: BulkSendRequest<T>, onTrouble: () => void, notice?: string): SendEmailRequest {
  const [first, ...others] = email.documents.map((document) => ({ recordId: document.id, pdf: { filename: document.pdf.filename, build: async () => document.blob } }));
  const refOf = new Map(email.documents.map((document) => [document.id, document.reference]));
  return {
    kind: request.kind, ...first, also: others, templateKey: request.party === "supplier" ? "purchase_order" : "delivery_note", to: email.to, vars: {},
    initial: { subject: email.subject, body: email.body }, packNotice: notice, mailAppOnlyAfterError: true,
    unchanged: async () => (await Promise.all(email.documents.map((document) => document.unchanged?.() ?? true))).every(Boolean),
    // Not through run(): the e-mail has gone, so recording it must never be dropped because another action is in flight.
    onSent: async () => {
      const sentAt = nowIso();
      const ids = [...refOf.keys()];
      const { confirmed } = await request.recordSent(ids, sentAt).catch(() => { onTrouble(); return { confirmed: [] as string[] }; });
      if (confirmed.length) request.onRecorded?.(confirmed, sentAt);
      const missing = ids.filter((id) => !confirmed.includes(id));
      if (missing.length) toast.error(`The email has gone, but Tolra couldn't mark these as sent: ${listWords(missing.map((id) => refOf.get(id)!))}. Refresh the page and check before sending them again.`);
    },
  };
}

export function SelectedDocumentsEmail<T>({ rows, noun, disabled, run, sendOne, prepare, notice, onTrouble }: {
  /** Ticked, and shown by the page's filters. */
  rows: readonly T[];
  noun: DocumentNoun;
  disabled: boolean;
  run: <R>(work: () => Promise<R>) => Promise<R | undefined>;
  sendOne: (row: T) => Promise<void>;
  /** Reads the rows again and makes the request; throws (in words) when it can't. */
  prepare: (rows: readonly T[]) => Promise<BulkSendRequest<T>>;
  /** Said when several go: what they go without. */
  notice?: string;
  /** Something wasn't recorded: read the list again. */
  onTrouble: () => void;
}) {
  /** Several customers (suppliers): the review box. A new object starts the review again, so it is made once for each press. */
  const [queue, setQueue] = useState<BulkSendRequest<T> | null>(null);
  const [box, setBox] = useState<SendEmailRequest | null>(null);
  const [making, setMaking] = useState<string | null>(null);

  function review(request: BulkSendRequest<T>) {
    if (notice) toast.info(notice);
    setQueue(request);
  }

  async function several() {
    if (DEMO_MODE || !await emailProviderConnected()) {
      throw new ValidationError(`Tolra can't send email for your company yet, so ${noun.many} can't be emailed together. Email them one at a time, or press "Download PDFs (.zip)" and attach them yourself.`);
    }
    setMaking("Getting the emails ready");
    const request = await prepare(rows);
    const { ready, leftOut } = sortOutDocuments(request.documents, request.party);
    if (!ready.length) throw new ValidationError(`None of the ticked ${noun.many} can be emailed. ${leftOutText(leftOut)}`);
    if (new Set(ready.map((document) => partyKeyOf(document.partyName, document.partyId))).size > 1) { review(request); return; }
    if (leftOut.length) toast.info(`Left out. ${leftOutText(leftOut)}`);
    if (ready.length === 1) { await sendOne(ready[0].record); return; }
    const parties = await request.loadParties();
    const { built, leftOut: failed } = await buildQueuePdfs(ready, (done) => setMaking(`Making PDFs (${done} of ${ready.length})`), () => true, errorText);
    if (failed.length) throw new ValidationError(`${leftOutText(failed)} Nothing was sent. Untick ${failed.length === 1 ? "it" : "them"} to send the others.`);
    const emails = planBulkEmails({ kind: request.kind, documents: built, parties, compose: request.compose });
    if (emails.length !== 1) { review(request); return; } // more than one email holds: the review shows each part
    const warnings = emailWarnings(emails[0], onFileFor(emails[0].documents, parties), request.party);
    if (warnings.length) toast.info(warnings.join(" "));
    setBox(sendBox(emails[0], request, onTrouble, notice));
  }

  async function emailSelected() {
    if (!rows.length) { toast.error(`Tick at least one ${noun.one} first`); return; }
    if (rows.length === 1) {
      try { await sendOne(rows[0]); } catch (err) { toast.error(errorText(err)); }
      return;
    }
    await run(async () => {
      try { await several(); } catch (err) { toast.error(errorText(err)); } finally { setMaking(null); }
    });
  }

  return (
    <>
      <Button variant="outline" disabled={disabled} title={rows.length ? undefined : `Select at least one ${noun.one}`} onClick={() => void emailSelected()}>{making ?? "Email selected"}</Button>
      <BulkSendQueueDialog request={queue} onClose={() => setQueue(null)} />
      <SendEmailDialog request={box} onClose={() => setBox(null)} />
    </>
  );
}
