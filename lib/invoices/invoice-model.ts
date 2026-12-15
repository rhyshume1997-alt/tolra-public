/**
 * Inputs: stored invoice records, payment/line rows, company profile, and date bounds.
 * Outputs: derived InvoiceRow objects, totals/integrity checks, late-payer & trend summaries, and invoice line/payment lookup helpers.
 * Must not change: lifecycle/balance derivation rules, pence-exact totals, and `storedTotalsProblem` validation contract.
 */
import { storedTotalsProblem } from "@/components/pdf/pdf-totals";
import { DRAFT_INVOICE_RULE_TITLE } from "@/lib/attention-items";
import type { CompanyProfile } from "@/lib/company";
import { fmtDate, toDateInput } from "@/lib/dates";
import type { TemplateVars } from "@/lib/email/templates/defaults";
import { daysBetween } from "@/lib/invoice-due-dates";
import { gbp } from "@/lib/money";
import type { PaymentOutcome } from "@/lib/payment-attempts";
import { balanceDue, daysPastDue, invoiceLifecycle, invoiceStatus, isPartPaid, isRaised, paidOnTime, paidOnTimeNote } from "@/lib/receivables";
import { supabase } from "@/lib/supabase";

export type InvoiceLine = { description: string; quantity: number; unitPrice: number; vatPct: number; vatExempt?: boolean };

/** What is stored. Status, days overdue etc. are derived from dueDate and the raw status each render. */
export const INVOICE_FILTER_LABELS: Record<string, string> = { overdue: "Overdue invoices", "draft-old": DRAFT_INVOICE_RULE_TITLE };

export type InvoiceBase = {
  id?: string;
  /** ISO timestamp the row was created. */
  createdAt?: string;
  /** invoices.updated_at: the token a draft correction must present (replace_draft_invoice, migration 067). */
  updatedAt?: string;
  /** The invoice number, or for a draft with none a stable key (lib/invoice-ref): use shownInvoiceRef to show it. */
  reference: string;
  /** A draft with no invoice number yet: `reference` is then only a key. */
  unnumbered?: boolean;
  customer: string;
  /** Stored total, including carriage and VAT. */
  amount: number;
  /** Stored subtotal and VAT, as issued (absent on demo data). */
  subtotal?: number;
  vatAmount?: number;
  rawStatus: string;
  /** ISO (YYYY-MM-DD) invoice date. */
  date?: string;
  /** ISO (YYYY-MM-DD) due date. */
  dueDate?: string;
  /** ISO (YYYY-MM-DD) date of supply, when one was set on the draft. Printed only when it differs from `date`. */
  taxPoint?: string;
  terms?: string;
  quoteRef?: string;
  customerPo?: string;
  /** The job the invoice is for (invoices.job_id): where its delivery notes are found when none is linked directly. */
  jobId?: string;
  carriage: number;
  /** "Add VAT" on this invoice (existing invoices: on). */
  vatEnabled: boolean;
  /** Carriage taxed at the standard rate (invoices created with the VAT options; older ones: off). */
  carriageVat: boolean;
  /** Credits applied to the invoice (credit notes, customer credit moved from another invoice; migration 034): they settle part of it but are not payments. */
  credited: number;
  /** Customer credit that left the invoice: refunded, or applied to another invoice. */
  refunded: number;
  /** Everything received so far: the sum of its payments (invoice_payments, migration 032). */
  amountPaid: number;
  /** ISO timestamp the invoice was settled (set when the payment that clears it is recorded). */
  paidAt?: string;
  /** ISO timestamp someone confirmed the invoice e-mail went out (separate from issuing). */
  sentAt?: string;
  /** Imported without payment details: to be confirmed before it counts as owed (migration 027). */
  paymentUnverified?: boolean;
  paymentClaimedAt?: string | null;
  /** The single description/qty/price stored on the invoice header, used when there are no line items. */
  headerLine?: InvoiceLine;
  /** Real line items, when known (demo data). Saved invoices load theirs from invoice_line_items. */
  lines?: InvoiceLine[];
  /** Issuer / customer details recorded when the invoice was issued (migration 019); absent on older invoices. */
  issuerSnapshot?: unknown;
  customerSnapshot?: unknown;
  /** One-line note printed on the invoice (migration 073). undefined: the database has no such column yet; null: none. */
  invoiceNote?: string | null;
  /** Delivery address printed under Deliver To (migration 073). undefined: no such column yet; null: none (the invoice address prints). */
  deliveryAddress?: string | null;
};

