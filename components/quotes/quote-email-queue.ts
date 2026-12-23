"use client";

/**
 * BOUNDARY (module 3, Quotes): what the review box for several customers' e-mails (components/email/bulk-send-queue-dialog) needs for ticked quotes.
 * Inputs: the ticked quotes, and the page's own "make ready to send" and "record as sent" for one quote. Output: the request that opens the box, one
 * e-mail for each customer. Must not change: NOTHING IS SENT here, only the box's own Send button sends; every quote is made ready by the page's
 * single-quote path (details as they are now, its valid-until date, its status read again), once for each review; quotes that can't go are left out by
 * name; a quote shows as sent only once the database confirmed it; an address is saved on a customer only from the person's press.
 */
import type { ReactElement } from "react";

import type { BulkSendRequest } from "@/components/email/bulk-send-queue-dialog";
import type { CompanyProfile } from "@/lib/company";
import { type CustomerRecord, fetchCustomers, saveCustomer } from "@/lib/customers";
import { calendarDate, fmtDate } from "@/lib/dates";
import { pdfBlob } from "@/lib/download-pdf";
import { queueSizeProblem } from "@/lib/email/bulk-send-queue";
import { renderTemplate } from "@/lib/email/templates/defaults";
import { loadTemplateOverride } from "@/lib/email/templates/store";
import { quoteLeftOut, quotesEmailText } from "@/lib/quotes/quote-bundle";
import { formatQuoteCurrency, type QuoteRow } from "@/lib/quotes/quote-model";
import { sendValidUntil } from "@/lib/quote-status";
import { supabase } from "@/lib/supabase";
import { ValidationError } from "@/lib/validation/schemas";

/** One quote made ready by the page: as it is now, its PDF, and the check asked again just before it goes. */
export type ReadyQuote = { quote: QuoteRow; element: ReactElement; unchanged: () => Promise<boolean> };
/** The page's single-quote path up to the send. `validUntil`: the date a draft without one gets (null: it has one). */
export type PrepareQuote = (quote: QuoteRow, validUntil: string | null, profile: CompanyProfile) => Promise<ReadyQuote>;

export const quotePdfName = (quote: Pick<QuoteRow, "ref">) => `quote-${quote.ref.replace(/\s+/g, "-")}.pdf`;
export const quoteEmailVars = (quote: QuoteRow, companyName: string) => ({ document_number: quote.ref, company_name: companyName, customer_name: quote.customer, total: formatQuoteCurrency(quote.value) });

/** Reads the company's own wording, then the request for the box. The PDFs are made once the box is open. */
export async function quoteQueueRequest({ ticked, profile, today, prepare, saveSent, onSent, onTrouble }: {
  ticked: readonly QuoteRow[];
  profile: CompanyProfile;
  today: string;
  prepare: PrepareQuote;
  /** Records one quote as sent, with the page's own checks; throws when the database didn't confirm it. */
  saveSent: (quote: QuoteRow) => Promise<void>;
  /** Recorded as sent (quotes by number): untick them. */
  onSent: (refs: string[]) => void;
  /** Something wasn't recorded: read the list again. */
  onTrouble: () => void;
}): Promise<BulkSendRequest<QuoteRow>> {
  if (!supabase) throw new Error("Supabase is not configured.");
  const tooMany = queueSizeProblem(ticked.filter((quote) => !quoteLeftOut(quote, today)).length, "quotes");
  if (tooMany) throw new ValidationError(tooMany);
  const override = await loadTemplateOverride(supabase, "quote");
  const making = new Map<string, Promise<ReadyQuote>>();
  const ready = new Map<string, ReadyQuote>();
  /** Once for each quote: making one ready saves a draft again, and a second save from the same starting point would be refused. */
  const makeReady = (quote: QuoteRow, id: string) => {
    const already = making.get(id);
    if (already) return already;
    const started = prepare(quote, sendValidUntil(quote, profile.defaultQuoteTerms, today), profile).then((made) => { ready.set(id, made); return made; });
    making.set(id, started);
    return started;
  };
  const asItGoes = (quote: QuoteRow) => ready.get(quote.id ?? "")?.quote ?? quote;
  return {
    kind: "quote",
    party: "customer",
    documents: ticked.map((quote) => ({
      id: quote.id, reference: quote.ref, partyName: quote.customer, date: calendarDate(quote.date), amount: quote.value, record: quote,
      leftOut: quoteLeftOut(quote, today), sentBefore: quote.sentAt ? fmtDate(quote.sentAt) : quote.rawStatus === "sent" ? "date not known" : null,
      unchanged: async () => (await ready.get(quote.id ?? "")?.unchanged()) ?? false,
      pdf: { filename: quotePdfName(quote), build: async () => pdfBlob((await makeReady(quote, quote.id ?? "")).element) },
    })),
    loadParties: fetchCustomers,
    // The wording each has on its own: the company's "Quote" template for one, the list with prices for several.
    compose: (records) => {
      const quotes = records.map(asItGoes);
      if (quotes.length > 1) return quotesEmailText(quotes, profile.name);
      const { subject, text } = renderTemplate("quote", quoteEmailVars(quotes[0], profile.name), override);
      return { subject, body: text };
    },
    saveEmail: (party, email) => saveCustomer({ ...(party as CustomerRecord), email }),
    recordSent: async (ids) => {
      const confirmed: string[] = [];
      for (const id of ids) {
        const made = ready.get(id);
        if (!made) continue;
        // One that isn't confirmed doesn't stop the others; the box names it.
        try { await saveSent(made.quote); confirmed.push(id); } catch (err) { console.error(err); }
      }
      if (confirmed.length < ids.length) onTrouble();
      return { confirmed };
    },
    onRecorded: (ids) => onSent(ticked.flatMap((quote) => (quote.id && ids.includes(quote.id) ? [quote.ref] : []))),
  };
}
