/**
 * BOUNDARY (module 3, Quotes / RFQ / Sales Orders): tenant-scoped in-memory stale-while-revalidate cache and DOM page size.
 * Inputs: signed-in organization id, scope ("quotes" | "sales_orders" | "rfqs"), and optional TTL.
 * Outputs: cached snapshot for that exact organization and scope, or null when absent/expired/unscoped.
 * Must not change: strictly tenant-scoped (missing organization id never reads or writes cache); never persisted to disk;
 * mutations always re-fetch fresh rows from Supabase and overwrite the cached snapshot.
 */

export const SALES_CACHE_TTL_MS = 60_000;
export const SALES_PAGE_SIZE = 100;
const MAX_ENTRIES = 16;

export type SalesScope = "quotes" | "sales_orders" | "rfqs";

type CacheEntry = {
  orgId: string;
  scope: SalesScope;
  storedAt: number;
  value: unknown;
};

const entries = new Map<string, CacheEntry>();

function keyOf(orgId: string, scope: SalesScope): string {
  return `${orgId}::${scope}`;
}

/** Returns a fresh cached Module 3 list snapshot for this exact company and scope, or null. */
export function readSalesCache<T>(
  orgId: string | null | undefined,
  scope: SalesScope,
  maxAgeMs = SALES_CACHE_TTL_MS,
  now = Date.now(),
): T | null {
  if (!orgId) return null;
  const key = keyOf(orgId, scope);
  const entry = entries.get(key);
  if (!entry) return null;
  if (entry.orgId !== orgId || now - entry.storedAt > maxAgeMs) {
    entries.delete(key);
    return null;
  }
  return entry.value as T;
}

/** Stores a Module 3 list snapshot for this exact company and scope (bounded in memory). */
export function writeSalesCache<T>(
  orgId: string | null | undefined,
  scope: SalesScope,
  value: T,
  now = Date.now(),
): void {
  if (!orgId) return;
  const key = keyOf(orgId, scope);
  if (entries.has(key)) entries.delete(key);
  entries.set(key, { orgId, scope, storedAt: now, value });
  while (entries.size > MAX_ENTRIES) {
    const oldest = entries.keys().next().value;
    if (oldest === undefined) break;
    entries.delete(oldest);
  }
}

/** Clears cached Module 3 snapshots (all companies, or one company when orgId is given). */
export function clearSalesCache(orgId?: string): void {
  if (!orgId) {
    entries.clear();
    return;
  }
  for (const [key, entry] of entries) {
    if (entry.orgId === orgId) entries.delete(key);
  }
}