export type InvoiceRow = InvoiceBase & {
  /** "closed": draft, void, cancelled or credited; never collected (lib/receivables). */
  status: "overdue" | "outstanding" | "paid" | "closed" | "unverified";
  /** Positive = days past due, negative = days until due, 0 = due today or no due date. */
  daysOverdue: number;
  /** Still to collect: face value minus receipts (0 when paid or closed). */
  balance: number;
  /** Some, but not all, has been received ("Part paid"): still open and collectible for the balance. */
  partPaid: boolean;
};

export const formatInvoiceCurrency = (value: number) => gbp(value, 2);

/** The invoice e-mail's values (Settings > Email templates; lib/email/templates). */
export function invoiceEmailVars(invoice: InvoiceRow, companyName: string): TemplateVars {
  return {
    document_number: invoice.reference,
    company_name: companyName,
    customer_name: invoice.customer,
    total: formatInvoiceCurrency(invoice.amount),
    due_date: invoice.dueDate ? fmtDate(invoice.dueDate) : "",
  };
}

/** Whether a payment with this request id exists on the invoice (and the invoice's figures if so); `error` when it can't be asked. */
export async function findPaymentOutcome(invoiceId: string, requestId: string): Promise<{ outcome: PaymentOutcome | null; error: unknown }> {
  if (!supabase) return { outcome: null, error: new Error("Supabase is not configured.") };
  const found = await supabase.from("invoice_payments").select("id").eq("invoice_id", invoiceId).eq("request_id", requestId).maybeSingle();
  if (found.error) return { outcome: null, error: found.error };
  if (!found.data) return { outcome: null, error: null };
  const inv = await supabase.from("invoices").select("status, amount_paid, credited_amount, refunded_amount, total").eq("id", invoiceId).single();
  if (inv.error) return { outcome: null, error: inv.error };
  return {
    outcome: {
      status: String(inv.data.status),
      amountPaid: Number(inv.data.amount_paid),
      balance: balanceDue(Number(inv.data.total), Number(inv.data.amount_paid), Number(inv.data.credited_amount), Number(inv.data.refunded_amount)),
    },
    error: null,
  };
}

/** How long the payment history may take before its section stops saying "Loading". */
export const PAYMENTS_READ_TIMEOUT_MS = 10_000;

export const UNCERTAIN_PAYMENT_MESSAGE = "We couldn't confirm whether this payment was saved: it may have been. Press Check and save to find out. The same payment is never recorded twice.";

export function deriveInvoiceRow(base: InvoiceBase, today: string): InvoiceRow {
  const lifecycle = invoiceLifecycle(base.rawStatus);
  if (lifecycle === "paid") return { ...base, status: "paid", daysOverdue: 0, balance: 0, partPaid: false };
  if (lifecycle === "closed") return { ...base, status: "closed", daysOverdue: 0, balance: 0, partPaid: false };
  // Imported without payment details: neither owed nor paid until someone checks (migration 027).
  if (base.paymentUnverified) return { ...base, status: "unverified", daysOverdue: 0, balance: 0, partPaid: false };
  const daysOverdue = daysPastDue(base.dueDate, today) ?? 0;
  const partPaid = isPartPaid({ status: base.rawStatus, total: base.amount, amount_paid: base.amountPaid, credited_amount: base.credited, refunded_amount: base.refunded });
  return { ...base, status: daysOverdue > 0 ? "overdue" : "outstanding", daysOverdue, balance: balanceDue(base.amount, base.amountPaid, base.credited, base.refunded), partPaid };
}

/** Demo mode only. JNR's real records are imported lazily so they never ship in the production bundle. */
export async function loadDemoInvoices(): Promise<InvoiceBase[]> {
  const m = await import("@/lib/jnr-test-data");
  return m.JNR_TEST_INVOICES.map((invoice): InvoiceBase => ({
    reference: invoice.ref,
    customer: invoice.customer,
    amount: invoice.total,
    credited: 0,
    refunded: 0,
    rawStatus: invoiceStatus(invoice.status),
    date: invoice.date,
    dueDate: invoice.dueDate,
    terms: invoice.terms,
    quoteRef: invoice.quoteRef,
    customerPo: invoice.customerPo,
    carriage: 0,
    vatEnabled: true,
    carriageVat: false,
    amountPaid: invoice.total,
    lines: invoice.lines,
  }));
}

