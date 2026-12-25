/**
 * BOUNDARY (module 4, Invoices / Delivery Notes / Purchase Orders): tenant-scoped in-memory SWR cache, DOM page size,
 * lightweight list column projection (deferring heavy JSONB snapshots to single-invoice detail/PDF), and lazy snapshot loader.
 * Inputs: signed-in organization id, Supabase client, and list snapshots.
 * Outputs: cached snapshots for that exact organization or null when absent/expired/unscoped, plus invoice rows and on-demand snapshots;
 * `beginModule4Read`: whether a read begun now may still be used when its answer is in.
 * Must not change: strictly tenant-scoped (missing organization id never reads or writes cache); never persisted to disk;
 * list projection automatically falls back to `*` if a column is absent on an older database; every change drops the company's cached
 * lists (noteModule4Change); a snapshot read that fails, or finds no invoice, is an error and never an empty snapshot, because an issued
 * invoice without its snapshot would print and send with today's company and customer details.
 */
import { missingDbObject } from "@/lib/db-features";
import { fetchAll } from "@/lib/fetch-all";
import type { InvoiceBase } from "@/lib/invoices/invoice-model";
import { keptList, sincePersonHere } from "@/lib/kept-lists";
import { ValidationError } from "@/lib/validation/validation-error";

/**
 * How long a list is kept for a return visit. Half an hour, so going back to a tab shows the list at once: kept rows are only ever looked at
 * (use-module4-list.ts keeps them unusable until the fresh read is in), and a change drops them whatever their age.
 */
export const INVOICE_CACHE_TTL_MS = 30 * 60_000;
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
  /** Only the newest invoices, not every one: to look at. No count, total or "nothing found" may be taken from them. */
  part?: true;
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

keptList(() => clearInvoiceListCache());

let changes = 0;

/** How many changes were made in this tab so far: a list read that began under another number is out of date (use-module4-list.ts). */
export function module4Changes(): number {
  return changes;
}

/** Call it as a list read starts, wherever that is (a tap, or the page); `land()` once its rows are in: false when something was changed meanwhile. */
export function beginModule4Read(): { land: () => boolean } {
  const before = changes;
  return { land: () => changes === before };
}

/**
 * Something on Invoices, Delivery notes or Purchase orders was changed. A change on one page shows on the others (sending a note out makes
 * a draft invoice), so all three cached lists of the company go, and any list read already on its way is read again before it is used.
 */
export function noteModule4Change(orgId: string | null | undefined): void {
  changes += 1;
  if (orgId) clearInvoiceListCache(orgId);
}

type InvoicePage = PromiseLike<{ data: Array<Record<string, unknown>> | null; error: unknown }>;
type InvoicePageClient = {
  from: (table: "invoices") => {
    select: (columns: string) => {
      order: (column: string, opts?: { ascending?: boolean }) => {
        order: (column: string) => {
          range: (from: number, to: number) => InvoicePage & { abortSignal?: (signal: AbortSignal) => InvoicePage };
        };
      };
    };
  };
};

/** `signal` stops the read when nobody will use it; the others are lib/fetch-all's. */
export type InvoiceRowsRead = { signal?: AbortSignal; expect?: number; pageSize?: number; maxRows?: number };

/**
 * Fetches all invoices without heavy JSONB snapshot columns (falling back to `*` only if an older database lacks a listed column).
 */
export async function fetchInvoiceListRows(client: InvoicePageClient, { signal, ...paging }: InvoiceRowsRead = {}): Promise<{ rows: Array<Record<string, unknown>>; truncated: boolean }> {
  const read = (columns: string) => fetchAll((from, to) => {
    const page = client.from("invoices").select(columns).order("created_at", { ascending: false }).order("id").range(from, to);
    return signal && page.abortSignal ? page.abortSignal(signal) : page;
  }, paging);
  try {
    return await read(INVOICE_LIST_COLUMNS);
  } catch (err) {
    if (!missingDbObject(err as { code?: string; message?: string })) throw err;
    return await read("*");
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

export const SNAPSHOT_UNREAD_MESSAGE = "Couldn't load the company and customer details recorded when this invoice was issued, so it can't be printed or sent yet. Try again.";

/** The details recorded at issue couldn't be read. `code` is one whose own wording lib/friendly-error shows, so the PDF toast says this sentence too. */
export class InvoiceSnapshotError extends ValidationError {
  readonly code = "22023";
  constructor() {
    super(SNAPSHOT_UNREAD_MESSAGE);
    this.name = "InvoiceSnapshotError";
  }
}

/**
 * Loads `issuer_snapshot` and `customer_snapshot` for one invoice (memoised per invoice id: they never change once issued). Throws
 * InvoiceSnapshotError when the read fails or finds no invoice; both undefined only when that invoice really has none (before 019, imported).
 */
export async function fetchInvoiceSnapshots(client: InvoiceSnapshotClient, invoiceId: string): Promise<InvoiceSnapshots> {
  const cached = snapshotCache.get(invoiceId);
  if (cached) return cached;
  const mayKeep = sincePersonHere();
  let data: Record<string, unknown> | null = null;
  try {
    const answer = await client.from("invoices").select("issuer_snapshot, customer_snapshot").eq("id", invoiceId).maybeSingle();
    if (answer.error) console.error(answer.error);
    else data = answer.data;
  } catch (err) {
    console.error(err);
  }
  if (!data) throw new InvoiceSnapshotError();
  const result: InvoiceSnapshots = {
    issuerSnapshot: data.issuer_snapshot ?? undefined,
    customerSnapshot: data.customer_snapshot ?? undefined,
  };
  if (!mayKeep()) return result;
  if (snapshotCache.size >= 100) {
    const oldest = snapshotCache.keys().next().value;
    if (oldest !== undefined) snapshotCache.delete(oldest);
  }
  snapshotCache.set(invoiceId, result);
  return result;
}

/**
 * The invoice with the details recorded at issue, as it must be shown, printed and sent. A draft (it follows today's details), one that
 * already carries them and one that has none come back as they are. Throws InvoiceSnapshotError when they couldn't be read.
 */
export async function invoiceAsIssued<T extends InvoiceBase>(client: object | null, invoice: T): Promise<T> {
  if (!client || !invoice.id || invoice.rawStatus === "draft" || invoice.issuerSnapshot !== undefined || invoice.customerSnapshot !== undefined) return invoice;
  const recorded = await fetchInvoiceSnapshots(client as InvoiceSnapshotClient, invoice.id);
  return recorded.issuerSnapshot === undefined && recorded.customerSnapshot === undefined ? invoice : { ...invoice, ...recorded };
}
