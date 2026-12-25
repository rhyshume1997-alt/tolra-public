/**
 * BOUNDARY (Reports, Revenue): reads the rows the revenue report is worked out from. SELECT only, under the signed-in person's own session (their company is
 * the row-level-security scope; the service role is never used here). Nothing is written, nothing is saved.
 *
 * Inputs: a Supabase client (or null), the chosen range, and which families may be read (revenueSections: a hidden Invoices or Quotes
 * section returns zero rows silently, so its tables are not read at all; they come back as failed and the page shows its notice). Output: one Read per table: its rows (with `truncated` true when the
 * 20,000-row cap was reached, so the page says "may be incomplete") or { failed: true } when the read errored. It never throws.
 * Every query is bounded by the range: invoices, credit notes, payments and quotes by their own dates; invoice lines, order lines and
 * quote lines by the ids of the rows the range produced. Paged with fetchAll (lib/fetch-all).
 * Each list is asked for as soon as the one it depends on is in; only the ids of one list go into the next.
 * Invoices and quotes are asked for newest first, then by id: past the cap the newest are kept. No figure depends on the order of the rows.
 * Must not change: it stays read-only. The select strings below are the page's own query shapes (the browser test counts them).
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { fetchAll, MAX_LIST_ROWS } from "@/lib/fetch-all";
import { londonMidnight, type NumberCredit, type NumberInvoice } from "@/lib/numbers";
import { inWaves } from "@/lib/reports/in-waves";
import type { CashPayment, PaymentInvoice } from "@/lib/reports/revenue/cash";
import type { InvoiceLineRow, OrderLinePart } from "@/lib/reports/revenue/by-part";
import { dayAfter, type RevenueRange } from "@/lib/reports/revenue/invoiced";
import type { PipelineQuote, PipelineQuoteLine } from "@/lib/reports/revenue/pipeline";

export const REVENUE_SELECT = {
  invoices: "id, customer, status, subtotal, vat, carriage, total, invoice_date, created_at",
  credits: "id, customer, status, vat, total, credit_date",
  payments: "id, amount, paid_on, invoice_id",
  paymentInvoices: "id, customer",
  invoiceLines: "id, invoice_id, quantity, unit_price, sales_order_line_id, line_kind",
  orderLines: "id, part_number",
  quotes: "id, customer, status, valid_until, sent_at",
  quoteLines: "id, quote_id, quantity, unit_price, declined",
} as const;

export type Read<T> = { rows: T[]; truncated: boolean } | { failed: true };
export type RevenueData = {
  invoices: Read<NumberInvoice & { id?: string | null }>;
  credits: Read<NumberCredit>;
  payments: Read<CashPayment>;
  paymentInvoices: Read<PaymentInvoice>;
  invoiceLines: Read<InvoiceLineRow>;
  orderLines: Read<OrderLinePart>;
  quotes: Read<PipelineQuote>;
  quoteLines: Read<PipelineQuoteLine>;
};

type PageResult<T> = PromiseLike<{ data: T[] | null; error: unknown }>;

const iso = (instant: string) => instant.replace(".000Z", "Z");

async function readAll<T extends Record<string, unknown>>(page: (from: number, to: number) => PageResult<T>): Promise<Read<T>> {
  try {
    return await fetchAll<T>(page);
  } catch {
    return { failed: true };
  }
}

/** Rows whose parent ids are listed, in the order of the ids, 20,000 rows at most: the ones past that are dropped and the list is marked as cut. */
async function readByIds<T extends Record<string, unknown>>(ids: string[], page: (chunk: string[], from: number, to: number) => PageResult<T>): Promise<Read<T>> {
  const rows: T[] = [];
  try {
    const read = (chunk: string[]) => fetchAll<T>((from, to) => page(chunk, from, to), { maxRows: MAX_LIST_ROWS - rows.length });
    for await (const wave of inWaves(ids, read)) for (const part of wave) {
      // The parts of a wave were each read with room for all that was left when the wave began.
      const left = MAX_LIST_ROWS - rows.length;
      rows.push(...part.rows.slice(0, left));
      if (part.truncated || part.rows.length >= left) return { rows, truncated: true };
    }
    return { rows, truncated: false };
  } catch {
    return { failed: true };
  }
}

const idsOf = (read: Read<{ id?: string | null }>) => ("rows" in read ? read.rows.map((r) => r.id).filter((id): id is string => Boolean(id)) : []);
const FAILED = { failed: true } as const;

