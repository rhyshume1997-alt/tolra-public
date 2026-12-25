/**
 * BOUNDARY (module 3, Quotes / RFQ / Sales Orders): what a person has chosen on one of the three lists: the Show tab, the status filters, the
 * customer and dates, and how many rows are drawn. Kept for when they come back to the page (lib/kept-view.ts).
 * Inputs: the signed-in profile, the page, the tab the page starts on, and the filter of a ?filter= link when there is one.
 * Outputs: each choice with its setter, and `jumpToPhase`/`jumpToFilters` for a move the page makes itself, which a return visit doesn't repeat.
 * Must not change:
 * - only what is shown is kept: never ticks, open dialogs or anything typed into a form;
 * - a ?filter= link wins: the kept choices are dropped, so nothing hides a record the link was meant to show;
 * - choosing something else starts again at SALES_PAGE_SIZE rows; coming back to the page does not.
 */
import { useEffect, useRef } from "react";

import { useKeptView, viewOwner } from "@/lib/kept-view";
import { NO_LOOKUP } from "@/lib/list-lookup";
import { SALES_PAGE_SIZE, type SalesScope } from "@/lib/quotes/sales-cache";

const ALL: Set<string> = new Set(["all"]);

export function useSalesListView<P extends string>({ profile, page, firstPhase, listFilter = null }: {
  profile: Parameters<typeof viewOwner>[0];
  page: SalesScope;
  firstPhase: P;
  listFilter?: string | null;
}) {
  const owner = viewOwner(profile);
  const [phase, setPhase, jumpToPhase] = useKeptView<P>(owner, page, "phase", firstPhase);
  const [filters, setFilters, jumpToFilters] = useKeptView<Set<string>>(owner, page, "filters", ALL);
  const [lookup, setLookup] = useKeptView(owner, page, "lookup", NO_LOOKUP);
  const [limit, setLimit] = useKeptView(owner, page, "limit", SALES_PAGE_SIZE);

  // The link's filter is known just after the page opens (components/list-filter-notice.tsx reads the address then).
  useEffect(() => {
    if (!listFilter) return;
    setPhase(firstPhase);
    setFilters(ALL);
    setLookup(NO_LOOKUP);
  }, [firstPhase, listFilter, setFilters, setLookup, setPhase]);

  const before = useRef<readonly unknown[] | null>(null);
  useEffect(() => {
    const now = [phase, filters, listFilter, lookup];
    if (before.current && now.some((value, i) => value !== before.current![i])) setLimit(SALES_PAGE_SIZE);
    before.current = now;
  }, [filters, listFilter, lookup, phase, setLimit]);

  /** Names the choices together: another list to show has another name. */
  const choices = JSON.stringify([phase, [...filters].sort(), listFilter, lookup]);
  return { choices, phase, setPhase, jumpToPhase, jumpToFilters, filters, setFilters, lookup, setLookup, limit, setLimit };
}
