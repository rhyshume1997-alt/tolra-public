/**
 * BOUNDARY (Numbers): from the rows of the page's five reads to the figures it shows, for a chosen number of London months. Pure: no
 * React, no I/O; every rule is in lib/numbers.
 * Inputs: the rows (each list read in full, or marked as failed) with the moment they were read, and the number of months.
 * Outputs: `periods` and `view` (cash by month, the two totals, customers, machine hours).
 * Must not change: a list that failed is null or undefined in the view, never 0. The rows may have been read for a longer stretch than
 * `months`: every figure is cut to its own months here, so it is the same figure as from rows read for exactly those months
 * (tests/unit/numbers-kept.test.ts compares them).
 */
import {
  cashByMonth,
  customerConcentration,
  invoicedByMonth,
  londonMonthsEnding,
  machineHours,
  receivedByMonth,
  sumOrNull,
  windowOf,
  type NumberCredit,
  type NumberInvoice,
  type NumberMachine,
  type NumberPayment,
  type NumberRun,
  type Period,
} from "@/lib/numbers";

export type NumbersRead<T> = { rows: T[] } | { failed: true };
export type NumbersRows = {
  now: Date;
  invoices: NumbersRead<NumberInvoice>;
  credits: NumbersRead<NumberCredit>;
  payments: NumbersRead<NumberPayment>;
  machines: NumbersRead<NumberMachine>;
  runs: NumbersRead<NumberRun>;
};

const rowsOf = <T,>(read: NumbersRead<T>): T[] | null => ("rows" in read ? read.rows : null);

/** True when every one of the five lists was read. */
export const allRead = ({ invoices, credits, payments, machines, runs }: NumbersRows): boolean =>
  [invoices, credits, payments, machines, runs].every((read) => "rows" in read);

export const numbersPeriods = (data: NumbersRows | null, months: number): Period[] => londonMonthsEnding(data?.now ?? new Date(), months);

export function numbersView(data: NumbersRows, periods: Period[]) {
  const invoices = rowsOf(data.invoices);
  const credits = rowsOf(data.credits);
  const payments = rowsOf(data.payments);
  const machines = rowsOf(data.machines);
  const runs = rowsOf(data.runs);
  const w = windowOf(periods);
  const invoiced = invoices && credits ? invoicedByMonth(invoices, credits, periods) : null;
  const received = payments ? receivedByMonth(payments, periods) : null;
  const cash = cashByMonth(periods, invoiced, received);
  return {
    cash,
    invoicedTotal: invoiced ? sumOrNull(cash.map((m) => m.invoiced)) : null,
    receivedTotal: received ? sumOrNull(cash.map((m) => m.received)) : null,
    invoicedRead: Boolean(invoiced),
    receivedRead: Boolean(received),
    customers: invoices && credits ? customerConcentration(invoices, credits, w) : undefined,
    machines: machines && runs ? machineHours(runs, machines, w, data.now) : null,
  };
}
