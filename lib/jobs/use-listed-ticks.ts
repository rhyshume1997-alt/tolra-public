/**
 * BOUNDARY (module 2, Job Board): the ticked jobs, and when a tick on a job that is no longer listed is dropped.
 * Inputs: the jobs the board lists now, and what is in the Customer and Due date boxes. Outputs: the listed jobs' ids, the ticks among them
 * (`selectedIds`, the only ones a button, print or export may use), a setter, and `settleDates` for when a date box is left.
 * Must not change:
 * - `selectedIds` never holds a job that isn't listed, at any moment, so a bulk action can't reach one;
 * - a tick on a job that a filter, tab, customer or stage change hides is dropped at once and doesn't come back;
 * - while a date is being typed every keystroke can be a real date (30, then 1, then 12), so a tick it hides for a moment is dropped only once the date
 *   has settled: the box was left, or nothing was typed for a short while.
 */
import { useCallback, useEffect, useMemo, useState } from "react";

import { keepVisibleSelected } from "@/lib/job-actions";
import type { ListLookup } from "@/lib/list-lookup";

/** How long after the last keystroke a date counts as picked. */
export const DATE_SETTLES_MS = 1500;

export function useListedTicks(listed: ReadonlyArray<{ id: string }>, { from, to }: Pick<ListLookup, "from" | "to">) {
  const [ticked, setSelectedIds] = useState<string[]>([]);
  const visibleIds = useMemo(() => new Set(listed.map((job) => job.id)), [listed]);
  const selectedIds = useMemo(() => keepVisibleSelected(ticked, visibleIds), [ticked, visibleIds]);

  const dates = `${from}|${to}`;
  const [settled, setSettled] = useState(dates);
  const typing = dates !== settled;
  const settleDates = useCallback(() => setSettled(dates), [dates]);
  useEffect(() => {
    if (!typing) return;
    const timer = setTimeout(settleDates, DATE_SETTLES_MS);
    return () => clearTimeout(timer);
  }, [typing, settleDates]);
  useEffect(() => {
    if (!typing) setSelectedIds((current) => keepVisibleSelected(current, visibleIds));
  }, [typing, visibleIds]);

  return { selectedIds, setSelectedIds, visibleIds, settleDates };
}
