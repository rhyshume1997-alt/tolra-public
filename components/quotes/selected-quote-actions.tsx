"use client";

/**
 * BOUNDARY (module 3, Quotes): what can be done with the ticked quotes together, beside "Archive selected".
 *   - "Email selected": one ticked quote goes the way it always has (the page's own Send and its questions). Several for one customer go in one e-mail,
 *     each as its own PDF: the PDFs are made first, then the send box opens. Quotes for two or more customers open the review box
 *     (components/email/bulk-send-queue-dialog): one e-mail for each customer, all shown before its one Send button.
 *     NOTHING IS SENT until the person presses Send in one of those boxes.
 *   - "Mark selected as sent": drafts that went another way. Asks first, naming every quote; no e-mail goes out.
 *   - "Download PDFs (.zip)" and "Print selected PDFs" (components/pdf-batch-actions).
 * Inputs: the ticked quotes that the filters still show (`rows` of useListTicks), the page's own PDF builder, its one-quote send, its "make ready" and
 * "record as sent" for one quote, and its one-action-at-a-time guard (`run`). Outputs: which quotes were recorded as sent.
 * Must not change: every quote is made ready and recorded by the page's single-quote path with its checks; one is recorded as sent only once the
 * provider accepted the e-mail or a person said it went; what the database didn't confirm is named, never shown as sent.
 */
import type { ReactElement } from "react";
import { useState } from "react";
import { toast } from "sonner";

import type { BulkSendRequest } from "@/components/email/bulk-send-queue-dialog";
import { type SendEmailRequest, SendEmailDialog } from "@/components/email/send-email-button";
import { SentConfirmDialog } from "@/components/email/sent-confirm-dialog";
import { PdfBatchActions } from "@/components/pdf-batch-actions";
import { panelOnDemand } from "@/components/ui/on-demand";
import { type PrepareQuote, type ReadyQuote, quoteEmailVars, quotePdfName, quoteQueueRequest } from "@/components/quotes/quote-email-queue";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { type CompanyProfile, requireCompanyProfile } from "@/lib/company";
import { resolveCustomer } from "@/lib/customers";
import { fmtDate, toDateInput } from "@/lib/dates";
import { DEMO_MODE } from "@/lib/demo";
import { downloadPdf, openMailDraft, pdfBlob, pdfErrorMessage } from "@/lib/download-pdf";
import { invoicePdfsTooBig } from "@/lib/email/attachment-check";
import { openDocumentSend } from "@/lib/email/document-send";
import { emailProviderConnected } from "@/lib/email/provider-connected";
import { friendlyError } from "@/lib/friendly-error";
import { customersToEmail, datesToFix, leftOutText, pickForEmail, pickToMark, quotesEmailText } from "@/lib/quotes/quote-bundle";
import { formatQuoteCurrency, type QuoteRow } from "@/lib/quotes/quote-model";
import { sendValidUntil } from "@/lib/quote-status";
import { ValidationError } from "@/lib/validation/schemas";

/** The review box: its code comes when several customers' quotes are e-mailed. */
const BulkSendQueueDialog = panelOnDemand<{ request: BulkSendRequest<QuoteRow> | null; onClose: () => void }>(() => import("@/components/email/bulk-send-queue-dialog").then((m) => m.BulkSendQueueDialog<QuoteRow>), { openWhen: ({ request }) => request !== null });

/** How many quotes are made ready at the same time. */
const AT_ONCE = 4;

type Ready = ReadyQuote & { filename: string; blob: Blob };
type ToMark = { quotes: Array<{ quote: QuoteRow; validUntil: string | null }>; leftOut: string | null };
const QUOTES = { one: "quote", many: "quotes" };
const pdfDetails = (quote: QuoteRow) => ({ label: quote.ref, filename: quotePdfName(quote), entityTable: "quotes" as const, entityId: quote.ref });
const today = () => toDateInput(new Date());
const errorText = (err: unknown) => (err instanceof ValidationError ? err.message
  : typeof err === "object" && err && "code" in err ? friendlyError(err, "Reload the quotes and try again.") : pdfErrorMessage(err));

/** "QUO-1: why", without saying the number twice. */
const namedError = (ref: string, err: unknown) => { const reason = errorText(err); return reason.startsWith(`${ref} `) ? reason : `${ref}: ${reason}`; };

