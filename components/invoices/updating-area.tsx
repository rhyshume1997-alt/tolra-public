/**
 * BOUNDARY (module 4, Invoices / Delivery notes / Purchase orders): the working area of a list (totals, filters, toolbar, rows).
 * Inputs: whether a cached copy is on screen while this visit's first read runs, and the area. Outputs: the area, and while it is updating a line
 * that says so. Must not change: while updating, nothing in the area can be clicked, focused or read out (inert): its rows may be out of date;
 * the line takes no room, so no row moves under the pointer at the moment the list becomes usable.
 */
import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

export function UpdatingArea({ updating, className, children }: { updating: boolean; className?: string; children: ReactNode }) {
  return (
    <div className="relative min-w-0">
      {updating ? (
        <div className="pointer-events-none sticky top-20 z-20 flex h-0 justify-center print:hidden">
          <p role="status" data-testid="list-updating" className="h-fit rounded-full border border-slate-300 bg-white px-4 py-1.5 text-sm font-medium text-slate-700 shadow-sm">Updating the list…</p>
        </div>
      ) : null}
      <div inert={updating} className={cn(updating && "opacity-70", className)}>{children}</div>
    </div>
  );
}
