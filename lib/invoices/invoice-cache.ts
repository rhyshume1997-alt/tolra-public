/**
 * BOUNDARY (module 4, Invoices): tenant-scoped in-memory stale-while-revalidate cache and DOM page size for the Invoices list.
 * Inputs: signed-in organization id and invoice list snapshot (rows, autoDrafted map, draftJobs map).
 * Outputs: cached snapshot for that exact organization or null when absent/expired/unscoped.
 * Must not change: strictly tenant-scoped (missing organization id never reads or writes cache); never persisted to disk;
 * mutations always re-fetch fresh rows from Supabase and overwrite the cached snapshot.
 */
import type { InvoiceBase } from "@/lib/invoices/invoice-model";
import type { FlowJob } from "@/lib/job-flow";

export const INVOICE_CACHE_TTL_MS = 60_000;
export const INVOICE_PAGE_SIZE = 100;
const MAX_ENTRIES = 8;

export type CachedInvoiceList = {
  rows: InvoiceBase[];
  autoDrafted: Map<string, string>;
  draftJobs: Map<string, FlowJob>;
};

type CacheEntry = {
  orgId: string;
  storedAt: number;
  value: CachedInvoiceList;
};

const entries = new Map<string, CacheEntry>();

/** Returns a fresh cached invoice list for this exact company, or null. */
export function readInvoiceListCache(
  orgId: string | null | undefined,
  maxAgeMs = INVOICE_CACHE_TTL_MS,
  now = Date.now(),
): CachedInvoiceList | null {
  if (!orgId) return null;
  const entry = entries.get(orgId);
  if (!entry) return null;
  if (entry.orgId !== orgId || now - entry.storedAt > maxAgeMs) {
    entries.delete(orgId);
    return null;
  }
  return entry.value;
}

/** Stores an invoice list snapshot for this exact company (bounded in memory). */
export function writeInvoiceListCache(
  orgId: string | null | undefined,
  value: CachedInvoiceList,
  now = Date.now(),
): void {
  if (!orgId) return;
  if (entries.has(orgId)) entries.delete(orgId);
  entries.set(orgId, { orgId, storedAt: now, value });
  while (entries.size > MAX_ENTRIES) {
    const oldest = entries.keys().next().value;
    if (oldest === undefined) break;
    entries.delete(oldest);
  }
}

/** Clears cached invoice list snapshots (all companies, or one company when orgId is given). */
export function clearInvoiceListCache(orgId?: string): void {
  if (!orgId) {
    entries.clear();
    return;
  }
  entries.delete(orgId);
}
