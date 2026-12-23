"use client";

/**
 * BOUNDARY (module 4, Invoices / Delivery notes / Purchase orders): "Archive selected" / "Restore selected" for these lists.
 * Inputs: the ticked rows that are still in the filtered list, the page's own archive (useArchive) and its rule for what is finished and when.
 * Outputs: the shared ArchiveSelected, and the tick keys of the records the database confirmed.
 * Must not change: what `describe` calls final, and its date, must be the same rule the page's Open / Done / Archived uses; a sample (demo) row has no id, so it is never sent.
 */
import { ArchiveSelected } from "@/components/archive-selected";
import { ageArchives, phaseOf, type useArchive } from "@/lib/archive";

export type ListRowForArchive = { id: string | undefined; tickKey: string; label: string; final: boolean; finalDate?: string | null };

export function Module4ArchiveSelected<T>({ rows, describe, archive, noun, disabled, onConfirmed }: {
  /** The ticked rows only. */
  rows: readonly T[];
  describe: (row: T) => ListRowForArchive;
  archive: Pick<ReturnType<typeof useArchive>, "months" | "manual" | "canManage" | "setMany" | "fresh">;
  noun: { one: string; many: string };
  disabled: boolean;
  onConfirmed: (tickKeys: string[]) => void;
}) {
  const records = rows.map((row) => {
    const { id, tickKey, label, final, finalDate } = describe(row);
    const manual = id ? archive.manual.get(id) : undefined;
    return { id, tickKey, label, manual, phase: phaseOf({ final, finalDate }, manual, archive.months), ageArchived: ageArchives({ final, finalDate }, archive.months) };
  });
  return <ArchiveSelected records={records} noun={noun} canManage={archive.canManage} setMany={archive.setMany} fresh={archive.fresh} disabled={disabled} onConfirmed={(_ids, keys) => onConfirmed(keys)} />;
}