export async function fetchInvoiceLines(invoice: InvoiceBase): Promise<InvoiceLine[]> {
  if (invoice.lines?.length) return invoice.lines;
  if (!supabase || !invoice.id) return invoice.headerLine ? [invoice.headerLine] : [];
  const { data, error } = await supabase.from("invoice_line_items").select("description, quantity, unit_price, vat_pct, vat_exempt").eq("invoice_id", invoice.id).order("position");
  if (error) throw error;
  const lines = (data ?? []).map((row) => ({ description: String(row.description || ""), quantity: Number(row.quantity || 0), unitPrice: Number(row.unit_price || 0), vatPct: Number(row.vat_pct ?? 20), vatExempt: Boolean(row.vat_exempt) }));
  return lines.length ? lines : invoice.headerLine ? [invoice.headerLine] : [];
}

export function invoiceStoredTotals(invoice: InvoiceBase) {
  return { reference: invoice.reference, issued: invoice.rawStatus !== "draft", total: invoice.amount, subtotal: invoice.subtotal, vat: invoice.vatAmount };
}

/** Why this invoice can't be printed from its lines (they don't add up to its stored totals), or null. */
export function invoiceTotalsProblem(invoice: InvoiceBase, lines: InvoiceLine[], company: CompanyProfile) {
  return storedTotalsProblem({
    lineItems: lines,
    carriage: invoice.carriage,
    showVat: invoice.vatEnabled,
    carriageVat: invoice.carriageVat,
    company,
    storedTotals: invoiceStoredTotals(invoice),
  });
}

export type LatePayerSummary = {
  customer: string;
  label: "CHRONIC" | "WATCH";
  color: string;
  late: string;
  avg: string;
  owed: number;
  worst: number;
};

/** Customers with overdue invoices, worst first (top 3), computed from the loaded invoices. */
export function computeLatePayers(invoices: InvoiceRow[]): LatePayerSummary[] {
  const byCustomer = new Map<string, { overdue: InvoiceRow[]; total: number; owed: number }>();
  for (const invoice of invoices) {
    const entry = byCustomer.get(invoice.customer) ?? { overdue: [], total: 0, owed: 0 };
    entry.total += 1;
    if (invoice.status === "overdue") {
      entry.overdue.push(invoice);
      entry.owed += invoice.balance;
    }
    byCustomer.set(invoice.customer, entry);
  }
  return [...byCustomer.entries()]
    .filter(([, entry]) => entry.overdue.length)
    .map(([customer, entry]) => {
      const avgDays = Math.round(entry.overdue.reduce((sum, invoice) => sum + invoice.daysOverdue, 0) / entry.overdue.length);
      const worst = Math.max(...entry.overdue.map((invoice) => invoice.daysOverdue));
      return {
        customer,
        label: worst > 60 ? ("CHRONIC" as const) : ("WATCH" as const),
        color: worst > 60 ? "bg-red-600" : "bg-amber-500",
        late: `${entry.overdue.length}/${entry.total} overdue`,
        avg: `avg ${avgDays} days late`,
        owed: entry.owed,
        worst,
      };
    })
    .sort((a, b) => b.worst - a.worst)
    .slice(0, 3);
}

/** Invoicing trends for the chosen date range, from real invoice and payment dates. */
export function computeInvoiceTrends(invoices: InvoiceRow[], trendRange: { from: string; to: string }) {
  // Raised = issued in the range (drafts, void and cancelled are not raised); paid on time = lib/receivables paidOnTime.
  const inRange = invoices.filter((invoice) => invoice.date && invoice.date >= trendRange.from && invoice.date <= trendRange.to && isRaised(invoice.rawStatus));
  const paid = inRange.filter((invoice) => invoice.status === "paid" && invoice.paidAt && invoice.dueDate);
  const onTime = paidOnTime(inRange.map((invoice) => ({ status: invoice.rawStatus, payment_unverified: invoice.paymentUnverified, due_date: invoice.dueDate ?? null, paid_at: invoice.paidAt ?? null })));
  const lateDays = [
    ...paid.map((invoice) => Math.max(0, daysBetween(toDateInput(invoice.paidAt), invoice.dueDate as string))).filter((days) => days > 0),
    ...inRange.filter((invoice) => invoice.status === "overdue").map((invoice) => invoice.daysOverdue),
  ];
  return {
    raised: inRange.length,
    onTime: onTime.rate === null ? "—" : `${onTime.rate}%`,
    onTimeOf: paidOnTimeNote(onTime),
    avgLate: lateDays.length ? String(Math.round(lateDays.reduce((a, b) => a + b, 0) / lateDays.length)) : "—",
  };
}
