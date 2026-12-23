/**
 * BOUNDARY (module 3, Quotes / RFQ / Sales Orders): the part of a list page that acts on its rows (totals, filters, toolbar, exports,
 * bulk actions, the list), shown from the cache (lib/quotes/sales-cache.ts) while the first fresh read is still running.
 * Inputs: whether the rows on screen are cached ones, the layout class the children had, the children.
 * Output: the children; while updating they are inert (no click, focus or keyboard) under a short "Updating the list…" line that
 * takes no room, so nothing moves under the pointer when the list becomes usable.
 * Must not change: cached rows are never usable. Keep every control that reads the rows inside; "New ..." buttons stay outside.
 */
import type { ReactNode } from "react";

export function ListUntilFresh({ updating, className, children }: { updating: boolean; className: string; children: ReactNode }) {
  return (
    <div className="relative min-w-0">
      {updating ? (
        <div className="pointer-events-none sticky top-20 z-20 flex h-0 justify-center print:hidden">
          <p role="status" className="h-fit rounded-full border border-slate-300 bg-white px-4 py-1.5 text-sm font-medium text-slate-700 shadow-sm">Updating the list…</p>
        </div>
      ) : null}
      <div inert={updating} aria-busy={updating || undefined} className={updating ? `${className} opacity-70` : className}>{children}</div>
    </div>
  );
}
