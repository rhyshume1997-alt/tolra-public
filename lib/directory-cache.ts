/**
 * BOUNDARY (module 5, Customers & Suppliers): tenant-scoped in-memory stale-while-revalidate cache and display page size.
 * Inputs: signed-in organization id, directory scope ("customers" | "suppliers" | "document_customers"), optional TTL.
 * Outputs: cached list snapshot for that exact organization and scope, or null when absent/expired/unscoped.
 * `directoryChanges`: how many times a customer or supplier was saved, or everything was dropped, in this tab: rows whose read began under another number
 * may be from before it.
 * Must not change: strictly tenant-scoped (missing organization id never reads or writes cache); never persisted to disk;
 * switching company, signing out, or mutating records must never surface stale or cross-tenant data.
 */

import { keptList } from "@/lib/kept-lists";

/**
 * How long a list is kept for a return visit. Five minutes, not the half hour of the other lists. It is shown at once and always read
 * again behind the page, the customer names found on documents ("document_customers") included.
 */
export const DIRECTORY_CACHE_TTL_MS = 5 * 60_000;
export const DIRECTORY_PAGE_SIZE = 100;
const MAX_ENTRIES = 16;

/** "document_customers": the names on documents, apart from the saved customers, so saving a customer doesn't mean reading every document again. */
export type DirectoryScope = "customers" | "suppliers" | "document_customers";

type CacheEntry = {
  orgId: string;
  scope: DirectoryScope;
  storedAt: number;
  value: unknown;
};

const entries = new Map<string, CacheEntry>();
let changes = 0;
export const directoryChanges = (): number => changes;

function keyOf(orgId: string, scope: DirectoryScope): string {
  return `${orgId}::${scope}`;
}

/** Returns a fresh cached directory snapshot for this exact company and scope, or null. */
export function readDirectoryCache<T>(
  orgId: string | null | undefined,
  scope: DirectoryScope,
  maxAgeMs = DIRECTORY_CACHE_TTL_MS,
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

/** Stores a directory snapshot for this exact company and scope (bounded in memory). */
export function writeDirectoryCache<T>(
  orgId: string | null | undefined,
  scope: DirectoryScope,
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

/** Invalidates a single directory scope for one company (e.g. after saving or deleting a record). */
export function invalidateDirectoryCache(orgId: string | null | undefined, scope: DirectoryScope): void {
  changes += 1;
  if (!orgId) return;
  entries.delete(keyOf(orgId, scope));
}

/** Clears cached directory snapshots (all companies, or one company when orgId is given). */
export function clearDirectoryCache(orgId?: string): void {
  changes += 1;
  if (!orgId) {
    entries.clear();
    return;
  }
  for (const [key, entry] of entries) {
    if (entry.orgId === orgId) entries.delete(key);
  }
}

keptList(() => clearDirectoryCache());
