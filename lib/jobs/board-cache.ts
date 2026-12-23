/**
 * BOUNDARY (module 2, Jobs): tenant-scoped in-memory stale-while-revalidate cache for the Job Board, and the order of its reads and changes.
 * Inputs: signed-in organization id and Job Board snapshot (jobs list); a note for every change to a job, a start for every jobs read.
 * Outputs: cached Job Board snapshot for that exact organization or null when absent/expired/unscoped; whether a finished read may still be used.
 * Must not change: strictly tenant-scoped (missing organization id never reads or writes cache); never persisted to disk;
 * offline snapshot logic in lib/offline remains completely separate; a change to a job drops the cached board; a read that started before a
 * change, or before a newer read that has already landed, is never used.
 */

import { keptList } from "@/lib/kept-lists";

/** How long the board is kept for a return visit: half an hour, so going back to it shows it at once (inert until the fresh read is in). */
export const JOBS_BOARD_CACHE_TTL_MS = 30 * 60_000;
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

keptList(() => clearJobsBoardCache());

/**
 * Per company: how many changes were made, and which reads started and landed. Kept here, not in the page, because a Finish pressed just
 * before leaving the board can be answered after the person is back on it: the board now open must know that its read is too old.
 */
type ReadOrder = { changes: number; started: number; landed: number };
const orders = new Map<string, ReadOrder>();

function orderOf(orgId: string | null | undefined): ReadOrder {
  const key = orgId ?? "";
  let order = orders.get(key);
  if (!order) {
    order = { changes: 0, started: 0, landed: 0 };
    orders.set(key, order);
  }
  return order;
}

/** A job of this company changed (here, or a queued change was sent): the cached board goes, and any read already on its way is too old. */
export function noteJobsBoardChange(orgId: string | null | undefined): void {
  orderOf(orgId).changes += 1;
  if (orgId) entries.delete(orgId);
}

/** Call when a jobs read starts; `land()` when its rows arrive: true when they may be used, false when they are out of date. */
export function beginJobsBoardRead(orgId: string | null | undefined): { land: () => boolean } {
  const order = orderOf(orgId);
  const { changes } = order;
  order.started += 1;
  const turn = order.started;
  return {
    land() {
      if (order.changes !== changes || turn < order.landed) return false;
      order.landed = turn;
      return true;
    },
  };
}
