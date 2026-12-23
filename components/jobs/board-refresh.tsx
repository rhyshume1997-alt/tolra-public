/**
 * BOUNDARY (module 2, Jobs): how the Job Board looks while the jobs on it are the copy kept from the last visit (lib/jobs/use-board-jobs.ts).
 * Inputs: `refreshing`, and the part of the board that works on jobs. Outputs: one line saying the board is updating, and that part inert.
 * Must not change: nothing inside BoardWorkArea can be pressed, ticked, printed or exported while `refreshing`; the line takes no room, so
 * nothing moves under a finger at the moment the buttons start to work.
 */
import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

/** Stays just below the app's top bar (components/topbar: sticky top-0, h-16) wherever the board is scrolled to. */
export function BoardUpdatingNote({ refreshing }: { refreshing: boolean }) {
  if (!refreshing) return null;
  return (
    <div className="pointer-events-none sticky top-16 z-30 !my-0 h-0 text-center print:hidden">
      <p role="status" data-testid="board-updating" className="mt-2 inline-block rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white shadow-lg">Updating the board…</p>
    </div>
  );
}

export function BoardWorkArea({ refreshing, className, children }: { refreshing: boolean; className?: string; children: ReactNode }) {
  return <div data-testid="board-work-area" inert={refreshing} className={cn(refreshing && "opacity-70", className)}>{children}</div>;
}
