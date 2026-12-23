"use client";

/**
 * BOUNDARY (module 2, Job Board ticks): Shift-click range ticking (lib/use-range-select.ts) on the Job Board's rows and cards.
 * Inputs: the board's sections in screen order (lib/jobs/board-filters buildJobBoardSections) the page's ticked job ids and their setter.
 * Outputs: `onTick` for a tick box, given that row's `boardRowKey`, and `resetAnchor` for Clear and Select all.
 * Must not change:
 * - grouped by machine, one job can stand under several machines: a range runs between the two rows clicked, not between other rows of the
 *   same jobs, and a job ticked or unticked in one place is so in all of them;
 * - ticks are job ids, each once; nothing here saves or reads any record.
 */
import { useMemo } from "react";

import type { JobBoardSection } from "@/lib/jobs/board-filters";
import { type RangeSelect, type SetTicked, useRangeSelect } from "@/lib/use-range-select";

export const boardRowKey = (sectionKey: string, jobId: string) => `${sectionKey}-${jobId}`;

export type BoardRow = { key: string; id: string };

/** Every row drawn, section by section, in screen order. */
export function boardRows(sections: ReadonlyArray<{ key: string; jobs: ReadonlyArray<{ id: string }> }>): BoardRow[] {
  return sections.flatMap((section) => section.jobs.map((job) => ({ key: boardRowKey(section.key, job.id), id: job.id })));
}

/** Puts a change of ticked rows (`update`) on the ticked job ids: what it adds is ticked, what it takes away is unticked, the rest stays. */
export function tickBoardRows(rows: readonly BoardRow[], ids: readonly string[], update: (keys: string[]) => string[]): string[] {
  const ticked = new Set(ids);
  const before = rows.filter((row) => ticked.has(row.id)).map((row) => row.key);
  const was = new Set(before);
  const now = new Set(update(before));
  const removed = new Set(rows.filter((row) => was.has(row.key) && !now.has(row.key)).map((row) => row.id));
  const added = rows.filter((row) => !was.has(row.key) && now.has(row.key)).map((row) => row.id);
  return [...new Set([...ids.filter((id) => !removed.has(id)), ...added])];
}

export function useBoardSelection(sections: JobBoardSection[], selectedIds: readonly string[], setSelectedIds: SetTicked): RangeSelect {
  const rows = useMemo(() => boardRows(sections), [sections]);
  const visibleKeys = useMemo(() => rows.map((row) => row.key), [rows]);
  const anyTicked = useMemo(() => { const ids = new Set(selectedIds); return rows.some((row) => ids.has(row.id)); }, [rows, selectedIds]);
  return useRangeSelect({ visibleKeys, anyTicked, setSelected: (update) => setSelectedIds((current) => tickBoardRows(rows, current, update)) });
}
