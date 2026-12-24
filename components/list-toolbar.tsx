"use client";

/**
 * BOUNDARY (module 7, shared list toolbar): the one row of buttons above every list.
 * Inputs: the counts and the page's own click handlers. Outputs: clicks only; nothing here reads or saves a record.
 * Must not change: a page that passes none of `onSelectPage`, `showBulkNote` and `hiddenTicks` gets exactly the single "Select all N filtered" button and
 * the selection text it always had.
 */
import type { ReactNode } from "react";
import { ChevronDown } from "lucide-react";

import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";

export type ListToolbarExport = {
  /** The menu text, e.g. "CSV", "Excel", "Word", "PDF". */
  label: string;
  onSelect: () => void;
  /** Hover text saying what will be exported (see exportScopeTitle in lib/spreadsheet). */
  title?: string;
};

export type ListToolbarProps = {
  /** How many rows the current filters show. */
  visibleCount: number;
  selectedCount: number;
  /** Pages without row selection (Customers, Suppliers) leave these out and get only the Export menu. */
  onSelectAll?: () => void;
  onClear?: () => void;
  /**
   * A list drawn a page at a time passes both: the rows drawn now, and ticking just those. While fewer are drawn than the filters show,
   * "Select this page (100)" stands before "Select all 552 filtered".
   */
  pageCount?: number;
  onSelectPage?: () => void;
  /** Says, once more than 20 rows are ticked, that bulk actions apply to all of them. */
  showBulkNote?: boolean;
  /** Ticked rows the filters hide: how many, and what they are still part of (e.g. "exports and print"). Said when there are any. */
  hiddenTicks?: { count: number; keptIn: string };
  /** Only pages that already have "Print Selected" pass this. */
  onPrint?: () => void;
  /** The Job Board calls its print "Print Workshop Pack". */
  printLabel?: string;
  printDisabled?: boolean;
  printTitle?: string;
  /** Only the formats the page passes are listed; none passed means no Export menu. */
  exports?: ListToolbarExport[];
  /** The page's own bulk actions (e.g. Pay Selected in Full), shown last. */
  actions?: ReactNode;
  /** Extra classes on the touch-size buttons (the Job Board's bigger tablet targets). */
  buttonClassName?: string;
  /** Replaces the default "N selected of M filtered records" text. */
  statusText?: ReactNode;
  /** Disables Select all / Clear when there is nothing to act on (Jobs). */
  disableEmptyButtons?: boolean;
};

/** Hover text of a "Print Selected" that prints a pack of summaries, on a list that may also offer "Print selected PDFs" (components/pdf-batch-actions). */
export const SUMMARY_PRINT_TITLE = "Prints a short summary page for each one, not the documents themselves";

/** Above this many ticked rows the toolbar says that bulk actions apply to all of them. */
export const BULK_NOTE_ABOVE = 20;

/** The note for a big selection, or null when there is nothing to say. */
export function bulkNoteText(selectedCount: number): string | null {
  return selectedCount > BULK_NOTE_ABOVE ? `${selectedCount} rows are ticked. Bulk actions apply to all of them, including any not on screen.` : null;
}

/** What is said about ticked rows the filters hide, or null when there are none. */
export function hiddenTicksText({ count, keptIn }: { count: number; keptIn: string }): string | null {
  return count ? `${count} more ticked ${count === 1 ? "record is" : "records are"} hidden by the filters: still in ${keptIn}, left out of every other bulk action.` : null;
}

/** The labels of the Export menu, in order. Kept separate so the order and content can be unit tested. */
export function exportMenuLabels(exports: ListToolbarExport[] | undefined): string[] {
  return (exports ?? []).map((entry) => entry.label);
}

/**
 * The one row above every list: Select all, Clear, "N selected", Print (if the page has it), one Export menu,
 * then the page's own bulk actions. Wraps on a phone.
 */
export function ListToolbar({ visibleCount, selectedCount, onSelectAll, onClear, pageCount, onSelectPage, showBulkNote = false, hiddenTicks, onPrint, printLabel = "Print Selected", printDisabled, printTitle, exports, actions, buttonClassName = "", statusText, disableEmptyButtons = false }: ListToolbarProps) {
  const formats = exports ?? [];
  const split = Boolean(onSelectPage) && pageCount !== undefined && pageCount > 0 && pageCount < visibleCount;
  const note = showBulkNote ? bulkNoteText(selectedCount) : null;
  const hidden = hiddenTicks ? hiddenTicksText(hiddenTicks) : null;
  return (
    <div role="toolbar" aria-label="Selection and export" className="flex flex-wrap items-center gap-2">
      {onSelectAll && onClear ? (
        <>
          {split ? <Button variant="outline" className={buttonClassName} onClick={onSelectPage}>{`Select this page (${pageCount})`}</Button> : null}
          <Button variant="outline" className={buttonClassName} disabled={disableEmptyButtons && !visibleCount} onClick={onSelectAll}>{`Select all ${visibleCount} filtered`}</Button>
          <Button variant="outline" className={buttonClassName} disabled={disableEmptyButtons && !selectedCount} onClick={onClear}>Clear selection</Button>
          <span role="status" aria-live="polite" className="text-sm text-slate-600 dark:text-slate-300">
            {statusText ?? <><strong className="font-semibold text-ink">{selectedCount} selected</strong> of {visibleCount} filtered {visibleCount === 1 ? "record" : "records"}</>}
            {hidden ? <span className="block" data-testid="hidden-ticks">{hidden}</span> : null}
            {note ? <span data-testid="bulk-note" className="block font-medium">{note}</span> : null}
          </span>
        </>
      ) : null}
      {onPrint ? <Button variant="outline" className={buttonClassName} disabled={printDisabled} title={printTitle} onClick={onPrint}>{printLabel}</Button> : null}
      {formats.length ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" className={buttonClassName}>Export <ChevronDown className="size-4" aria-hidden /></Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            {formats.map((entry) => <DropdownMenuItem key={entry.label} title={entry.title} className="pointer-coarse:min-h-11" onSelect={entry.onSelect}>{entry.label}</DropdownMenuItem>)}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
      {actions}
    </div>
  );
}
