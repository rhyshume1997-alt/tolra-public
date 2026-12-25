"use client";

/**
 * BOUNDARY (module 7, Dashboard): the dashboard's charts, with the charts library downloaded on its own and only when a section with a chart loads.
 * Inputs: the same as components/dashboard-charts. Outputs: the chart; until its code is in, an empty box of the same height.
 * Must not change: the height kept free is the chart's own, so nothing moves when it is drawn; code that can't be downloaded shows words and
 * a button to try again in that same box, is asked for again on the next visit, and never takes the rest of the page down with it.
 */
import type { ComponentProps, ComponentType } from "react";

import { panelOnDemand } from "@/components/ui/on-demand";

type Charts = typeof import("@/components/dashboard-charts");
export const CHART_HEIGHT = { RevenueLine: "h-56", Sparkline: "h-16", PercentLine: "h-44", DueColumns: "h-44" } as const;

const load = () => import("@/components/dashboard-charts");

const chart = <P extends object>(name: keyof typeof CHART_HEIGHT, pick: (charts: Charts) => ComponentType<P>) =>
  panelOnDemand<P>(() => load().then(pick), { height: CHART_HEIGHT[name], askTwice: true, failedText: "Couldn't load this." });

export const RevenueLine = chart<ComponentProps<Charts["RevenueLine"]>>("RevenueLine", (charts) => charts.RevenueLine);
export const Sparkline = chart<ComponentProps<Charts["Sparkline"]>>("Sparkline", (charts) => charts.Sparkline);
export const PercentLine = chart<ComponentProps<Charts["PercentLine"]>>("PercentLine", (charts) => charts.PercentLine);
export const DueColumns = chart<ComponentProps<Charts["DueColumns"]>>("DueColumns", (charts) => charts.DueColumns);

/** Starts the download, so the chart is ready when its figures are. */
export function warmCharts(): void {
  for (const part of [RevenueLine, Sparkline, PercentLine, DueColumns]) void part.warm();
}
