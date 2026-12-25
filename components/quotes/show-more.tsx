/**
 * BOUNDARY (module 3, Quotes / RFQ / Sales Orders): under a long list, how many of the filtered records are drawn and the buttons that draw more.
 * Inputs: the number drawn, the number filtered, what they are called, and what the buttons do. Outputs: the bar, or nothing when all are drawn.
 * Must not change: the wording, and `data-testid` ("quotes-pagination" and so on). Nothing is read here.
 */
import { Button } from "@/components/ui/button";
import { SALES_PAGE_SIZE } from "@/lib/quotes/sales-cache";

export function ShowMoreRows({ shown, total, many, testId, onShowMore, onShowAll }: { shown: number; total: number; many: string; testId: string; onShowMore: () => void; onShowAll: () => void }) {
  if (total <= shown) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 pt-2 text-sm text-slate-600" data-testid={testId}>
      <span>Showing {shown.toLocaleString("en-GB")} of {total.toLocaleString("en-GB")} {many}</span>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" onClick={onShowMore}>Show {Math.min(SALES_PAGE_SIZE, total - shown)} more</Button>
        <Button variant="ghost" size="sm" onClick={onShowAll}>Show all</Button>
      </div>
    </div>
  );
}
