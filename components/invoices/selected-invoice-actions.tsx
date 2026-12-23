"use client";

/**
 * BOUNDARY (module 4, Invoices): what can be done with the ticked invoices together, beside "Pay Selected in Full".
 *   - "Email selected": one e-mail to their customer with every invoice attached as its own PDF, the prices added up in the message. The PDFs are
 *     made first, then the send box opens; NOTHING IS SENT until the person presses Send in it (lib/email/document-send, POST /api/email/send).
 *     One ticked invoice goes the way it always has (the page's own Send to Customer). Invoices for two or more customers open the review box
 *     (components/email/bulk-send-queue-dialog): one e-mail for each customer, all of them shown before its one Send button.
 *   - "Download PDFs (.zip)" and "Print selected PDFs" (components/pdf-batch-actions).
 *   - "Mark as sent": invoices that went another way. Asks first; no e-mail goes out.
 * Inputs: the ticked invoices, the ones the page's filters show now, the page's own PDF builder, its one-invoice send and its one-action-at-a-time
 * guard (`run`). Outputs: which invoices were recorded as sent, and when. Must not change: only ticked invoices that are still listed are acted on,
 * and the page says when some are left out for that; an invoice is recorded as sent only once the provider accepted the e-mail or a person said it
 * went; what the database didn't confirm is named, never shown as sent.
 */
import type { ReactElement } from "react";
import { useState } from "react";
import { toast } from "sonner";

import { type BulkSendRequest, BulkSendQueueDialog } from "@/components/email/bulk-send-queue-dialog";
import { type SendEmailRequest, SendEmailDialog } from "@/components/email/send-email-button";
import { SentConfirmDialog } from "@/components/email/sent-confirm-dialog";
import { customersToEmail, invoiceQueueRequest } from "@/components/invoices/invoice-email-queue";
import { PdfBatchActions } from "@/components/pdf-batch-actions";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { auditEvent } from "@/lib/audit";
import { type CompanyProfile, requireCompanyProfile } from "@/lib/company";
import { resolveCustomer } from "@/lib/customers";
import { fmtDate, nowIso } from "@/lib/dates";
import { DEMO_MODE } from "@/lib/demo";
import { downloadPdf, openMailDraft, pdfBlob, pdfErrorMessage } from "@/lib/download-pdf";
import { invoicePdfsTooBig } from "@/lib/email/attachment-check";
import { openDocumentSend } from "@/lib/email/document-send";
import { emailProviderConnected } from "@/lib/email/provider-connected";
import { compactInvoiceTotals } from "@/lib/invoice-list-totals";
import { recordInvoicesSent } from "@/lib/invoice-sent";
import { invoicesEmailText, listWords, pickForEmail, pickToMark } from "@/lib/invoices/invoice-bundle";
import { formatInvoiceCurrency, invoiceEmailVars, type InvoiceRow } from "@/lib/invoices/invoice-model";
import { supabase } from "@/lib/supabase";
import { ValidationError } from "@/lib/validation/schemas";

/** How many invoices' details are read at the same time. */
const AT_ONCE = 4;

type Ready = { invoice: InvoiceRow; filename: string; element: ReactElement; blob: Blob };
const INVOICES = { one: "invoice", many: "invoices" };
const pdfDetails = ({ reference }: InvoiceRow) => ({ label: reference, filename: `invoice-${reference}.pdf`, entityTable: "invoices" as const, entityId: reference });
const errorText = (err: unknown) => (err instanceof ValidationError ? err.message : pdfErrorMessage(err));

