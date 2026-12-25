/**
 * BOUNDARY (module 3, Quotes): the coloured bar and its legend: how many quotes of each status the list is scoped to.
 * Inputs: the scope's name, its counts (lib/list-filter.ts quoteLegend), and whether to say where expired quotes are. Outputs: the bar, or
 * nothing when there are none. Must not change: it counts nothing itself, and every status is named in the legend, with its number.
 */
import { STATUS_ORDER, STATUS_STYLES } from "@/lib/quotes/quote-model";
import type { QuoteStatus } from "@/lib/quote-status";

export function QuoteStatusBar({ scope, counts, expiredNote }: { scope: string; counts: Record<QuoteStatus, number>; expiredNote: boolean }) {
  const total = STATUS_ORDER.reduce((sum, status) => sum + counts[status], 0);
  if (!total) return null;
  return (
    <div className="space-y-2">
      <div className="flex h-1.5 w-full overflow-hidden rounded-none bg-ink/5" role="img" aria-label="Quotes by status">
        {STATUS_ORDER.filter((status) => counts[status]).map((status) => (
          <span key={status} title={`${STATUS_STYLES[status].label}: ${counts[status]}`} className={`${STATUS_STYLES[status].bar} h-full`} style={{ width: `${(counts[status] / total) * 100}%` }} />
        ))}
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600">
        <span className="font-semibold">{scope}{expiredNote ? " (expired quotes are under Done)" : ""}:</span>
        {STATUS_ORDER.map((status) => <span key={status} className="inline-flex items-center gap-1.5"><span className={`size-2.5 rounded-none ${STATUS_STYLES[status].bar}`} />{STATUS_STYLES[status].label} ({counts[status]})</span>)}
      </div>
    </div>
  );
}
