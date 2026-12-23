"use client";

/**
 * BOUNDARY (module 3, Quotes / Sales Orders): the ticks of a list page: Shift-click ranges, "Select this page", the header box, the selected
 * count, and Archive / Restore selected.
 * Inputs: the filtered rows, the ones drawn on screen in screen order, the page's ticked keys and their setter; for archiving also the page's
 * useArchive answer, its phase rule and whether its rows may be used now.
 * Outputs: `rows`, the only rows a bulk action may touch (ticked AND still in the filtered list), and the props for the toolbar and boxes.
 * Must not change:
 * - a ticked row the filters hide is never archived, converted or despatched; the toolbar says it is hidden. Exports and print keep it.
 * - Range ticks and "Select this page" only cover rows drawn on screen. Only records the database confirmed are unticked after archiving.
 * - nothing is read here, and only ArchiveTicked saves, after asking first (components/archive-selected.tsx).
 */
import { useMemo } from "react";

import { ArchiveSelected, type ArchiveSelectedProps } from "@/components/archive-selected";
import type { ListToolbarProps } from "@/components/list-toolbar";
import type { Phase, useArchive } from "@/lib/archive";
import { type SetTicked, useRangeSelect, withTicks } from "@/lib/use-range-select";

export type ListTicksInput<T> = {
  /** Every filtered row, in list order. */
  visible: readonly T[];
  /** The rows drawn on screen, in screen order. */
  drawn: readonly T[];
  keyOf: (row: T) => string;
  ticked: readonly string[];
  setTicked: SetTicked;
  /** What a ticked but hidden row is still part of, e.g. "exports". */
  hiddenKeptIn: string;
};

export function useListTicks<T>({ visible, drawn, keyOf, ticked, setTicked, hiddenKeptIn }: ListTicksInput<T>) {
  const drawnKeys = drawn.map(keyOf);
  const tickedKeys = useMemo(() => new Set(ticked), [ticked]);
  const rows = visible.filter((row) => tickedKeys.has(keyOf(row)));
  const inList = new Set(rows.map(keyOf));
  const hidden = [...tickedKeys].filter((key) => !inList.has(key)).length;
  const { onTick, resetAnchor } = useRangeSelect({ visibleKeys: drawnKeys, setSelected: setTicked, anyTicked: rows.length > 0 });
  const partly = drawn.length < visible.length;

  const replace = (keys: string[]) => { setTicked(() => keys); resetAnchor(); };
  const selectAll = () => replace(visible.map(keyOf));
  const clear = () => replace([]);

  const toolbar = {
    visibleCount: visible.length,
    selectedCount: rows.length,
    pageCount: drawn.length,
    onSelectAll: selectAll,
    onSelectPage: () => replace(drawnKeys),
    onClear: clear,
    showBulkNote: true,
    hiddenTicks: { count: hidden, keptIn: hiddenKeptIn },
  } satisfies Partial<ListToolbarProps>;

  /** The table's header box. While only part of the list is drawn it ticks (or unticks) just those rows, and leaves the other ticks alone. */
  const headerBox = {
    checked: drawn.length > 0 && drawnKeys.every((key) => tickedKeys.has(key)),
    onChange: (event: { target: { checked: boolean } }) => {
      const on = event.target.checked;
      if (partly) { setTicked((current) => withTicks(current, drawnKeys, on)); resetAnchor(); }
      else if (on) selectAll();
      else clear();
    },
  };

  return { rows, onTick, clear, toolbar, headerBox, partly };
}

export type ArchiveTickedProps<T> = {
  /** `rows` from useListTicks. */
  rows: readonly T[];
  keyOf: (row: T) => string;
  noun: ArchiveSelectedProps["noun"];
  archive: Pick<ReturnType<typeof useArchive>, "canManage" | "manual" | "setMany" | "fresh">;
  /** The page's own rule. Without an id there is no choice made by hand, so it then answers what the age rule alone would do. */
  phaseFor: (row: T) => Phase;
  setTicked: SetTicked;
  /** Something is being saved, or the rows on screen aren't the fresh ones yet. */
  disabled: boolean;
};

export function ArchiveTicked<T extends { id?: string; ref: string }>({ rows, keyOf, noun, archive, phaseFor, setTicked, disabled }: ArchiveTickedProps<T>) {
  return (
    <ArchiveSelected
      noun={noun}
      canManage={archive.canManage}
      setMany={archive.setMany}
      fresh={archive.fresh}
      disabled={disabled}
      records={rows.map((row) => ({
        id: row.id,
        tickKey: keyOf(row),
        label: row.ref,
        phase: phaseFor(row),
        manual: row.id ? archive.manual.get(row.id) : undefined,
        ageArchived: phaseFor({ ...row, id: undefined }) === "archived",
      }))}
      onConfirmed={(_ids, keys) => setTicked((current) => withTicks(current, keys, false))}
    />
  );
}
