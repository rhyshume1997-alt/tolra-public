/**
 * BOUNDARY (module 7, Shell): what a person had chosen on a list (filters, tab, search, how many rows are drawn) is still there when they
 * come back to it, for as long as the list's own rows are kept.
 * Inputs: the page's name, the field's name, the signed-in company and person (`viewOwner`), the field's usual starting value.
 * Outputs: `useKeptView`: the same pair as useState, and a third function for a value the page itself jumps to; `startListAfresh` for links.
 * Must not change:
 * - kept in this tab's memory only, never on the device (search text can hold a customer's name), and under company AND person;
 * - forgotten together with the kept lists (sign-out, another person, another company), and after KEPT_VIEW_MS;
 * - never used for ticked rows, open forms or anything a save reads: a choice someone has forgotten must not act on records;
 * - a link that names a filter wins: the page drops these choices in an effect once it knows the filter (components/list-filter-notice). While a
 *   page opened by a link inside the app is first drawn, the address is still the last page's, so it can't be looked at here;
 * - the page's own jump (to the order just received, say) is not a choice: a return visit starts from the usual value;
 * - the menu brings a list back as it was left. A tile, a "Needs Checking" row or another link to a list is about records an earlier choice could
 *   hide, so its tap calls `startListAfresh` first and the list opens as if for the first time.
 */
import { useCallback, useState, type Dispatch, type SetStateAction } from "react";

import { keptList } from "@/lib/kept-lists";

export const KEPT_VIEW_MS = 30 * 60_000;

const kept = new Map<string, { value: unknown; at: number }>();
keptList(() => kept.clear());

/** The company and person a choice belongs to; null (nothing kept, nothing read) until both are known. */
export const viewOwner = (profile: { id?: string | null; organization_id?: string | null } | null | undefined): string | null =>
  profile?.id && profile.organization_id ? `${profile.organization_id}:${profile.id}` : null;

export function readKeptView<T>(owner: string | null, page: string, field: string, now = Date.now()): T | undefined {
  const entry = owner ? kept.get(`${owner}|${page}|${field}`) : undefined;
  return entry && now - entry.at < KEPT_VIEW_MS ? (entry.value as T) : undefined;
}

export function writeKeptView(owner: string | null, page: string, field: string, value: unknown, now = Date.now()): void {
  if (owner) kept.set(`${owner}|${page}|${field}`, { value, at: now });
}

/** The two lists whose choices are kept under another name than their address. */
const PAGE_AT: Record<string, string> = { "/rfq": "rfqs", "/sales-orders": "sales_orders" };

/**
 * Forgets what was chosen on the list `href` leads to. An address that is no list forgets nothing, nor does one that names a filter or a record
 * (/jobs?job=): the pages show those whatever was chosen.
 */
export function startListAfresh(href: string): void {
  const page = PAGE_AT[href] ?? href.slice(1);
  for (const key of [...kept.keys()]) if (key.split("|")[1] === page) kept.delete(key);
}

export function useKeptView<T>(owner: string | null, page: string, field: string, initial: T): [T, Dispatch<SetStateAction<T>>, (value: T) => void] {
  const [value, setValue] = useState<T>(() => readKeptView<T>(owner, page, field) ?? initial);
  const set = useCallback<Dispatch<SetStateAction<T>>>((next) => {
    setValue((before) => {
      const after = typeof next === "function" ? (next as (value: T) => T)(before) : next;
      writeKeptView(owner, page, field, after);
      return after;
    });
  }, [owner, page, field]);
  const jump = useCallback((next: T) => {
    setValue(() => {
      kept.delete(`${owner}|${page}|${field}`);
      return next;
    });
  }, [owner, page, field]);
  return [value, set, jump];
}
