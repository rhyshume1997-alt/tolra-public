/**
 * BOUNDARY (Invoices, payments; p207): recording one payment, with the question asked first when it is more than the invoice owes.
 * Inputs: the invoice as the person sees it, what was typed, and what they agreed to. Outputs: the question (or why it can't be), the
 * database's answer, and the words of the result.
 * Must not change: a payment up to the balance goes to record_invoice_payment exactly as before and is never asked about. Only an extra the
 * person has just agreed to goes to record_invoice_overpayment, with that exact extra and the amount received they saw, so the database
 * refuses it when either has moved. Until p207 is applied, more than the balance is refused in the words used before.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { databaseHasFunction, forgetDatabaseHasFunction, missingDbObject } from "@/lib/db-features";
import type { InvoiceRow } from "@/lib/invoices/invoice-model";
import { gbp } from "@/lib/money";
import type { PaymentAttempt, PaymentOutcome } from "@/lib/payment-attempts";
import { overpaymentOf, paymentAmountProblem } from "@/lib/payments";
import { balanceDue } from "@/lib/receivables";

type Figures = Pick<InvoiceRow, "reference" | "amount" | "amountPaid" | "credited" | "refunded" | "status" | "paymentUnverified">;

/** The most record_invoice_overpayment takes as one payment. */
const MOST = 99_999_999.99;

export const NEEDS_207 = "More than the balance can't be recorded until the database update is applied. Nothing was saved.";

/** The question about one typed amount and date. It stops applying as soon as either is changed (see questionStands). */
export type ExtraQuestion = { reference: string; amount: string; paidOn: string; extra: number; text: string; yes: string };

const owes = (invoice: Figures) => balanceDue(invoice.amount, invoice.amountPaid, invoice.credited, invoice.refunded);

/** What stops an extra being told apart on this invoice (the database refuses the same two), or null. */
export function extraNotAllowed(invoice: Figures): string | null {
  if (invoice.paymentUnverified) return `${invoice.reference} has imported payments still to be confirmed: confirm them before recording more than it owes.`;
  if (invoice.status === "paid" && invoice.amountPaid <= 0) return `${invoice.reference} is marked paid but what was received was never recorded, so extra money can't be told apart.`;
  return null;
}

/** Whether a paid invoice offers "Record extra payment": something was recorded on it, and nothing waits to be confirmed. */
export const takesExtra = (invoice: Figures) => invoice.status === "paid" && extraNotAllowed(invoice) === null;

/** The question for an amount above the balance, or why it is refused. */
export async function askAboutExtra(invoice: Figures, typed: string, paidOn: string): Promise<{ problem: string; question: null } | { problem: null; question: ExtraQuestion }> {
  const amount = Number(typed);
  const balance = owes(invoice);
  const refuse = (problem: string) => ({ problem, question: null });
  if (!(await databaseHasFunction("record_invoice_overpayment"))) return refuse(paymentAmountProblem(amount, balance) ?? NEEDS_207);
  const stopped = extraNotAllowed(invoice);
  if (stopped) return refuse(stopped);
  if (amount > MOST) return refuse("That is too much for one payment. Check the amount.");
  const extra = overpaymentOf(amount, balance);
  const use = "It can be used on another of their invoices, or an admin can refund it.";
  const text = balance > 0
    ? `That is ${gbp(extra, 2)} more than ${invoice.reference} owes (${gbp(balance, 2)}). If the customer really paid ${gbp(amount, 2)}, the extra ${gbp(extra, 2)} is kept as customer credit. ${use}`
    : `${invoice.reference} is already paid. If the customer really paid another ${gbp(amount, 2)}, it is kept as customer credit. ${use}`;
  return { problem: null, question: { reference: invoice.reference, amount: typed, paidOn, extra, text, yes: `Yes, record ${gbp(amount, 2)}` } };
}

/** The question, while the box still holds what it was asked about; otherwise null, so it has to be asked again. */
export function questionStands(question: ExtraQuestion | null, now: { reference?: string; amount: string; paidOn: string }): ExtraQuestion | null {
  return question && question.reference === now.reference && question.amount === now.amount && question.paidOn === now.paidOn ? question : null;
}

/**
 * Sends one attempt. `agreed` is the extra the person said yes to (0: none). An attempt whose own extra is anything else goes to the
 * ordinary function, which refuses more than the balance: nothing above the balance is ever saved without its own yes.
 */
export async function sendPayment(client: Pick<SupabaseClient, "rpc">, invoice: Figures & { id?: string }, attempt: PaymentAttempt, agreed = 0): Promise<{ outcome: PaymentOutcome | null; error: unknown }> {
  const amount = Number(attempt.amount);
  const extra = overpaymentOf(amount, owes(invoice));
  const over = extra > 0 && extra === agreed;
  const values = { p_request_id: attempt.requestId, p_invoice: invoice.id, p_amount: amount, p_paid_on: attempt.paidOn, p_method: attempt.method || null, p_reference: attempt.reference || null };
  const { data, error } = over
    ? await client.rpc("record_invoice_overpayment", { ...values, p_credit: extra, p_seen_paid: invoice.amountPaid })
    : await client.rpc("record_invoice_payment", values);
  if (error) {
    // The function isn't there, so nothing ran. Said as a refusal: otherwise the invoice would be marked "may have been saved".
    if (over && missingDbObject(error)) {
      forgetDatabaseHasFunction("record_invoice_overpayment");
      return { outcome: null, error: { code: "22023", message: NEEDS_207 } };
    }
    return { outcome: null, error };
  }
  const r = data as { status: string; amount_paid: number; balance_due: number };
  return { outcome: { status: r.status, amountPaid: Number(r.amount_paid), balance: Number(r.balance_due) }, error: null };
}

/** The message once an extra is saved. `held` is all the customer credit now on the invoice; `extra` what this payment added to it. */
export function extraSavedMessage(reference: string, r: { recovered: boolean; amount: number; extra: number; held: number }): string {
  if (r.recovered) return `The payment on ${reference} had been saved. It is paid, with ${gbp(r.held, 2)} of customer credit`;
  if (r.extra >= r.amount) return `${gbp(r.amount, 2)} recorded on ${reference} and kept as customer credit`;
  return `${reference} paid in full - ${gbp(r.amount, 2)} received, ${gbp(r.extra, 2)} kept as customer credit`;
}

/**
 * Said before a payment is reversed when customer credit already used or refunded will then be owed on top of the invoice's own total.
 * Only what this reversal adds above that total counts: an invoice that goes back to owing its total or less (paid twice, one of the two
 * reversed) says nothing. Null when it doesn't apply (always, on an invoice never overpaid).
 */
export function reversalOwesExtra(invoice: Figures | null, reversing: number): string | null {
  if (!invoice || invoice.refunded <= invoice.credited) return null;
  const after = invoice.amountPaid - reversing;
  const used = overpaymentOf(balanceDue(invoice.amount, after, invoice.credited, invoice.refunded), Math.max(invoice.amount, owes(invoice)));
  return used > 0 ? `${gbp(used, 2)} of this money was already used on another invoice or refunded, so ${invoice.reference} will show that as owed too.` : null;
}
