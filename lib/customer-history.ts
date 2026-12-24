/**
 * BOUNDARY (Module 5 — Customers): read-only commercial history summary for one customer (quotes, win rate,
 * active jobs, open sales orders, and admin-only invoiced ex-VAT / balance owed).
 * Inputs: a Supabase-shaped read client, customer name, and whether the caller's role may view invoice money (admin only).
 * Outputs: deterministic CustomerHistorySummary; throws on database errors or truncated reads (fail closed).
 * Must not change: strictly READ-ONLY (zero DB migrations, zero writes); never reads `invoices` when `includeMoney` is false
 * (office never sees invoice money on overview panels); winRatePct is null when 0 quotes are decided (never a fake 100% or 0%).
 */
import { fetchAll } from "@/lib/fetch-all";
import { isCancelledJob } from "@/lib/job-status";
import { storedQuoteStatus } from "@/lib/quote-status";
import { invoiceLifecycle, owed } from "@/lib/receivables";

export type CustomerQuoteRow = {
  id?: string;
  customer?: string | null;
  status?: string | null;
};

export type CustomerJobRow = {
  id?: string;
  customer?: string | null;
  status?: string | null;
  finished_at?: string | null;
};

export type CustomerSalesOrderRow = {
  id?: string;
  customer?: string | null;
  status?: string | null;
};

export type CustomerInvoiceRow = {
  id?: string;
  customer?: string | null;
  status?: string | null;
  subtotal?: number | null;
  total?: number | null;
  amount_paid?: number | null;
  credited_amount?: number | null;
  refunded_amount?: number | null;
  payment_unverified?: boolean | null;
};

export type CustomerHistorySummary = {
  quotesTotal: number;
  quotesOpen: number;
  quotesWon: number;
  quotesDecided: number;
  /** Whole-percent quote win rate (won / (won + rejected)), or null when 0 quotes are decided. */
  winRatePct: number | null;
  jobsTotal: number;
  jobsActive: number;
  salesOrdersTotal: number;
  salesOrdersOpen: number;
  /** Admin-only invoice figures (null when includeMoney is false). */
  invoicedExVat: number | null;
  balanceOwed: number | null;
};

type PageReply = PromiseLike<{ data: unknown; error: unknown }>;
export type CustomerHistoryClient = {
  from: (table: string) => {
    select: (columns: string) => {
      ilike: (column: string, pattern: string) => {
        order: (column: string) => {
          range: (from: number, to: number) => PageReply;
        };
      };
    };
  };
};

const norm = (value: unknown) => String(value ?? "").trim().toLowerCase();
const roundPence = (value: number) => Math.round(value * 100) / 100;

/** Escapes %, _ and \ for an exact case-insensitive PostgREST ilike match (no surrounding % wildcards). */
export function exactCustomerIlike(name: string): string {
  return name.trim().replace(/[\\%_]/g, "\\$&");
}

/** Pure commercial history calculation over one customer's rows. */
export function computeCustomerHistory(input: {
  quotes: readonly CustomerQuoteRow[];
  jobs: readonly CustomerJobRow[];
  salesOrders: readonly CustomerSalesOrderRow[];
  invoices: readonly CustomerInvoiceRow[] | null;
}): CustomerHistorySummary {
  let quotesTotal = 0;
  let quotesOpen = 0;
  let quotesWon = 0;
  let quotesDecided = 0;

  for (const row of input.quotes) {
    const status = storedQuoteStatus(row.status as string | null | undefined);
    if (status === "superseded") continue;
    quotesTotal += 1;
    if (status === "draft" || status === "sent") quotesOpen += 1;
    if (status === "accepted") {
      quotesWon += 1;
      quotesDecided += 1;
    } else if (status === "rejected" || status === "expired") {
      quotesDecided += 1;
    }
  }

  let jobsTotal = 0;
  let jobsActive = 0;
  for (const row of input.jobs) {
    jobsTotal += 1;
    if (!row.finished_at && !isCancelledJob(row)) jobsActive += 1;
  }

  let salesOrdersTotal = 0;
  let salesOrdersOpen = 0;
  for (const row of input.salesOrders) {
    salesOrdersTotal += 1;
    const status = norm(row.status);
    if (!["despatched", "closed", "cancelled"].includes(status)) salesOrdersOpen += 1;
  }

  let invoicedExVat: number | null = null;
  let balanceOwed: number | null = null;
  if (input.invoices !== null) {
    let invoiced = 0;
    let owing = 0;
    for (const inv of input.invoices) {
      const lifecycle = invoiceLifecycle(inv.status ?? undefined);
      if (lifecycle === "closed") continue;
      invoiced += Number(inv.subtotal ?? 0) || 0;
      if (lifecycle === "collectible" && !inv.payment_unverified) {
        owing += owed({
          status: inv.status ?? undefined,
          total: Number(inv.total ?? 0),
          amount_paid: Number(inv.amount_paid ?? 0),
          credited_amount: Number(inv.credited_amount ?? 0),
          refunded_amount: Number(inv.refunded_amount ?? 0),
          payment_unverified: Boolean(inv.payment_unverified),
        });
      }
    }
    invoicedExVat = roundPence(invoiced);
    balanceOwed = roundPence(owing);
  }

  return {
    quotesTotal,
    quotesOpen,
    quotesWon,
    quotesDecided,
    winRatePct: quotesDecided > 0 ? Math.round((quotesWon / quotesDecided) * 100) : null,
    jobsTotal,
    jobsActive,
    salesOrdersTotal,
    salesOrdersOpen,
    invoicedExVat,
    balanceOwed,
  };
}

async function readCustomerTable<T extends Record<string, unknown>>(
  client: CustomerHistoryClient,
  table: string,
  columns: string,
  customerName: string,
): Promise<T[]> {
  const key = norm(customerName);
  const pattern = exactCustomerIlike(customerName);
  const { rows, truncated } = await fetchAll<T>((from, to) =>
    client.from(table).select(columns).ilike("customer", pattern).order("id").range(from, to) as never,
  );
  if (truncated) {
    throw new Error(`Customer ${table.replaceAll("_", " ")} history is too large to summarise completely right now.`);
  }
  return rows.filter((row) => norm(row.customer) === key);
}

/**
 * Loads one customer's commercial history under the caller's own session & RLS.
 * Only reads `invoices` when `includeMoney` is true (admin). Throws on any DB error or truncation.
 */
export async function loadCustomerHistory(
  client: CustomerHistoryClient | null | undefined,
  customerName: string,
  options: { includeMoney: boolean },
): Promise<CustomerHistorySummary> {
  if (!client || !customerName.trim()) {
    return computeCustomerHistory({ quotes: [], jobs: [], salesOrders: [], invoices: options.includeMoney ? [] : null });
  }

  const [quotes, jobs, salesOrders, invoices] = await Promise.all([
    readCustomerTable<CustomerQuoteRow>(client, "quotes", "id, customer, status", customerName),
    readCustomerTable<CustomerJobRow>(client, "jobs", "id, customer, status, finished_at", customerName),
    readCustomerTable<CustomerSalesOrderRow>(client, "sales_orders", "id, customer, status", customerName),
    options.includeMoney
      ? readCustomerTable<CustomerInvoiceRow>(
          client,
          "invoices",
          "id, customer, status, subtotal, total, amount_paid, credited_amount, refunded_amount, payment_unverified",
          customerName,
        )
      : Promise.resolve(null),
  ]);

  return computeCustomerHistory({ quotes, jobs, salesOrders, invoices });
}
