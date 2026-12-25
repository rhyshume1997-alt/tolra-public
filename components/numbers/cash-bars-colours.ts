/**
 * BOUNDARY (Numbers): what the cash chart's legend (components/numbers-charts.tsx) and its bars (cash-bars-chart.tsx) share.
 * Outputs: the two colours and the shape of a month. Must not change: no recharts here, so the legend can be drawn without it.
 */
import { COLOUR_TOKENS } from "@/lib/status-colours";

export const INVOICED_COLOUR = "var(--brand)";
export const RECEIVED_COLOUR = COLOUR_TOKENS.blue.light;
export type CashBarRow = { label: string; invoiced: number | null; received: number | null };
