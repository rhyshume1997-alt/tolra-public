"use client";

/**
 * BOUNDARY (module 7, shared list ticks): tick one row, then Shift-click (or Shift+Space on) another to tick or untick every row between them.
 * Inputs: the keys of the rows drawn on screen, in screen order, the page's own setter for its ticked keys (a string[]), and
 * whether any row in the list is ticked now.
 * Outputs: `onTick` for each row's tick box (table row or card), and `resetAnchor` for Clear selection.
 * Must not change:
 * - only rows drawn on screen between the two clicks (both included) take the new state; every other tick stays as it was.
 * - a plain click changes one row and becomes the start of the next range; Shift with no start on screen is a plain click.
 * - once no tick is left (cleared, or a bulk action finished) the start is forgotten: the next Shift-click never fills a range from an old one.
 * - nothing here saves or reads any record.
 */
import { type ChangeEvent, useCallback, useEffect, useLayoutEffect, useRef } from "react";

/** The keys from `anchor` to `key` in screen order, both included, or null when either isn't on screen. */
export function keysBetween(visibleKeys: readonly string[], anchor: string | null, key: string): string[] | null {
  if (anchor === null) return null;
  const from = visibleKeys.indexOf(anchor);
  const to = visibleKeys.indexOf(key);
  if (from < 0 || to < 0) return null;
  return visibleKeys.slice(Math.min(from, to), Math.max(from, to) + 1);
}

/** The ticked keys after `keys` all become ticked or all unticked. Existing ticks keep their order; none is listed twice. */
export function withTicks(selected: readonly string[], keys: readonly string[], ticked: boolean): string[] {
  const changing = new Set(keys);
  if (!ticked) return selected.filter((key) => !changing.has(key));
  for (const key of selected) changing.delete(key);
  return [...selected, ...changing];
}

/** One click on a tick box: which keys change, and the start of the next range. */
export function tickClick({ visibleKeys, anchor, key, shift }: { visibleKeys: readonly string[]; anchor: string | null; key: string; shift: boolean }): { keys: string[]; anchor: string } {
  const range = shift ? keysBetween(visibleKeys, anchor, key) : null;
  return range && anchor !== null ? { keys: range, anchor } : { keys: [key], anchor: key };
}

/** The setter of a page's `useState<string[]>`; it is always given a function, so an old closure can't bring old ticks back. */
export type SetTicked = (update: (current: string[]) => string[]) => void;
export type RangeSelect = {
  /** For a row's tick box: `onChange={(event) => onTick(key, event)}`. */
  onTick: (key: string, event: ChangeEvent<HTMLInputElement>) => void;
  /** Forget where the last range started (Clear selection, Select all). */
  resetAnchor: () => void;
};

export function useRangeSelect({ visibleKeys, setSelected, anyTicked }: { visibleKeys: readonly string[]; setSelected: SetTicked; anyTicked: boolean }): RangeSelect {
  const latest = useRef({ visibleKeys, setSelected });
  useLayoutEffect(() => { latest.current = { visibleKeys, setSelected }; });
  const anchor = useRef<string | null>(null);
  useLayoutEffect(() => { if (!anyTicked) anchor.current = null; }, [anyTicked]);

  // Space on a tick box arrives as a click made by the browser. Not every browser is certain to mark it with the Shift key, so it is noted here too.
  const shiftHeld = useRef(false);
  useEffect(() => {
    const note = (event: KeyboardEvent) => { shiftHeld.current = event.shiftKey; };
    const forget = () => { shiftHeld.current = false; };
    window.addEventListener("keydown", note, true);
    window.addEventListener("keyup", note, true);
    window.addEventListener("blur", forget);
    return () => {
      window.removeEventListener("keydown", note, true);
      window.removeEventListener("keyup", note, true);
      window.removeEventListener("blur", forget);
    };
  }, []);

  const onTick = useCallback((key: string, event: ChangeEvent<HTMLInputElement>) => {
    const native = event.nativeEvent as Partial<MouseEvent>;
    // `detail` is 0 for a click the browser made from the keyboard; a real mouse click says for itself.
    const shift = native.shiftKey === true || (!native.detail && shiftHeld.current);
    const ticked = event.target.checked;
    const { visibleKeys: onScreen, setSelected: save } = latest.current;
    const next = tickClick({ visibleKeys: onScreen, anchor: anchor.current, key, shift });
    anchor.current = next.anchor;
    // The browser treats a Shift-click as "select the text up to here".
    if (shift) window.getSelection()?.removeAllRanges();
    save((current) => withTicks(current, next.keys, ticked));
  }, []);
  const resetAnchor = useCallback(() => { anchor.current = null; }, []);

  return { onTick, resetAnchor };
}
