"use client";

/**
 * BOUNDARY (module 4, Purchase orders / Delivery notes): the line under a list that has more rows than are drawn.
 * Inputs: how many rows are drawn and how many the filters show, what the rows are called, and what the two buttons do.
 * Outputs: the line, only while some rows are not drawn. Must not change: display only; it never alters ticks, counts, totals or exports.
 */
import { Button } from "@/components/ui/button";
import { LIST_PAGE_SIZE } from "@/lib/purchase-orders/use-drawn-limit";

export function ListPagination({ drawn, total, noun, testId, onShowMore, onShowAll }: {
  drawn: number;
  total: number;
  /** "purchase orders" */
  noun: string;
  testId: string;
  onShowMore: () => void;
  onShowAll: () => void;
}) {
  const remaining = total - drawn;
  if (remaining <= 0) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 pt-3 text-sm text-slate-600" data-testid={testId}>
      <span>Showing {drawn.toLocaleString("en-GB")} of {total.toLocaleString("en-GB")} {noun}</span>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" onClick={onShowMore}>Show {Math.min(LIST_PAGE_SIZE, remaining)} more</Button>
        <Button variant="ghost" size="sm" onClick={onShowAll}>Show all</Button>
      </div>
    </div>
  );
}
