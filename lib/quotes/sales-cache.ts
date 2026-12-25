/**
 * BOUNDARY (module 3, Quotes / RFQ / Sales Orders): tenant-scoped in-memory stale-while-revalidate cache, the order guard for the
 * reads that fill it, and DOM page size.
 * Inputs: signed-in organization id, scope (SalesScope), optional TTL, and (readNewest) the read itself.
 * Outputs: cached snapshot for that exact organization and scope, or null when absent/expired/unscoped; or a read's answer, or
 * SUPERSEDED when a newer read of the same list has started.
 * Must not change: strictly tenant-scoped (missing organization id never reads or writes cache); never persisted to disk.
 * Cached rows are only for showing (components/quotes/list-until-fresh.tsx keeps them unusable, and links are not resolved against
 * them) until a fresh read has landed. The cache does not follow changes by itself: each change saved on the three pages must call
 * clearSalesCache, which drops all three lists of the company (accepting a quote makes an order, a quote answers an RFQ) and makes
 * a read already running ask again. A change made anywhere else is only seen when the next fresh read lands.
 */

import { keptList, listsStayed } from "@/lib/kept-lists";

/** How long a list is kept for a return visit: half an hour, so going back to a tab shows the list at once (unusable until the fresh read is in). */
export const SALES_CACHE_TTL_MS = 30 * 60_000;
export const SALES_PAGE_SIZE = 100;
const MAX_ENTRIES = 16;

/** "quotes_newest": the newest quotes only, read ahead (lib/quotes/list-early-read.ts). Never the whole list, so never under "quotes". */
export type SalesScope = "quotes" | "quotes_newest" | "sales_orders" | "rfqs";

type CacheEntry = {
  orgId: string;
  scope: SalesScope;
  storedAt: number;
  value: unknown;
};

const entries = new Map<string, CacheEntry>();
/** Changes saved since the page load. A read that was running when one was saved may hold the rows as they were before it. */
let changes = 0;
/** The number of the newest read of each list. */
const newestRead = new Map<SalesScope, number>();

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

/**
 * Drops cached Module 3 snapshots (one company's three lists, or every company's without an orgId). Call it as soon as a change has
 * been saved: a read running at that moment is then asked again instead of putting the old rows back (readNewest).
 */
export function clearSalesCache(orgId?: string | null): void {
  changes += 1;
  if (!orgId) {
    entries.clear();
    return;
  }
  for (const [key, entry] of entries) {
    if (entry.orgId === orgId) entries.delete(key);
  }
}

keptList(() => clearSalesCache());

/** For a list read begun before its page was drawn: call it as the read starts; `unchanged()` is false once anything was saved since. */
export function beginSalesRead(): { unchanged: () => boolean } {
  const before = changes;
  return { unchanged: () => changes === before };
}

/** A newer read of the same list has started: this one's answer, rows or error, must be left alone. */
export const SUPERSEDED: unique symbol = Symbol("superseded");

export type ReadTicket = { newest: () => boolean; unchanged: () => boolean };

/**
 * Runs one read of a list and returns its answer only if it may still go on screen and into the cache. SUPERSEDED when a newer read
 * of the same list started meanwhile (also when this one failed: the newer one decides). When a change was saved while it ran
 * (clearSalesCache), it reads again. Otherwise a failure is thrown as it is. `read` must hold every request the rows depend on.
 * `read` is given a ticket for a part of its answer that comes later (the marks on the quotes): whether this is still the newest read of the
 * list, and whether nothing has been saved since it began, without which that part must not go into the cache.
 * `page` (usePageOpen) is the page that asks. One that has closed, because a save of its own finished after the person went elsewhere, reads
 * nothing: as the newest read its answer would show nowhere, and the page open now would wait for it for good.
 */
export async function readNewest<T>(scope: SalesScope, read: (ticket: ReadTicket) => Promise<T>, page: { readonly current: boolean } = { current: true }): Promise<T | typeof SUPERSEDED> {
  if (!page.current) return SUPERSEDED;
  const stillHere = listsStayed();
  const mine = (newestRead.get(scope) ?? 0) + 1;
  newestRead.set(scope, mine);
  for (;;) {
    const before = changes;
    try {
      const answer = await read({ newest: () => newestRead.get(scope) === mine, unchanged: () => changes === before });
      if (newestRead.get(scope) !== mine) return SUPERSEDED;
      if (changes === before) return answer;
      if (!stillHere()) return SUPERSEDED; // the person has left: never asked again as the next one
    } catch (error) {
      if (newestRead.get(scope) !== mine) return SUPERSEDED;
      throw error;
    }
  }
}
