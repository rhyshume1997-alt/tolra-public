"use client";

/**
 * BOUNDARY (module 2, Job Board): how many of the listed rows are on the screen.
 * Inputs: the board's sections, what the board is narrowed to (`viewKey`), the job a link jumps to, the company and person, whether it is a phone, and whether a tap on a link, or a refresh, opened the board (`tapped`).
 * Outputs: the sections with only the rows to draw, how many jobs that is, and "show more" / "show all".
 * Must not change:
 * - display only: counts, group totals, Select all, print, export and bulk actions use the full sections, never these;
 * - the first rows are drawn at once and the rest straight after in a render that gives way to a press or a key (startTransition);
 * - on a phone, where one card fills the screen, a tap on another filter draws JOBS_FIRST_CARDS at once. A board opened by a tap or a refresh starts at its top, so it draws
 *   a screenful at once (JOBS_OPENING_CARDS, JOBS_OPENING_ROWS). A board opened any other way, and a link to a job, still start with
 *   JOBS_FIRST_ROWS (Back then has the height to go to the same place);
 * - `checking`: the rows shown are a copy the server's rows are about to replace. On a board opened by a tap the rest waits for those rows, so drawing it
 *   doesn't hold them up, but never longer than JOBS_CHECK_WAIT_MS. It is then drawn JOBS_STEP_ROWS at a time, so a press never waits for a whole page of cards;
 * - a tap on another filter on a phone is drawn in the same steps. While a job is open over the board (`held`) no step is drawn: its rows can't be
 *   seen, and the job's own parts would wait for them. The rest follows as soon as the job is closed. While a jump is highlighted the steps do go on,
 *   so that its rows are settled before the highlight ends;
 * - the job a link jumps to is always among the drawn rows, and the rows drawn for it stay when its highlight ends;
 * - another filter starts again from the first page. The number of rows is kept for a return to the same view (lib/kept-view).
 */
import { startTransition, useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { JobBoardSection } from "@/lib/jobs/board-filters";
import { useKeptView } from "@/lib/kept-view";

export const JOBS_PAGE_SIZE = 100;
/** Drawn at once: more than a screen of them. */
export const JOBS_FIRST_ROWS = 20;
/** The same on a phone after a tap on a filter: a card there is about as tall as the screen. */
export const JOBS_FIRST_CARDS = 6;
/** The same for a board opened by a tap: its tiles and filters fill a phone's first screen, and most of a computer's. */
export const JOBS_OPENING_CARDS = 3;
export const JOBS_OPENING_ROWS = 10;
export const JOBS_CHECK_WAIT_MS = 1_000;
export const JOBS_STEP_ROWS = 20;

/** The first `count` rows across the sections, in screen order; a section with none of them is left out. */
export function drawnSections(sections: JobBoardSection[], count: number): JobBoardSection[] {
  let left = count;
  const drawn: JobBoardSection[] = [];
  for (const section of sections) {
    if (left <= 0) break;
    drawn.push(section.jobs.length <= left ? section : { ...section, jobs: section.jobs.slice(0, left) });
    left -= section.jobs.length;
  }
  return drawn;
}

/** Where a job's first row is, counted across the sections; -1 when it isn't listed. */
export function rowOf(sections: JobBoardSection[], jobId: string): number {
  let before = 0;
  for (const section of sections) {
    const index = section.jobs.findIndex((job) => job.id === jobId);
    if (index >= 0) return before + index;
    before += section.jobs.length;
  }
  return -1;
}

export function useDrawnRows(sections: JobBoardSection[], { viewKey, jumpId, owner, phone, tapped = false, checking = false, held = false }: { viewKey: string; jumpId: string | null; owner: string | null; phone: boolean; tapped?: boolean; checking?: boolean; held?: boolean }) {
  const total = useMemo(() => sections.reduce((sum, section) => sum + section.jobs.length, 0), [sections]);
  const [asked, setAsked] = useKeptView(owner, "jobs", "rows", { viewKey, limit: JOBS_PAGE_SIZE });
  const limit = asked.viewKey === viewKey ? asked.limit : JOBS_PAGE_SIZE;
  // Rows arriving on an empty board are a first look too, so an empty list has a key of its own.
  const drawKey = total ? viewKey : "";
  /** What has been drawn beyond the first rows, and for which list; Infinity: all that is asked for. */
  const [step, setStep] = useState({ key: "", rows: 0 });
  const settled = step.key === drawKey && (step.rows === Infinity || !total);
  // Only the first look waits. On a phone a filter picked later goes in steps too: a page of cards in one go keeps a job opened meanwhile waiting.
  const firstLook = tapped && (step.key === "" || step.key === drawKey);
  const inSteps = firstLook || (phone && step.key !== "");
  const waits = firstLook && checking && step.key === "";
  const further = (step.key === drawKey ? step.rows : 0) + JOBS_STEP_ROWS;
  const jumpRow = jumpId ? rowOf(sections, jumpId) : -1;
  // A jump past the first rows has all that is asked for on the screen already: one step to the end says so and draws nothing more.
  const upTo = !total ? 0 : jumpRow < JOBS_FIRST_ROWS && inSteps && further < Math.min(total, JOBS_PAGE_SIZE) ? further : Infinity;
  // A jump's rows are only sure to stay once the steps are done, so an open job doesn't stop those: the person comes back to the same place.
  const paused = held && jumpRow < 0;
  // A step already begun as a job opens is called off: this is the later word, and says what is drawn now.
  const drawnNow = useRef({ step, settled });
  useEffect(() => { drawnNow.current = { step, settled }; }, [step, settled]);
  useEffect(() => { if (paused && !drawnNow.current.settled) setStep({ ...drawnNow.current.step }); }, [paused]);
  useEffect(() => {
    if (settled || paused) return;
    const settle = () => startTransition(() => setStep({ key: drawKey, rows: upTo }));
    if (!waits) return settle();
    const timer = setTimeout(settle, JOBS_CHECK_WAIT_MS);
    return () => clearTimeout(timer);
  }, [settled, paused, drawKey, waits, upTo]);

  const needed = jumpRow >= limit ? Math.ceil((jumpRow + 1) / JOBS_PAGE_SIZE) * JOBS_PAGE_SIZE : limit;
  useEffect(() => { if (needed > limit) setAsked({ viewKey, limit: needed }); }, [needed, limit, viewKey, setAsked]);
  const opening = tapped ? (phone ? JOBS_OPENING_CARDS : JOBS_OPENING_ROWS) : JOBS_FIRST_ROWS;
  const first = jumpId ? JOBS_FIRST_ROWS : !step.key ? opening : phone ? JOBS_FIRST_CARDS : JOBS_FIRST_ROWS;
  const count = settled || jumpRow >= first ? needed : Math.min(needed, Math.max(first, step.key === drawKey ? step.rows : 0));

  const drawn = useMemo(() => (count >= total ? sections : drawnSections(sections, count)), [sections, count, total]);
  const showMore = useCallback(() => startTransition(() => setAsked({ viewKey, limit: limit + JOBS_PAGE_SIZE })), [viewKey, limit, setAsked]);
  const showAll = useCallback(() => startTransition(() => setAsked({ viewKey, limit: Math.max(total, JOBS_PAGE_SIZE) })), [viewKey, total, setAsked]);
  // `shown` and `total` are the rows the bar speaks of; while the rest of a page is still being drawn it already counts them.
  return { drawn, shown: Math.min(needed, total), total, showMore, showAll };
}
