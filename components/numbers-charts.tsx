"use client";

/**
 * BOUNDARY (Numbers): invoiced and received for each month, side by side on ONE money axis (the same unit, so one scale).
 * Inputs: one row per month. Outputs: `CashBars`: the legend and the chart's box at once, the bars when their code is in;
 * `loadCashChart`, to start fetching that code beside the figures.
 * Must not change: the box has its height from the start, so nothing below it moves. If the code can't be fetched the box says so, with
 * a button to try again, and the next visit tries again too; the month table under it still has every figure.
 */
import { INVOICED_COLOUR, RECEIVED_COLOUR, type CashBarRow } from "@/components/numbers/cash-bars-colours";
import { panelOnDemand } from "@/components/ui/on-demand";

const CashBarsChart = panelOnDemand<{ data: CashBarRow[] }>(() => import("@/components/numbers/cash-bars-chart").then((chart) => chart.CashBarsChart),
  { height: "h-full", askTwice: true, failedText: "Couldn’t load the chart. The figures are in the table below." });

export const loadCashChart = (): Promise<void> => CashBarsChart.warm();

export function CashBars({ data }: { data: CashBarRow[] }) {
  return (
    <div>
      <div className="mb-2 flex flex-wrap gap-x-4 gap-y-1 text-[0.8125rem] text-muted-foreground" aria-hidden>
        <span className="inline-flex items-center gap-1.5"><span className="inline-block size-2.5" style={{ background: INVOICED_COLOUR }} />Invoiced ex VAT</span>
        <span className="inline-flex items-center gap-1.5"><span className="inline-block size-2.5" style={{ background: RECEIVED_COLOUR }} />Received</span>
      </div>
      <div className="h-56" data-testid="numbers-cash-chart">
        <CashBarsChart data={data} />
      </div>
    </div>
  );
}
