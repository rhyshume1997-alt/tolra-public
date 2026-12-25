/**
 * BOUNDARY (module 7, Dashboard): one line saying the figures on screen are the ones kept from a moment ago and fresh ones are on their way.
 * Inputs: whether any figure shown is still a kept one. Outputs: the line, or nothing.
 * Must not change: it takes no room and can't be tapped, so nothing moves under a finger when the fresh figures arrive.
 */
export function DashboardUpdatingNote({ updating }: { updating: boolean }) {
  if (!updating) return null;
  return (
    <div className="pointer-events-none fixed inset-x-0 top-20 z-20 flex h-0 justify-center print:hidden">
      <p role="status" data-testid="dashboard-updating" className="h-fit rounded-full border border-slate-300 bg-white px-4 py-1.5 text-sm font-medium text-slate-700 shadow-sm">Updating the dashboard…</p>
    </div>
  );
}