export function SelectedQuoteActions({ ticked, saving, disabled, run, buildPdf, prepare, saveSent, sendOne, onSent, onTrouble }: {
  /** Ticked AND still in the filtered list. */
  ticked: QuoteRow[];
  saving: boolean;
  /** Something is being saved, or the rows on screen aren't the fresh ones yet. */
  disabled: boolean;
  run: <T>(work: () => Promise<T>) => Promise<T | undefined>;
  /** The PDF its Download button gives. */
  buildPdf: (quote: QuoteRow, profile: CompanyProfile) => Promise<ReactElement>;
  prepare: PrepareQuote;
  saveSent: (quote: QuoteRow) => Promise<void>;
  sendOne: (quote: QuoteRow) => Promise<void>;
  /** Recorded as sent (quotes by number): untick them. */
  onSent: (refs: string[]) => void;
  /** Something wasn't recorded: read the list again. */
  onTrouble: () => void;
}) {
  /** Several customers: the review box. A new object starts the review again, so it is made once for each press. */
  const [queue, setQueue] = useState<BulkSendRequest<QuoteRow> | null>(null);
  const [request, setRequest] = useState<SendEmailRequest | null>(null);
  /** The mail-app way: the e-mail was opened there, waiting for "I've sent it". */
  const [gone, setGone] = useState<QuoteRow[] | null>(null);
  const [toMark, setToMark] = useState<ToMark | null>(null);
  const [making, setMaking] = useState<string | null>(null);

  /** Records these one after the other. `ready` answers with the quote to record, or throws why not. `failed` starts the message that names the rest. */
  async function record(quotes: QuoteRow[], failed: string, ready: (quote: QuoteRow) => Promise<QuoteRow> = async (quote) => quote) {
    const done: string[] = [];
    const missing: string[] = [];
    for (const quote of quotes) {
      try {
        await saveSent(await ready(quote));
        done.push(quote.ref);
      } catch (err) {
        console.error(err);
        missing.push(namedError(quote.ref, err));
      }
    }
    if (done.length) {
      onSent(done);
      toast.success(`${done.length} quote${done.length === 1 ? "" : "s"} recorded as sent`);
    }
    if (!missing.length) return;
    onTrouble();
    toast.error(`${failed} ${missing.join(" ")} Check the list before doing it again.`);
  }

  /** Every quote ready with its PDF, a few at a time. One that can't be made ready stops the lot and is named. */
  async function makePdfs(quotes: QuoteRow[], profile: CompanyProfile): Promise<Ready[]> {
    const files: Ready[] = [];
    for (let at = 0; at < quotes.length; at += AT_ONCE) {
      setMaking(`Making PDFs (${at} of ${quotes.length})`);
      files.push(...await Promise.all(quotes.slice(at, at + AT_ONCE).map(async (quote) => {
        try {
          const made = await prepare(quote, sendValidUntil(quote, profile.defaultQuoteTerms, today()), profile);
          return { ...made, filename: quotePdfName(quote), blob: await pdfBlob(made.element) };
        } catch (err) {
          throw new ValidationError(`${namedError(quote.ref, err)} Nothing was sent. Untick it to send the others.`);
        }
      })));
    }
    return files;
  }

  /** Said before the e-mails are read: the date a draft without one gets, which its PDF shows and the send saves. */
  function sayDates(quotes: QuoteRow[], profile: CompanyProfile) {
    const dates = datesToFix(quotes, profile.defaultQuoteTerms, today());
    if (dates) toast.info(`Sending sets how long these are valid: ${dates}.`);
  }

  /** Opens the review box, which sends nothing by itself. It has no mail-app way, so without a mail provider the person sends one customer's at a time. */
  async function reviewSeveral(refusal: string) {
    await run(async () => {
      try {
        if (DEMO_MODE || !await emailProviderConnected()) { toast.error(refusal); return; }
        const profile = await requireCompanyProfile();
        const next = await quoteQueueRequest({ ticked, profile, today: today(), prepare, saveSent, onSent, onTrouble });
        const pickable = new Set(next.documents.filter((document) => !document.leftOut).map((document) => document.reference));
        sayDates(ticked.filter((quote) => pickable.has(quote.ref)), profile);
        setQueue(next);
      } catch (err) {
        toast.error(errorText(err));
      }
    });
  }

  async function emailSelected() {
    // One ticked quote: the page's own Send, which also answers why it can't go, or asks about a date that has passed.
    if (ticked.length === 1) { await sendOne(ticked[0]); return; }
    const pick = pickForEmail(ticked, today());
    if (!pick.ok && customersToEmail(ticked, today()) > 1) { await reviewSeveral(pick.reason); return; }
    if (!pick.ok) { toast.error(pick.reason); return; }
    const leftOut = leftOutText(pick.leftOut);
    if (leftOut) toast.info(leftOut);
    if (pick.quotes.length === 1) { await sendOne(pick.quotes[0]); return; }
    await run(async () => {
      try {
        const profile = await requireCompanyProfile();
        const files = await makePdfs(pick.quotes, profile);
        const [first, ...others] = files;
        const quotes = files.map((file) => file.quote);
        const tooBig = invoicePdfsTooBig(files.reduce((sum, file) => sum + file.blob.size, 0), "quotes");
        if (tooBig) throw new ValidationError(tooBig);
        sayDates(pick.quotes, profile);
        const customer = await resolveCustomer(first.quote.customer);
        if (!customer?.email) toast.info(`No email address on file for ${first.quote.customer}. Add one on the Customers page, or type it into the email.`);
        // Without a mail provider (or from "Open in my mail app"): the person's own mail app, every PDF downloaded to attach, then "has it gone?".
        const mailApp = async (subject: string, body: string, to?: string) => {
          openMailDraft(to ?? customer?.email ?? "", subject, body);
          for (const file of files) {
            if (!await downloadPdf(file.element, file.filename, { entityTable: "quotes", entityId: file.quote.ref }, { silent: true })) return;
          }
          toast.success(`${files.length} PDFs downloaded. Attach them to the email that just opened.`);
          setGone(quotes);
        };
        await openDocumentSend({
          request: {
            kind: "quote", recordId: quotes.every((quote) => quote.id) ? first.quote.id : undefined, templateKey: "quote", to: customer?.email,
            vars: quoteEmailVars(first.quote, profile.name), initial: quotesEmailText(quotes, profile.name),
            pdf: { filename: first.filename, build: async () => first.blob },
            also: others.map((file) => ({ recordId: file.quote.id ?? "", pdf: { filename: file.filename, build: async () => file.blob } })),
            unchanged: async () => (await Promise.all(files.map((file) => file.unchanged()))).every(Boolean),
            // Not through run(): the e-mail has gone, so recording it must never be dropped because another action is in flight.
            onSent: () => record(quotes, "The email has gone, but Tolra couldn't mark these as sent."),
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

  async function askToMark() {
    const pick = pickToMark(ticked, today());
    if (!pick.ok) { toast.error(pick.reason); return; }
    await run(async () => {
      try {
        const { defaultQuoteTerms } = await requireCompanyProfile();
        setToMark({ quotes: pick.quotes.map((quote) => ({ quote, validUntil: sendValidUntil(quote, defaultQuoteTerms, today()) })), leftOut: leftOutText(pick.leftOut) });
      } catch (err) {
        toast.error(errorText(err));
      }
    });
  }

  async function markThem({ quotes }: ToMark) {
    const profile = await requireCompanyProfile();
    const dates = new Map(quotes.map(({ quote, validUntil }) => [quote.ref, validUntil]));
    await record(quotes.map(({ quote }) => quote), "These couldn't be marked as sent.", async (quote) => (await prepare(quote, dates.get(quote.ref) ?? null, profile)).quote);
  }

  const count = toMark?.quotes.length ?? 0;
  return (
    <>
      <Button variant="outline" disabled={disabled} onClick={() => void emailSelected()}>{making ?? "Email selected"}</Button>
      <Button variant="outline" disabled={disabled} onClick={() => void askToMark()}>Mark selected as sent</Button>
      <PdfBatchActions items={ticked} describe={pdfDetails} build={buildPdf} noun={QUOTES} zipName="Quotes" disabled={disabled} />
      <BulkSendQueueDialog request={queue} onClose={() => setQueue(null)} />
      <SendEmailDialog request={request} onClose={() => setRequest(null)} />
      <SentConfirmDialog reference={gone ? `the email with ${gone.length} quotes` : null} saving={saving}
        description="Attach every PDF and send the email first. Recording a draft as sent fixes the quote: it can't be edited afterwards."
        onNotYet={() => setGone(null)}
        onSent={() => void run(async () => { if (gone) await record(gone, "Tolra couldn't mark these as sent."); setGone(null); })} />
      <Dialog open={toMark !== null} onOpenChange={(open) => { if (!open && !saving) setToMark(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Mark {count} quote{count === 1 ? "" : "s"} as sent?</DialogTitle>
            <DialogDescription>
              For quotes that went to the customer another way. No email goes out. This fixes {count === 1 ? "the quote: it" : "the quotes: they"} can&apos;t be edited afterwards.{toMark?.leftOut ? ` ${toMark.leftOut}` : ""}
            </DialogDescription>
          </DialogHeader>
          <ul className="max-h-60 space-y-2 overflow-y-auto text-sm" aria-label="Quotes to mark as sent">
            {(toMark?.quotes ?? []).map(({ quote, validUntil }) => (
              <li key={quote.ref} className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)_6rem] gap-x-3 break-words">
                <span className="font-mono">{quote.ref}</span><span>{quote.customer}</span><span className="text-right tabular-nums">{formatQuoteCurrency(quote.value)}</span>
                <span className="col-span-3 text-xs text-slate-600">Valid until {fmtDate(validUntil ?? quote.validUntil)}{validUntil ? " (set now, because it has no date)" : ""}</span>
              </li>
            ))}
          </ul>
          <div className="flex justify-end gap-2">
            <Button variant="outline" disabled={saving} onClick={() => setToMark(null)}>Cancel</Button>
            <Button className="bg-brand text-brand-ink hover:bg-brand-hover" disabled={saving} onClick={() => void run(async () => {
              try { if (toMark) await markThem(toMark); } catch (err) { toast.error(errorText(err)); }
              setToMark(null);
            })}>
              {saving ? "Saving…" : `Mark ${count} as sent`}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
