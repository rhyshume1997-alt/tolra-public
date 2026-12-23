"use client";

/**
 * BOUNDARY (module 4, Invoices): incremental pagination footer for large invoice lists.
 * Inputs: displayed row count, total filtered row count, page size, and show-more / show-all callbacks.
 * Outputs: compact pagination bar rendered only when total exceeds displayed.
 * Must not change: display-only; never alters selection, totals, aging, or export datasets.
 */
import { Button } from "@/components/ui/button";

export function InvoicePaginationBar({
  shownCount,
  totalCount,
  pageSize,
  onShowMore,
  onShowAll,
}: {
  shownCount: number;
  totalCount: number;
  pageSize: number;
  onShowMore: () => void;
  onShowAll: () => void;
}) {
  const remaining = totalCount - shownCount;
  if (remaining <= 0) return null;
  return (
    <div
      className="flex flex-wrap items-center justify-between gap-2 pt-3 text-sm text-slate-600"
      data-testid="invoices-pagination"
    >
      <span>
        Showing {shownCount.toLocaleString("en-GB")} of {totalCount.toLocaleString("en-GB")} invoices
      </span>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" onClick={onShowMore}>
          Show {Math.min(pageSize, remaining)} more
        </Button>
        <Button variant="ghost" size="sm" onClick={onShowAll}>
          Show all
        </Button>
      </div>
    </div>
  );
}
