/**
 * BOUNDARY (module 6, Inbox): the Inbox as it was left, kept in this tab's memory so that going back to it shows e-mails at once.
 * Inputs: the signed-in company and person (lib/kept-view viewOwner), the list that was on screen (its view, filters, first page and counts) and
 * which e-mails had been answered. Outputs: the same again for that company and person, or null.
 * Must not change: kept under company AND person, in memory only, forgotten on sign-out or a change of person or company (lib/kept-lists) and
 * after KEPT_INBOX_MS; what it gives is only looked at until the page's own read is in, and says nothing about which e-mails still wait for a
 * reply (the page asks again on every visit).
 */
import type { RepliedState } from "@/lib/inbox/replied";
import type { InboxFilters } from "@/lib/integrations/microsoft/inbox-business";
import { INBOX_PAGE, type InboxCounts, type InboxFilter, type InboxRow } from "@/lib/integrations/microsoft/inbox-list";
import { keptList } from "@/lib/kept-lists";

export const KEPT_INBOX_MS = 30 * 60_000;

export type KeptInboxList = { view: InboxFilter; filters: InboxFilters; rows: InboxRow[]; more: boolean; counts: InboxCounts; p200: boolean | null };
export type KeptInbox = { list?: KeptInboxList; replies?: RepliedState };

const kept = new Map<string, { value: KeptInbox; at: number }>();
keptList(() => kept.clear());

export function readKeptInbox(owner: string | null, now = Date.now()): KeptInbox | null {
  const entry = owner ? kept.get(owner) : undefined;
  return entry && now - entry.at < KEPT_INBOX_MS ? entry.value : null;
}

/** Adds to (or replaces a part of) what is kept for this company and person: the list's first page, or the replies. */
export function keepInbox(owner: string | null, part: KeptInbox, now = Date.now()): void {
  if (!owner) return;
  const list = part.list && { ...part.list, rows: part.list.rows.slice(0, INBOX_PAGE), more: part.list.more || part.list.rows.length > INBOX_PAGE };
  kept.set(owner, { value: { ...readKeptInbox(owner, now), ...part, ...(list ? { list } : {}) }, at: now });
}
