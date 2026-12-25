"use client";

/**
 * BOUNDARY (module 2, Job Board): what the board is narrowed to (tab, tile, chips, type, grouping, customer and dates).
 * Inputs: the company and person (lib/kept-view viewOwner). Outputs: the view, `changeView` for what the person picks, `jumpTo` for a link to
 * one job, and `jumped`: such a link was followed on this visit.
 * Must not change:
 * - what the person picked is still there when they come back (lib/kept-view: in this tab's memory, per company and person). Ticked jobs are
 *   never part of it;
 * - a link that names a filter (/jobs?filter=) starts from the usual view, not from what was kept, which is there again next time;
 * - `jumpTo` shows every job for a link to one of them and is not kept: the next visit has the person's own choice again;
 * - `jumped` stays on for the rest of the visit: a phone then gives every card its real height, so the job a link scrolled to stays where it is;
 * - what the person changes after either link is kept on top of their own choice, never together with what the link showed.
 */
import { useCallback, useEffect, useState } from "react";

import { type JobStatusKey } from "@/lib/job-flow";
import type { JobType, Show } from "@/lib/jobs/board-filters";
import { readKeptView, writeKeptView } from "@/lib/kept-view";
import { type ListLookup, NO_LOOKUP } from "@/lib/list-lookup";

export type BoardView = {
  show: Show;
  statusTile: JobStatusKey | null;
  reworkOnly: boolean;
  jobType: JobType;
  statusFilters: Set<string>;
  stageFilters: Set<string>;
  groupBy: "none" | "machine";
  lookup: ListLookup;
};

/** Open jobs by default; a Complete job is one click away. */
export const USUAL_VIEW: BoardView = {
  show: "active", statusTile: null, reworkOnly: false, jobType: "all", statusFilters: new Set(["all"]), stageFilters: new Set(), groupBy: "none", lookup: NO_LOOKUP,
};
/** Every workshop filter back to all jobs (the grouping, the customer and the dates stay as picked). */
export const EVERY_JOB: Partial<BoardView> = { show: "all", statusTile: null, reworkOnly: false, jobType: "all", statusFilters: new Set(["all"]), stageFilters: new Set() };

export function useBoardView(owner: string | null) {
  /** `view`: what the board shows. `own`: what the person picked, which a link leaves alone; only this is kept. */
  const [{ view }, setViews] = useState<{ view: BoardView; own: BoardView }>(() => {
    const own = readKeptView<BoardView>(owner, "jobs", "view") ?? USUAL_VIEW;
    return { view: own, own };
  });
  // Read once the page is on the screen: while a page opened by a link inside the app is first drawn, the address is still the last page's.
  useEffect(() => { if (new URLSearchParams(window.location.search).has("filter")) setViews(({ own }) => ({ view: USUAL_VIEW, own })); }, []);
  const changeView = useCallback((change: Partial<BoardView>) => setViews((before) => {
    const own = { ...before.own, ...change };
    writeKeptView(owner, "jobs", "view", own);
    return { view: { ...before.view, ...change }, own };
  }), [owner]);
  const [jumped, setJumped] = useState(false);
  const jumpTo = useCallback(() => {
    setJumped(true);
    setViews(({ view: shown, own }) => ({ view: { ...shown, ...EVERY_JOB, lookup: NO_LOOKUP }, own }));
  }, []);
  return { view, changeView, jumpTo, jumped };
}
