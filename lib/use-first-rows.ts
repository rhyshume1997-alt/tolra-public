"use client";

/**
 * BOUNDARY (module 7, Shared UI): how many rows of a long list to draw now: the first ones at once, the rest straight after without holding up a tap.
 * Inputs: how many rows there are to draw, and `held`: the rows shown are last visit's, this visit's are about to replace them, and the page was opened
 * by a tap on a link (it starts at its top). Outputs: the number of rows to draw in this render.
 * Must not change: it ends at `count`, `held` or not: the rest waits for the fresh rows (so that drawing old ones doesn't hold them up), but never longer
 * than HELD_MS. A page opened with Back is never held: it needs its height to go back to the same place. It only draws: ticks, totals and exports
 * never depend on it.
 */
import { useDeferredValue, useEffect, useState } from "react";

export const FIRST_ROWS = 20;
export const HELD_MS = 1_000;

/** Call it where the list itself starts, for the first step to be the short one. */
export function useFirstRows(count: number, held = false): number {
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!held) return;
    const timer = setTimeout(() => setLate(true), HELD_MS);
    return () => clearTimeout(timer);
  }, [held]);
  const first = Math.min(count, FIRST_ROWS);
  return useDeferredValue(held && !late ? first : count, first);
}