export async function loadRevenue(db: SupabaseClient | null, range: RevenueRange, allow: { invoices: boolean; quotes: boolean } = { invoices: true, quotes: true }): Promise<RevenueData> {
  if (!db) return { invoices: FAILED, credits: FAILED, payments: FAILED, paymentInvoices: FAILED, invoiceLines: FAILED, orderLines: FAILED, quotes: FAILED, quoteLines: FAILED };
  const end = dayAfter(range.to);
  const startAt = iso(londonMidnight(range.from));
  const endAt = iso(londonMidnight(end));

  type Due<K extends keyof RevenueData> = Promise<RevenueData[K]>;
  // An invoice counts on its invoice date, else the day it was made (London): the window is applied to whichever it has.
  const invoices: Due<"invoices"> = Promise.resolve(!allow.invoices ? FAILED : readAll<NumberInvoice & Record<string, unknown>>((from, to) => db.from("invoices").select(REVENUE_SELECT.invoices)
    .or(`invoice_date.gte.${range.from},and(invoice_date.is.null,created_at.gte.${startAt})`)
    .or(`invoice_date.lt.${end},and(invoice_date.is.null,created_at.lt.${endAt})`)
    .order("created_at", { ascending: false }).order("id").range(from, to)));
  const credits: Due<"credits"> = Promise.resolve(!allow.invoices ? FAILED : readAll<NumberCredit & Record<string, unknown>>((from, to) => db.from("credit_notes").select(REVENUE_SELECT.credits).eq("status", "issued").gte("credit_date", range.from).lt("credit_date", end).order("id").range(from, to)));
  const payments: Due<"payments"> = Promise.resolve(!allow.invoices ? FAILED : readAll<CashPayment & Record<string, unknown>>((from, to) => db.from("invoice_payments").select(REVENUE_SELECT.payments).gte("paid_on", range.from).lt("paid_on", end).order("id").range(from, to)));
  const quotes: Due<"quotes"> = Promise.resolve(!allow.quotes ? FAILED : readAll<PipelineQuote & Record<string, unknown>>((from, to) => db.from("quotes").select(REVENUE_SELECT.quotes).eq("status", "sent").gte("sent_at", startAt).lt("sent_at", endAt).order("created_at", { ascending: false }).order("id").range(from, to)));

  // The customer of each payment: its invoice, which may be older than the range, read by id. An invoice not returned stays unknown.
  const paymentInvoices: Due<"paymentInvoices"> = payments.then((read) => "rows" in read
    ? readByIds<PaymentInvoice & Record<string, unknown>>([...new Set(read.rows.map((p) => p.invoice_id).filter((id): id is string => Boolean(id)))], (chunk, from, to) => db.from("invoices").select(REVENUE_SELECT.paymentInvoices).in("id", chunk).order("id").range(from, to))
    : FAILED);
  const invoiceLines: Due<"invoiceLines"> = invoices.then((read) => "rows" in read
    ? readByIds<InvoiceLineRow & Record<string, unknown>>(idsOf(read), (chunk, from, to) => db.from("invoice_line_items").select(REVENUE_SELECT.invoiceLines).in("invoice_id", chunk).order("id").range(from, to))
    : FAILED);
  const orderLines: Due<"orderLines"> = invoiceLines.then((read) => "rows" in read
    ? readByIds<OrderLinePart & Record<string, unknown>>([...new Set(read.rows.map((line) => line.sales_order_line_id).filter((id): id is string => Boolean(id)))], (chunk, from, to) => db.from("sales_order_lines").select(REVENUE_SELECT.orderLines).in("id", chunk).order("id").range(from, to))
    : FAILED);
  const quoteLines: Due<"quoteLines"> = quotes.then((read) => "rows" in read
    ? readByIds<PipelineQuoteLine & Record<string, unknown>>(idsOf(read), (chunk, from, to) => db.from("quote_line_items").select(REVENUE_SELECT.quoteLines).in("quote_id", chunk).order("id").range(from, to))
    : FAILED);
  return {
    invoices: await invoices, credits: await credits, payments: await payments, paymentInvoices: await paymentInvoices,
    invoiceLines: await invoiceLines, orderLines: await orderLines, quotes: await quotes, quoteLines: await quoteLines,
  };
}
