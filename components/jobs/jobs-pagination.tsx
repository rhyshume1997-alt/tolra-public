"use client";

/**
 * BOUNDARY (module 2, Job Board): the line under a long list of jobs, the same look as on Invoices (components/invoices/invoice-pagination.tsx).
 * Inputs: rows drawn, rows listed, what a row is called ("rows" while grouped, where a job can stand under two machines), the page size, "show more" and "show all". Output: that line, only while some rows aren't drawn.
 * Must not change: display only; it never changes the ticks, counts, print or export.
 */
import { Button } from "@/components/ui/button";

export function JobsPaginationBar({ shownCount, totalCount, noun = "jobs", pageSize, onShowMore, onShowAll }: {
  shownCount: number; totalCount: number; noun?: "jobs" | "rows"; pageSize: number; onShowMore: () => void; onShowAll: () => void;
}) {
  const remaining = totalCount - shownCount;
  if (remaining <= 0) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 pt-3 text-sm text-slate-600 dark:text-slate-300" data-testid="jobs-pagination">
      <span>Showing {shownCount.toLocaleString("en-GB")} of {totalCount.toLocaleString("en-GB")} {noun}</span>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" onClick={onShowMore}>Show {Math.min(pageSize, remaining)} more</Button>
        <Button variant="ghost" size="sm" onClick={onShowAll}>Show all</Button>
      </div>
    </div>
  );
}