export function SelectedInvoiceActions({ ticked: allTicked, visible, saving, run, buildPdf, sendOne, onSent, onTrouble }: {
  ticked: InvoiceRow[];
  /** What the page's filters show now. A ticked invoice that isn't in it is left alone. */
  visible: InvoiceRow[];
  saving: boolean;
  run: <T>(work: () => Promise<T>) => Promise<T | undefined>;
  buildPdf: (invoice: InvoiceRow, profile: CompanyProfile) => Promise<ReactElement>;
  sendOne: (invoice: InvoiceRow) => Promise<void>;
  /** Recorded as sent (invoices by reference): show it and untick them. */
  onSent: (references: string[], sentAt: string) => void;
  /** Something wasn't recorded: read the list again. */
  onTrouble: () => void;
}) {
  const chosen = new Set(allTicked.map((invoice) => invoice.reference));
  const ticked = visible.filter((invoice) => chosen.has(invoice.reference));
  const hidden = allTicked.length - ticked.length;
  /** Several customers: the review box. A new object starts the review again, so it is made once for each press. */
  const [queue, setQueue] = useState<BulkSendRequest<InvoiceRow> | null>(null);
  const [request, setRequest] = useState<SendEmailRequest | null>(null);
  /** The mail-app way: the e-mail was opened there, waiting for "I've sent it". */
  const [gone, setGone] = useState<InvoiceRow[] | null>(null);
  const [toMark, setToMark] = useState<{ invoices: InvoiceRow[]; leftOut: string | null } | null>(null);
  const [making, setMaking] = useState<string | null>(null);

  /** Records these as sent now. `failed` is said when some couldn't be, followed by their numbers. */
  async function record(invoices: InvoiceRow[], failed: string) {
    const sentAt = nowIso();
    const ids = invoices.flatMap((invoice) => (invoice.id ? [invoice.id] : []));
    const { confirmed, error } = supabase
      ? await recordInvoicesSent(supabase, ids, sentAt).catch((reason: unknown) => ({ confirmed: [] as string[], error: reason }))
      : { confirmed: DEMO_MODE ? ids : [], error: null };
    const done = invoices.filter((invoice) => (invoice.id ? confirmed.includes(invoice.id) : DEMO_MODE));
    if (done.length) {
      onSent(done.map((invoice) => invoice.reference), sentAt);
      for (const invoice of done) void auditEvent({ action: "SEND", entityTable: "invoices", entityId: invoice.reference });
      toast.success(`${done.length} invoice${done.length === 1 ? "" : "s"} marked as sent`);
    }
    const missing = invoices.filter((invoice) => !done.includes(invoice));
    if (!missing.length) return;
    if (error) console.error(error);
    onTrouble();
    toast.error(`${failed} ${listWords(missing.map((invoice) => invoice.reference))}. Refresh the page and check before doing it again.`);
  }

  /** Every invoice's PDF, a few at a time. One that can't be made stops the lot and is named. */
  async function makePdfs(invoices: InvoiceRow[], profile: CompanyProfile): Promise<Ready[]> {
    const ready: Ready[] = [];
    for (let at = 0; at < invoices.length; at += AT_ONCE) {
      setMaking(`Making PDFs (${at} of ${invoices.length})`);
      ready.push(...await Promise.all(invoices.slice(at, at + AT_ONCE).map(async (invoice) => {
        try {
          const element = await buildPdf(invoice, profile);
          return { invoice, filename: `invoice-${invoice.reference}.pdf`, element, blob: await pdfBlob(element) };
        } catch (err) {
          throw new ValidationError(`${invoice.reference}: ${errorText(err)} Nothing was sent. Untick it to send the others.`);
        }
      })));
    }
    return ready;
  }

  /** Opens the review box, which sends nothing by itself. It has no mail-app way, so without a mail provider the old answer stands. */
  async function reviewSeveral(refusal: string) {
    await run(async () => {
      try {
        if (DEMO_MODE || !await emailProviderConnected()) { toast.error(refusal); return; }
        setQueue(await invoiceQueueRequest({ ticked, profile: await requireCompanyProfile(), buildPdf, onSent, onTrouble }));
      } catch (err) {
        toast.error(errorText(err));
      }
    });
  }

  async function emailSelected() {
    const pick = pickForEmail(ticked);
    if (!pick.ok && customersToEmail(ticked) > 1) { await reviewSeveral(pick.reason); return; }
    if (!pick.ok) { toast.error(pick.reason); return; }
    if (pick.leftOut) toast.info(pick.leftOut);
    const { invoices } = pick;
    if (invoices.length === 1) { await sendOne(invoices[0]); return; }
    await run(async () => {
      try {
        const profile = await requireCompanyProfile();
        const [first, ...others] = await makePdfs(invoices, profile);
        const files = [first, ...others];
        const tooBig = invoicePdfsTooBig(files.reduce((sum, file) => sum + file.blob.size, 0));
        if (tooBig) throw new ValidationError(tooBig);
        const customer = await resolveCustomer(first.invoice.customer);
        if (!customer?.email) toast.info(`No email address on file for ${first.invoice.customer}. Add one on the Customers page, or type it into the email.`);
        // Without a mail provider (or from "Open in my mail app"): the person's own mail app, every PDF downloaded to attach, then "has it gone?".
        const mailApp = async (subject: string, body: string, to?: string) => {
          openMailDraft(to ?? customer?.email ?? "", subject, body);
          for (const file of files) {
            if (!await downloadPdf(file.element, file.filename, { entityTable: "invoices", entityId: file.invoice.reference }, { silent: true })) return;
          }
          toast.success(`${files.length} PDFs downloaded. Attach them to the email that just opened.`);
          setGone(invoices);
        };
        await openDocumentSend({
          request: {
            kind: "invoice", recordId: invoices.every((invoice) => invoice.id) ? first.invoice.id : undefined, templateKey: "invoice", to: customer?.email,
            vars: invoiceEmailVars(first.invoice, profile.name), initial: invoicesEmailText(invoices, profile.name),
            pdf: { filename: first.filename, build: async () => first.blob },
            also: others.map((file) => ({ recordId: file.invoice.id ?? "", pdf: { filename: file.filename, build: async () => file.blob } })),
            // Not through run(): the e-mail has gone, so recording it must never be dropped because another action is in flight.
            onSent: () => record(invoices, "The email has gone, but Tolra couldn't mark these as sent:"),
          },
          oneClick: false, demo: DEMO_MODE, mailApp, openBox: setRequest, closeBox: () => setRequest(null),
        });
      } catch (err) {
        toast.error(errorText(err));
      } finally {
        setMaking(null);
      }
    });
  }

  function askToMark() {
    const pick = pickToMark(ticked);
    if (!pick.ok) toast.error(pick.reason);
    else setToMark({ invoices: pick.invoices, leftOut: pick.leftOut });
  }

  const count = toMark?.invoices.length ?? 0;
  return (
    <>
      <Button variant="outline" disabled={saving} onClick={() => void emailSelected()}>{making ?? "Email selected"}</Button>
      <Button variant="outline" disabled={saving} onClick={askToMark}>Mark as sent</Button>
      <PdfBatchActions items={ticked} describe={pdfDetails} build={buildPdf} noun={INVOICES} zipName="Invoices" disabled={saving} />
      {hidden ? <span className="text-sm text-amber-800">{hidden} ticked {hidden === 1 ? "invoice isn't" : "invoices aren't"} shown by these filters. Email, Mark as sent, Download PDFs and Print leave {hidden === 1 ? "it" : "them"} out.</span> : null}
      <BulkSendQueueDialog request={queue} onClose={() => setQueue(null)} />
      <SendEmailDialog request={request} onClose={() => setRequest(null)} />
      <SentConfirmDialog reference={gone ? `the email with ${gone.length} invoices` : null} description="Attach every PDF and send the email first, then record it here." saving={saving}
        onNotYet={() => setGone(null)}
        onSent={() => void run(async () => { if (gone) await record(gone, "Tolra couldn't mark these as sent:"); setGone(null); })} />
      <Dialog open={toMark !== null} onOpenChange={(open) => { if (!open && !saving) setToMark(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Mark {count} invoice{count === 1 ? "" : "s"} as sent?</DialogTitle>
            <DialogDescription>
              For invoices that went to the customer another way. No email goes out. {count === 1 ? "It shows" : "They show"} as sent today ({fmtDate(nowIso())}).{toMark?.leftOut ? ` ${toMark.leftOut}` : ""}
            </DialogDescription>
          </DialogHeader>
          <ul className="max-h-48 space-y-1 overflow-y-auto text-sm" aria-label="Invoices to mark as sent">
            {(toMark?.invoices ?? []).map((invoice) => (
              <li key={invoice.reference} className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)_6rem] gap-3 break-words">
                <span className="font-mono">{invoice.reference}</span><span>{invoice.customer}</span><span className="text-right tabular-nums">{formatInvoiceCurrency(invoice.amount)}</span>
              </li>
            ))}
          </ul>
          <div className="flex justify-end gap-2">
            <Button variant="outline" disabled={saving} onClick={() => setToMark(null)}>Cancel</Button>
            <Button className="bg-brand text-brand-ink hover:bg-brand-hover" disabled={saving} onClick={() => void run(async () => { if (toMark) await record(toMark.invoices, "These couldn't be marked as sent:"); setToMark(null); })}>
              {saving ? "Saving…" : `Mark ${count} as sent`}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** The toolbar's "3 selected of 12 filtered records", with the ticked invoices added up (void ones count for nothing, as in the compact list). */
export function TickedTotal({ ticked, visibleCount }: { ticked: InvoiceRow[]; visibleCount: number }) {
  return (
    <>
      <strong className="font-semibold text-ink">{ticked.length} selected</strong> of {visibleCount} filtered {visibleCount === 1 ? "record" : "records"}
      {ticked.length ? <>, <strong className="font-semibold text-ink tabular-nums">{formatInvoiceCurrency(compactInvoiceTotals(ticked).gross)}</strong> in total</> : null}
    </>
  );
}
