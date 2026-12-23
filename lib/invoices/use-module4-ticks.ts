"use client";

/**
 * BOUNDARY (module 4, Invoices / Delivery notes / Purchase orders): which rows of one list are ticked.
 * Inputs: the rows the current filters show, the rows drawn on screen now (the first of those), and each row's key.
 * Outputs: `selected` and `ticked` (keys), the setter, and the handlers for the tick boxes and the toolbar.
 * Must not change: a bulk change (archive, e-mail, mark as sent, pay, receive, sign) uses `selected`: only rows that are ticked AND still in the
 * filtered list. Exports and print use `ticked`: every tick, also one a filter has hidden, so an export never turns into "everything" because of
 * a filter. The toolbar says how many are hidden. The header box changes only the rows on screen.
 * Nothing here reads or saves a record.
 */
import { type ChangeEvent, useCallback, useMemo, useState } from "react";

import { useRangeSelect, withTicks } from "@/lib/use-range-select";

/** The ticked keys whose rows the current filters still show, in the order they were ticked. */
export function ticksInList(ticked: readonly string[], filteredKeys: readonly string[]): string[] {
  const shown = new Set(filteredKeys);
  return ticked.filter((key) => shown.has(key));
}

/** `keyOf` must be one constant function, not made again on every render. `hiddenKeptIn`: what a hidden tick is still part of, e.g. "exports". */
export function useModule4Ticks<T>(filtered: readonly T[], drawn: readonly T[], keyOf: (row: T) => string, hiddenKeptIn: string) {
  const [ticked, setSelected] = useState<string[]>([]);
  const filteredKeys = useMemo(() => filtered.map(keyOf), [filtered, keyOf]);
  const drawnKeys = useMemo(() => drawn.map(keyOf), [drawn, keyOf]);
  const selected = useMemo(() => ticksInList(ticked, filteredKeys), [ticked, filteredKeys]);
  const chosen = useMemo(() => new Set(selected), [selected]);
  const { onTick, resetAnchor } = useRangeSelect({ visibleKeys: drawnKeys, setSelected, anyTicked: selected.length > 0 });
  const choose = (keys: string[]) => { setSelected(keys); resetAnchor(); };
  return {
    /** For bulk changes. */
    selected,
    /** For exports and print: hidden ticks too. */
    ticked,
    setSelected,
    isTicked: (key: string) => chosen.has(key),
    /** For a row's tick box, Shift-click included. */
    onTick,
    /** The header's tick box: the rows on screen; other ticks stay as they are. */
    drawnTicked: drawnKeys.length > 0 && drawnKeys.every((key) => chosen.has(key)),
    onHeader: (event: ChangeEvent<HTMLInputElement>) => {
      const on = event.target.checked;
      setSelected((current) => withTicks(current, drawnKeys, on));
      resetAnchor();
    },
    /** What every one of these lists gives its ListToolbar. */
    toolbar: {
      visibleCount: filtered.length,
      selectedCount: selected.length,
      pageCount: drawn.length,
      showBulkNote: true,
      hiddenTicks: { count: ticked.length - selected.length, keptIn: hiddenKeptIn },
      onSelectPage: () => choose(drawnKeys),
      onSelectAll: () => choose(filteredKeys),
      onClear: () => choose([]),
    },
    untick: useCallback((keys: readonly string[]) => setSelected((current) => withTicks(current, keys, false)), []),
  };
}
