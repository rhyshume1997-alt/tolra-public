/**
 * BOUNDARY (module 2, Jobs): tenant-scoped in-memory stale-while-revalidate cache for the Job Board.
 * Inputs: signed-in organization id and Job Board snapshot (jobs list).
 * Outputs: cached Job Board snapshot for that exact organization or null when absent/expired/unscoped.
 * Must not change: strictly tenant-scoped (missing organization id never reads or writes cache); never persisted to disk;
 * offline snapshot logic in lib/offline remains completely separate.
 */

export const JOBS_BOARD_CACHE_TTL_MS = 60_000;
const MAX_ENTRIES = 8;

type CacheEntry = {
  orgId: string;
  storedAt: number;
  jobs: unknown[];
};

const entries = new Map<string, CacheEntry>();

/** Returns fresh cached jobs for this exact company, or null. */
export function readJobsBoardCache<T>(
  orgId: string | null | undefined,
  maxAgeMs = JOBS_BOARD_CACHE_TTL_MS,
  now = Date.now(),
): T[] | null {
  if (!orgId) return null;
  const entry = entries.get(orgId);
  if (!entry) return null;
  if (entry.orgId !== orgId || now - entry.storedAt > maxAgeMs) {
    entries.delete(orgId);
    return null;
  }
  return entry.jobs as T[];
}

/** Stores Job Board rows for this exact company (bounded in memory). */
export function writeJobsBoardCache<T>(
  orgId: string | null | undefined,
  jobs: T[],
  now = Date.now(),
): void {
  if (!orgId) return;
  if (entries.has(orgId)) entries.delete(orgId);
  entries.set(orgId, { orgId, storedAt: now, jobs });
  while (entries.size > MAX_ENTRIES) {
    const oldest = entries.keys().next().value;
    if (oldest === undefined) break;
    entries.delete(oldest);
  }
}

/** Clears cached Job Board snapshots (all companies, or one company when orgId is given). */
export function clearJobsBoardCache(orgId?: string): void {
  if (!orgId) {
    entries.clear();
    return;
  }
  entries.delete(orgId);
}
