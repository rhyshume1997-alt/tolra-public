/**
 * BOUNDARY (module 7, Dashboard): in-memory stale-while-revalidate cache for Dashboard snapshots.
 * Inputs: signed-in organization id, view scope (e.g. "admin", "office", "workshop:<userId>"), and optional TTL.
 * Outputs: cached snapshot for that exact organization and scope, or null when absent/expired/unscoped.
 * Must not change: strictly tenant-scoped (missing organization id never reads or writes cache); never persisted to disk;
 * switching company or signing out must never surface another company's figures.
 */

import { keptList } from "@/lib/kept-lists";

/**
 * How long the figures are kept for a return visit. Five minutes, not the half hour of the lists that say "Updating the list…": kept figures
 * look like fresh ones for the moment until the fresh read is in.
 */
export const DASHBOARD_CACHE_TTL_MS = 5 * 60_000;
const MAX_ENTRIES = 24;

type CacheEntry = {
  orgId: string;
  storedAt: number;
  value: unknown;
};

const entries = new Map<string, CacheEntry>();

function keyOf(orgId: string, scope: string): string {
  return `${orgId}::${scope}`;
}

/** Returns a fresh cached snapshot for this exact company and scope, or null. */
export function readDashboardCache<T>(
  orgId: string | null | undefined,
  scope: string,
  maxAgeMs = DASHBOARD_CACHE_TTL_MS,
  now = Date.now(),
): T | null {
  if (!orgId || !scope) return null;
  const key = keyOf(orgId, scope);
  const entry = entries.get(key);
  if (!entry) return null;
  if (entry.orgId !== orgId || now - entry.storedAt > maxAgeMs) {
    entries.delete(key);
    return null;
  }
  return entry.value as T;
}

/** Stores a Dashboard snapshot for this exact company and scope (bounded in memory). */
export function writeDashboardCache<T>(
  orgId: string | null | undefined,
  scope: string,
  value: T,
  now = Date.now(),
): void {
  if (!orgId || !scope) return;
  const key = keyOf(orgId, scope);
  if (entries.has(key)) entries.delete(key);
  entries.set(key, { orgId, storedAt: now, value });
  while (entries.size > MAX_ENTRIES) {
    const oldest = entries.keys().next().value;
    if (oldest === undefined) break;
    entries.delete(oldest);
  }
}

/** Clears cached Dashboard snapshots (all companies, or one company when orgId is given). */
export function clearDashboardCache(orgId?: string): void {
  if (!orgId) {
    entries.clear();
    return;
  }
  for (const [key, entry] of entries) {
    if (entry.orgId === orgId) entries.delete(key);
  }
}

keptList(() => clearDashboardCache());
