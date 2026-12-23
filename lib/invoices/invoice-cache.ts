/**
 * BOUNDARY (module 4, Invoices / Delivery Notes / Purchase Orders): tenant-scoped in-memory SWR cache, DOM page size,
 * lightweight list column projection (deferring heavy JSONB snapshots to single-invoice detail/PDF), and lazy snapshot loader.
 * Inputs: signed-in organization id, Supabase client, and list snapshots.
 * Outputs: cached snapshots for that exact organization or null when absent/expired/unscoped, plus invoice rows and on-demand snapshots.
 * Must not change: strictly tenant-scoped (missing organization id never reads or writes cache); never persisted to disk;
 * list projection automatically falls back to `*` if a column is absent on an older database; mutations always re-fetch fresh rows.
 */
import { missingDbObject } from "@/lib/db-features";
import { fetchAll } from "@/lib/fetch-all";
import type { InvoiceBase } from "@/lib/invoices/invoice-model";
import type { FlowJob } from "@/lib/job-flow";

export const INVOICE_CACHE_TTL_MS = 60_000;
export const INVOICE_PAGE_SIZE = 100;
const MAX_ENTRIES = 16;

/**
 * Columns needed by the Invoices list, aging, trends, and exports. Deliberately omits heavy JSONB
 * `issuer_snapshot` and `customer_snapshot` blobs (loaded on demand when opening or printing a single invoice).
 */
export const INVOICE_LIST_COLUMNS = [
  "id",
  "invoice_date",
  "created_at",
  "updated_at",
  "due_date",
  "tax_point",
  "terms",
  "quote_ref",
  "customer_po",
  "job_id",
  "carriage",
  "vat_enabled",
  "carriage_vat",
  "amount_paid",
  "credited_amount",
  "refunded_amount",
  "paid_at",
  "invoice_ref",
  "sent_date",
  "payment_unverified",
  "payment_claimed_at",
  "customer",
  "total",
  "subtotal",
  "vat",
  "status",
  "description",
  "quantity",
  "unit_price",
  "invoice_note",
  "delivery_address",
].join(", ");

export type CachedInvoiceList = {
  rows: InvoiceBase[];
  autoDrafted: Map<string, string>;
  draftJobs: Map<string, FlowJob>;
};

export type InvoiceSnapshots = {
  issuerSnapshot?: unknown;
  customerSnapshot?: unknown;
};

type CacheEntry = {
  orgId: string;
  storedAt: number;
  value: unknown;
};

const entries = new Map<string, CacheEntry>();
const snapshotCache = new Map<string, InvoiceSnapshots>();

function scopedKey(orgId: string, scope: string): string {
  return `${orgId}::${scope}`;
}

/** Returns a fresh cached Module 4 list snapshot for this exact company and scope, or null. */
export function readModule4Cache<T>(
  orgId: string | null | undefined,
  scope: string,
  maxAgeMs = INVOICE_CACHE_TTL_MS,
  now = Date.now(),
): T | null {
  if (!orgId || !scope) return null;
  const key = scopedKey(orgId, scope);
  const entry = entries.get(key);
  if (!entry) return null;
  if (entry.orgId !== orgId || now - entry.storedAt > maxAgeMs) {
    entries.delete(key);
    return null;
  }
  return entry.value as T;
}

/** Stores a Module 4 list snapshot for this exact company and scope (bounded in memory). */
export function writeModule4Cache<T>(
  orgId: string | null | undefined,
  scope: string,
  value: T,
  now = Date.now(),
): void {
  if (!orgId || !scope) return;
  const key = scopedKey(orgId, scope);
  if (entries.has(key)) entries.delete(key);
  entries.set(key, { orgId, storedAt: now, value });
  while (entries.size > MAX_ENTRIES) {
    const oldest = entries.keys().next().value;
    if (oldest === undefined) break;
    entries.delete(oldest);
  }
}

/** Returns a fresh cached invoice list for this exact company, or null. */
export function readInvoiceListCache(
  orgId: string | null | undefined,
  maxAgeMs = INVOICE_CACHE_TTL_MS,
  now = Date.now(),
): CachedInvoiceList | null {
  return readModule4Cache<CachedInvoiceList>(orgId, "invoices", maxAgeMs, now);
}

/** Stores an invoice list snapshot for this exact company (bounded in memory). */
export function writeInvoiceListCache(
  orgId: string | null | undefined,
  value: CachedInvoiceList,
  now = Date.now(),
): void {
  writeModule4Cache(orgId, "invoices", value, now);
}

/** Clears cached Module 4 snapshots (all companies, or one company when orgId is given). */
export function clearInvoiceListCache(orgId?: string): void {
  if (!orgId) {
    entries.clear();
    snapshotCache.clear();
    return;
  }
  for (const [key, entry] of entries) {
    if (entry.orgId === orgId) entries.delete(key);
  }
}

type InvoicePageClient = {
  from: (table: "invoices") => {
    select: (columns: string) => {
      order: (column: string, opts?: { ascending?: boolean }) => {
        order: (column: string) => {
          range: (from: number, to: number) => PromiseLike<{ data: Array<Record<string, unknown>> | null; error: unknown }>;
        };
      };
    };
  };
};

/**
 * Fetches all invoices without heavy JSONB snapshot columns (falling back to `*` only if an older database lacks a listed column).
 */
export async function fetchInvoiceListRows(client: InvoicePageClient): Promise<{ rows: Array<Record<string, unknown>>; truncated: boolean }> {
  try {
    return await fetchAll((from, to) =>
      client.from("invoices").select(INVOICE_LIST_COLUMNS).order("created_at", { ascending: false }).order("id").range(from, to),
    );
  } catch (err) {
    if (!missingDbObject(err as { code?: string; message?: string })) throw err;
    return await fetchAll((from, to) =>
      client.from("invoices").select("*").order("created_at", { ascending: false }).order("id").range(from, to),
    );
  }
}

type InvoiceSnapshotClient = {
  from: (table: "invoices") => {
    select: (columns: string) => {
      eq: (column: string, value: string) => {
        maybeSingle: () => PromiseLike<{ data: Record<string, unknown> | null; error: unknown }>;
      };
    };
  };
};

/** Loads `issuer_snapshot` and `customer_snapshot` on demand for one invoice (memoised per invoice id). */
export async function fetchInvoiceSnapshots(client: InvoiceSnapshotClient, invoiceId: string): Promise<InvoiceSnapshots> {
  const cached = snapshotCache.get(invoiceId);
  if (cached) return cached;
  const { data, error } = await client.from("invoices").select("issuer_snapshot, customer_snapshot").eq("id", invoiceId).maybeSingle();
  if (error || !data) return {};
  const result: InvoiceSnapshots = {
    issuerSnapshot: data.issuer_snapshot ?? undefined,
    customerSnapshot: data.customer_snapshot ?? undefined,
  };
  if (snapshotCache.size >= 100) {
    const oldest = snapshotCache.keys().next().value;
    if (oldest !== undefined) snapshotCache.delete(oldest);
  }
  snapshotCache.set(invoiceId, result);
  return result;
}
