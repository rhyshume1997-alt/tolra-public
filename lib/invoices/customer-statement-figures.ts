/**
 * BOUNDARY (module 4, Invoices): the figures of one customer's statement of account. Pure: no reads, no writes, nothing sent.
 * Inputs: the customer's invoice rows as stored, their unallocated credit in pence, and the day the statement is made (YYYY-MM-DD, UK).
 * Outputs: the invoices still to be paid (total, paid, credited, refunded, balance), the ageing, the total due, the PDF's file name.
 * Used by both the statement e-mail draft and the statement PDF (lib/email/customer-statement.ts), so the two can never disagree.
 * Must not change: what is owed and which invoices count come only from lib/receivables, and the ageing only from lib/aged-debtors; money is in
 * whole pence; an amount that can't be read stops the statement; unallocated credit is shown apart and never taken off the total.
 */
import { type AgedBuckets, agedDebtors } from "@/lib/aged-debtors";
import { calendarDate } from "@/lib/dates";
import { fromPence, toPence } from "@/lib/money";
import { balanceDue, daysPastDue, invoiceLifecycle } from "@/lib/receivables";

/** A reason a statement can't be made, in words for the person. `status` is what a route answers with. */
export class StatementError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
    this.name = "StatementError";
  }
}

export const STATEMENT_INVOICE_COLUMNS = "id, invoice_ref, customer, total, amount_paid, credited_amount, refunded_amount, status, due_date, payment_unverified, invoice_date, created_at";

export type StatementInvoiceRow = {
  id?: unknown; invoice_ref?: unknown; total?: unknown; amount_paid?: unknown; credited_amount?: unknown; refunded_amount?: unknown;
  status?: unknown; due_date?: unknown; payment_unverified?: unknown; invoice_date?: unknown; created_at?: unknown;
};

/** One invoice still to be paid. total - paid - credited + refunded = balance, in pence. Dates are YYYY-MM-DD, "" when there is none. */
export type StatementInvoice = {
  id: string; reference: string; date: string; due: string;
  totalPence: number; paidPence: number; creditedPence: number; refundedPence: number; balancePence: number;
};

/** The invoices that go on a statement, in the order given, and how many imported ones were left out because their payments aren't confirmed. */
export function statementInvoices(rows: readonly StatementInvoiceRow[]): { invoices: StatementInvoice[]; unconfirmed: number } {
  const invoices: StatementInvoice[] = [];
  let unconfirmed = 0;
  for (const row of rows) {
    // A missing status is a draft (lib/receivables invoiceStatus), so it is passed on as it is, never as the word "null".
    if (invoiceLifecycle(row.status == null ? null : String(row.status)) !== "collectible") continue;
    if (row.payment_unverified) { unconfirmed += 1; continue; }
    const values = [row.total, row.amount_paid, row.credited_amount, row.refunded_amount].map((v) => v == null ? 0 : Number(v));
    if (values.some((v) => !Number.isFinite(v))) throw new StatementError("An invoice amount is invalid. Nothing was drafted.");
    const balancePence = toPence(balanceDue(values[0], values[1], values[2], values[3]));
    if (balancePence <= 0) continue;
    if (!row.invoice_ref) throw new StatementError("An outstanding invoice has no number. Nothing was drafted.");
    const [totalPence, paidPence, creditedPence, refundedPence] = values.map(toPence);
    // The invoice's own date, else the day it was made: the same rule as the Invoices list.
    const date = calendarDate(row.invoice_date) || calendarDate(row.created_at);
    invoices.push({ id: String(row.id), reference: String(row.invoice_ref), date, due: String(row.due_date ?? ""), totalPence, paidPence, creditedPence, refundedPence, balancePence });
  }
  return { invoices, unconfirmed };
}

export const statementTotalPence = (invoices: readonly StatementInvoice[]) => invoices.reduce((sum, row) => sum + row.balancePence, 0);

/** Everything a statement PDF prints about the customer (the company's own details come from its profile, as on an invoice). */
export type StatementFigures = {
  customerId: string;
  customer: string;
  address: string;
  /** The customer's e-mail address on file, "" when there is none. */
  email: string;
  asAt: string;
  /** Oldest first. */
  invoices: StatementInvoice[];
  ageing: AgedBuckets;
  totalDuePence: number;
  overduePence: number;
  /** Paid or credited beyond their invoices and not yet used: shown apart, never taken off the total. */
  creditPence: number;
  /** Imported invoices left out because nobody has confirmed what was paid on them. */
  unconfirmed: number;
};

export function statementFigures(input: {
  customerId: string; customer: string; address: string; email: string; asAt: string;
  invoices: readonly StatementInvoice[]; creditPence: number; unconfirmed: number;
}): StatementFigures {
  const aged = agedDebtors(input.invoices.map((row) => ({
    customer: input.customer, rawStatus: "issued", amount: fromPence(row.totalPence), amountPaid: fromPence(row.paidPence),
    credited: fromPence(row.creditedPence), refunded: fromPence(row.refundedPence), dueDate: row.due || null,
  })), input.asAt);
  const totalDuePence = statementTotalPence(input.invoices);
  if (aged.totalPence !== totalDuePence) throw new StatementError("The statement's figures don't add up, so it wasn't made. Check this customer's invoices.");
  return {
    ...input,
    invoices: [...input.invoices].sort((a, b) => a.date.localeCompare(b.date) || a.reference.localeCompare(b.reference, "en-GB", { numeric: true })),
    ageing: aged.buckets, totalDuePence, overduePence: aged.overduePence,
  };
}

/** Whole days an invoice is overdue on the statement's day; 0 when it isn't, or has no due date. */
export const daysOverdue = (invoice: Pick<StatementInvoice, "due">, asAt: string) => Math.max(0, daysPastDue(invoice.due || null, asAt) ?? 0);

/** "statement-acme-example-ltd-2026-11-05.pdf": the only file name the send route accepts for this customer on this day. */
export function statementFileName(customer: string, asAt: string): string {
  const name = customer.normalize("NFKD").toLowerCase().replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").slice(0, 60).replace(/^-+|-+$/g, "");
  return `statement-${name || "customer"}-${asAt}.pdf`;
}
