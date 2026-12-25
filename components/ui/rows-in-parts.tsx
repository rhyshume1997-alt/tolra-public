"use client";

/**
 * BOUNDARY (module 7, Shared UI): draws a long list in two steps, so the page answers a tap while the rest is being drawn.
 * Inputs: the rows that may be drawn, and how a set of rows is drawn. Outputs: the first FIRST_ROWS at once, then, without holding up the
 * page, all of them.
 * Must not change: every row handed in ends up drawn, in the same order, and the first ones are never fewer than FIRST_ROWS (or all there are).
 * It only draws: ticks, totals, exports, print and "Select all" stay with the page and never depend on what has been drawn yet.
 */
import { type ReactNode, useDeferredValue } from "react";

export const FIRST_ROWS = 20;

/** How many of `count` rows to draw now. It has to be called where the list itself starts, for the first step to be the short one. */
export function useRowsNow(count: number): number {
  return Math.min(count, Math.max(FIRST_ROWS, useDeferredValue(count, FIRST_ROWS)));
}

export function RowsInParts<T>({ rows, children }: { rows: readonly T[]; children: (rows: readonly T[]) => ReactNode }) {
  const now = useRowsNow(rows.length);
  return children(now < rows.length ? rows.slice(0, now) : rows);
}
