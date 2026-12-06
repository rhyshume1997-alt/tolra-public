/**
 * BOUNDARY (Module 4 — Invoices): the Aged Debtors summary. Pure (no React, no I/O, no queries, no writes).
 * Inputs: the invoice rows /invoices has already loaded (status, total, receipts, credits, refunds, payment-unverified flag, due date,
 * customer) and `today` as a UK calendar date (YYYY-MM-DD).
 * Output: each open collectible balance in exactly one bucket — Current (not yet due, or due today), 1–30, 31–60, 61–90, Over 90
 * days overdue, or No due date (never guessed into a bucket) — with totals in integer pence and a per-customer breakdown sorted by
 * oldest, then largest, overdue balance.
 * What is owed and whether an invoice is collectible come ONLY from lib/receivables (owed, daysPastDue): drafts, void, cancelled,
 * credited, written-off, paid and payment-to-confirm invoices are never in it, and the grand total equals the sum of owed().
 * Must not change: no parallel status or balance maths here; money stays in pence until display.
 */
import { toPence } from "@/lib/money";
import { daysPastDue, owed } from "@/lib/receivables";
import type { SheetColumn } from "@/lib/spreadsheet";

export type AgedBucketKey = "current" | "d1_30" | "d31_60" | "d61_90" | "d90_plus" | "no_due_date";

export const AGED_BUCKETS: { key: AgedBucketKey; label: string }[] = [
  { key: "current", label: "Current (not yet due)" },
  { key: "d1_30", label: "1–30 days overdue" },
  { key: "d31_60", label: "31–60 days overdue" },
  { key: "d61_90", label: "61–90 days overdue" },
  { key: "d90_plus", label: "Over 90 days overdue" },
  { key: "no_due_date", label: "No due date" },
];

/** The fields read from each loaded invoice (the /invoices row shape). */
export type AgedInvoiceInput = {
  id?: string;
  reference?: string | null;
  customer?: string | null;
  rawStatus?: string | null;
  amount?: number | null;
  amountPaid?: number | null;
  credited?: number | null;
  refunded?: number | null;
  paymentUnverified?: boolean | null;
  dueDate?: string | null;
};

export type AgedBuckets = Record<AgedBucketKey, number>;
export type AgedCustomer = { customer: string; buckets: AgedBuckets; totalPence: number; overduePence: number; oldestDays: number | null; invoiceCount: number };
export type AgedDebtors = { buckets: AgedBuckets; totalPence: number; overduePence: number; invoiceCount: number; customers: AgedCustomer[] };

const emptyBuckets = (): AgedBuckets => ({ current: 0, d1_30: 0, d31_60: 0, d61_90: 0, d90_plus: 0, no_due_date: 0 });
const OVERDUE: AgedBucketKey[] = ["d1_30", "d31_60", "d61_90", "d90_plus"];

/** The bucket for a number of days past due (null = no due date). Due today (0) is Current, not overdue. */
export function agedBucket(days: number | null): AgedBucketKey {
  if (days === null) return "no_due_date";
  if (days <= 0) return "current";
  if (days <= 30) return "d1_30";
  if (days <= 60) return "d31_60";
  if (days <= 90) return "d61_90";
  return "d90_plus";
}

/** Pence still to collect on one invoice: exactly lib/receivables' owed() (0 when not collectible). */
export function owedPence(invoice: AgedInvoiceInput): number {
  return toPence(owed({
    status: invoice.rawStatus ?? null, total: invoice.amount ?? 0, amount_paid: invoice.amountPaid ?? 0,
    credited_amount: invoice.credited ?? 0, refunded_amount: invoice.refunded ?? 0, payment_unverified: invoice.paymentUnverified ?? false,
  }));
}

export function agedDebtors(invoices: readonly AgedInvoiceInput[], today: string): AgedDebtors {
  const out: AgedDebtors = { buckets: emptyBuckets(), totalPence: 0, overduePence: 0, invoiceCount: 0, customers: [] };
  const byCustomer = new Map<string, AgedCustomer>();
  for (const invoice of invoices) {
    const pence = owedPence(invoice);
    if (pence <= 0) continue;
    const days = daysPastDue(invoice.dueDate, today);
    const key = agedBucket(days);
    const name = String(invoice.customer ?? "").trim() || "(no customer)";
    const row = byCustomer.get(name) ?? { customer: name, buckets: emptyBuckets(), totalPence: 0, overduePence: 0, oldestDays: null, invoiceCount: 0 };
    row.buckets[key] += pence;
    row.totalPence += pence;
    row.invoiceCount += 1;
    out.buckets[key] += pence;
    out.totalPence += pence;
    out.invoiceCount += 1;
    if (OVERDUE.includes(key)) {
      row.overduePence += pence;
      out.overduePence += pence;
      row.oldestDays = Math.max(row.oldestDays ?? 0, days as number);
    }
    byCustomer.set(name, row);
  }
  out.customers = [...byCustomer.values()].sort((a, b) =>
    (b.oldestDays ?? 0) - (a.oldestDays ?? 0) || b.overduePence - a.overduePence || b.totalPence - a.totalPence || a.customer.localeCompare(b.customer, "en-GB"));
  return out;
}

const pounds = (pence: number) => pence / 100;

/** The CSV: one row per customer, money in pounds (2 dp), then a Total row. */
export const AGED_CSV_COLUMNS: SheetColumn<AgedCustomer>[] = [
  { header: "Customer", type: "text", value: (r) => r.customer },
  ...AGED_BUCKETS.map((b): SheetColumn<AgedCustomer> => ({ header: b.label, type: "money", value: (r) => pounds(r.buckets[b.key]) })),
  { header: "Total owed", type: "money", value: (r) => pounds(r.totalPence) },
  { header: "Oldest days overdue", type: "number", value: (r) => r.oldestDays ?? "" },
  { header: "Open invoices", type: "number", value: (r) => r.invoiceCount },
];

export function agedCsvRows(result: AgedDebtors): AgedCustomer[] {
  const oldest = result.customers.reduce<number | null>((max, c) => (c.oldestDays === null ? max : Math.max(max ?? 0, c.oldestDays)), null);
  return [...result.customers, { customer: "Total", buckets: result.buckets, totalPence: result.totalPence, overduePence: result.overduePence, oldestDays: oldest, invoiceCount: result.invoiceCount }];
}
