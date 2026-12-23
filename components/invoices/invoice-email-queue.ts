"use client";

/**
 * BOUNDARY (module 4, Invoices): what the review box for several customers' e-mails (components/email/bulk-send-queue-dialog) needs for ticked invoices.
 * Inputs: the ticked invoices, the page's own PDF builder and what to tell the page. Outputs: how many customers they are for, and the request that
 * opens the box, one e-mail for each customer. Must not change: NOTHING IS SENT here, only the box's own Send button sends; drafts and void invoices
 * are left out by name; no more invoices than one review holds, said before any PDF is made; just before an e-mail goes, each of its invoices is read
 * again, and one that has changed (or can't be read) stops that e-mail and says why; an address is saved on a customer only from the person's press;
 * an invoice shows as sent only once the database confirmed it.
 */
import type { ReactElement } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";

import type { BulkSendRequest } from "@/components/email/bulk-send-queue-dialog";
import { auditEvent } from "@/lib/audit";
import type { CompanyProfile } from "@/lib/company";
import { type CustomerRecord, fetchCustomers, saveCustomer } from "@/lib/customers";
import { fmtDate } from "@/lib/dates";
import { pdfBlob } from "@/lib/download-pdf";
import { invoiceLeftOut, queueSizeProblem } from "@/lib/email/bulk-send-queue";
import { renderTemplate } from "@/lib/email/templates/defaults";
import { loadTemplateOverride } from "@/lib/email/templates/store";
import { recordInvoicesSent } from "@/lib/invoice-sent";
import { invoicesEmailText } from "@/lib/invoices/invoice-bundle";
import { invoiceEmailVars, type InvoiceRow } from "@/lib/invoices/invoice-model";
import { nameKey } from "@/lib/list-lookup";
import { toPence } from "@/lib/money";
import { balanceDue } from "@/lib/receivables";
import { supabase } from "@/lib/supabase";
import { ValidationError } from "@/lib/validation/schemas";

/** How many customers the ticked invoices would go to. A draft or void one goes to nobody, so it doesn't count. */
export function customersToEmail(ticked: ReadonlyArray<Pick<InvoiceRow, "customer" | "rawStatus">>): number {
  return new Set(ticked.filter((invoice) => !invoiceLeftOut(invoice.rawStatus)).map((invoice) => nameKey(invoice.customer))).size;
}

type InvoiceState = { id: string; total: unknown; amount_paid: unknown; credited_amount: unknown; refunded_amount: unknown; sent_date: string | null; updated_at: string | null };
const leftToPay = (...amounts: unknown[]) => { const [total, paid, credited, refunded] = amounts.map((amount) => Number(amount ?? 0)); return toPence(balanceDue(total, paid, credited, refunded)); };
const moment = (value: string | null | undefined) => (value ? new Date(value).getTime() : null);

async function readStates(client: Pick<SupabaseClient, "from">, ids: string[]): Promise<Map<string, InvoiceState>> {
  if (!ids.length) return new Map();
  const { data, error } = await client.from("invoices").select("id, total, amount_paid, credited_amount, refunded_amount, sent_date, updated_at").in("id", ids);
  if (error) throw new ValidationError("The invoices couldn't be checked. Try again.");
  return new Map((data as InvoiceState[] | null ?? []).map((row) => [String(row.id), row]));
}

/**
 * Throws, in words, when an invoice isn't as it was. The amount left to pay and the sent date are held against the list's own row, which the PDF is
 * made from; updated_at against the reading taken as the box opened (the list's own isn't moved on when an invoice is marked as sent from it).
 * Recording an e-mail moves on only that e-mail's own invoices, and no other e-mail of the queue holds them.
 */
async function stillTheSame(client: Pick<SupabaseClient, "from">, invoice: InvoiceRow & { id: string }, atOpening: InvoiceState | undefined): Promise<boolean> {
  const now = (await readStates(client, [invoice.id])).get(invoice.id);
  const why = !now || !atOpening ? "it couldn't be read"
    : leftToPay(now.total, now.amount_paid, now.credited_amount, now.refunded_amount) !== leftToPay(invoice.amount, invoice.amountPaid, invoice.credited, invoice.refunded) ? "the amount left to pay is different"
      : moment(now.sent_date) !== moment(invoice.sentAt) ? "its sent date is different, so someone may already have sent it"
        : moment(now.updated_at) !== moment(atOpening.updated_at) ? "it was edited" : null;
  if (why) throw new ValidationError(`${invoice.reference} isn't as it was when you opened this box: ${why}. Nothing was sent just now. Close the box, refresh the page and start again.`);
  return true;
}

/** Reads the company's own wording, then the request for the box. The PDFs are made once the box is open. */
export async function invoiceQueueRequest({ ticked, profile, buildPdf, onSent, onTrouble }: {
  ticked: readonly InvoiceRow[];
  profile: CompanyProfile;
  buildPdf: (invoice: InvoiceRow, profile: CompanyProfile) => Promise<ReactElement>;
  /** Recorded as sent (invoices by reference): show it and untick them. */
  onSent: (references: string[], sentAt: string) => void;
  /** Something wasn't recorded: read the list again. */
  onTrouble: () => void;
}): Promise<BulkSendRequest<InvoiceRow>> {
  const client = supabase;
  if (!client) throw new Error("Supabase is not configured.");
  const going = ticked.filter((invoice) => !invoiceLeftOut(invoice.rawStatus));
  const tooMany = queueSizeProblem(going.length, "invoices");
  if (tooMany) throw new ValidationError(tooMany);
  const [override, atOpening] = await Promise.all([loadTemplateOverride(client, "invoice"), readStates(client, going.flatMap((invoice) => (invoice.id ? [invoice.id] : [])))]);
  return {
    kind: "invoice",
    party: "customer",
    documents: ticked.map((invoice) => ({
      id: invoice.id, reference: invoice.reference, partyName: invoice.customer, date: invoice.date, amount: invoice.amount, record: invoice,
      leftOut: invoiceLeftOut(invoice.rawStatus), sentBefore: invoice.sentAt ? fmtDate(invoice.sentAt) : null,
      unchanged: async () => Boolean(invoice.id) && stillTheSame(client, { ...invoice, id: invoice.id! }, atOpening.get(invoice.id!)),
      pdf: { filename: `invoice-${invoice.reference}.pdf`, build: async () => pdfBlob(await buildPdf(invoice, profile)) },
    })),
    loadParties: fetchCustomers,
    // The wording each has on its own: the company's "Invoice" template for one, the list with the total for several.
    compose: (invoices) => {
      if (invoices.length > 1) return invoicesEmailText(invoices, profile.name);
      const { subject, text } = renderTemplate("invoice", invoiceEmailVars(invoices[0], profile.name), override);
      return { subject, body: text };
    },
    saveEmail: (party, email) => saveCustomer({ ...(party as CustomerRecord), email }),
    recordSent: async (ids, sentAt) => {
      const { confirmed, error } = await recordInvoicesSent(client, ids, sentAt).catch((reason: unknown) => ({ confirmed: [] as string[], error: reason }));
      // The box names the ones that weren't recorded; the page reads the list again.
      if (error) console.error(error);
      if (confirmed.length < ids.length) onTrouble();
      return { confirmed };
    },
    onRecorded: (ids, sentAt) => {
      const references = ticked.flatMap((invoice) => (invoice.id && ids.includes(invoice.id) ? [invoice.reference] : []));
      onSent(references, sentAt);
      for (const reference of references) void auditEvent({ action: "SEND", entityTable: "invoices", entityId: reference });
    },
  };
}
