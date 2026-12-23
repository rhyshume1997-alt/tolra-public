/**
 * BOUNDARY (Needs Approval): the drafts a person last saw on the page, kept in memory so they are on screen at once on the next visit,
 * and the count of changes that tells when a list is out of date.
 * Inputs: signed-in organization id and user id, the drafts just read, the change count from before they were read, optional TTL.
 * Outputs: the drafts kept for that exact company and person, or null when there are none, they are too old, or an id is missing.
 * Must not change: kept per company AND person (a missing id never reads or writes); in memory only, never on the device; a list that
 * was being read while a change was saved is never kept. Kept drafts are only for showing (components/quotes/list-until-fresh.tsx keeps
 * them unusable) until a fresh read is in. The cache does not follow changes by itself: every change to a draft made on the page
 * must call clearApprovalCache, and so must signing out. A change made anywhere else is only seen in the next fresh read.
 */

import { keptList } from "@/lib/kept-lists";

export const APPROVAL_CACHE_TTL_MS = 30 * 60_000;
const MAX_ENTRIES = 4;

type CacheEntry = {
  orgId: string;
  userId: string;
  storedAt: number;
  drafts: unknown[];
};

const entries = new Map<string, CacheEntry>();
/** Changes since the app was opened. A read that was running when one was saved may hold the drafts as they were before it. */
let changes = 0;

function keyOf(orgId: string, userId: string): string {
  return `${orgId}::${userId}`;
}

/** The drafts kept for this exact company and person, or null. */
export function readApprovalCache<T>(
  orgId: string | null | undefined,
  userId: string | null | undefined,
  maxAgeMs = APPROVAL_CACHE_TTL_MS,
  now = Date.now(),
): T[] | null {
  if (!orgId || !userId) return null;
  const key = keyOf(orgId, userId);
  const entry = entries.get(key);
  if (!entry) return null;
  if (entry.orgId !== orgId || entry.userId !== userId || now - entry.storedAt > maxAgeMs) {
    entries.delete(key);
    return null;
  }
  return entry.drafts as T[];
}

/**
 * Keeps the drafts for this exact company and person (bounded in memory). `asOf` is approvalChanges() from before they were read: if
 * anything changed since, they are not kept. An empty list is not kept either: "Nothing waiting" is only ever said from a fresh read.
 */
export function writeApprovalCache<T>(
  orgId: string | null | undefined,
  userId: string | null | undefined,
  drafts: T[],
  asOf: number,
  now = Date.now(),
): void {
  if (!orgId || !userId || asOf !== changes) return;
  const key = keyOf(orgId, userId);
  entries.delete(key);
  if (!drafts.length) return;
  entries.set(key, { orgId, userId, storedAt: now, drafts });
  while (entries.size > MAX_ENTRIES) {
    const oldest = entries.keys().next().value;
    if (oldest === undefined) break;
    entries.delete(oldest);
  }
}

/** Drops everything kept, for everyone. Call it for every change to a draft and at sign-out: a list being read at that moment is not kept. */
export function clearApprovalCache(): void {
  changes += 1;
  entries.clear();
}

keptList(() => clearApprovalCache());

/** How many changes there have been: a list whose reading began under another number is out of date. */
export function approvalChanges(): number {
  return changes;
}
