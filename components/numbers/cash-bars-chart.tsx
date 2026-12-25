"use client";

/**
 * BOUNDARY (Numbers): the drawn part of the "Are invoices turning into cash?" chart, and the only file of the page that loads recharts.
 * Inputs: one row per month (null: that figure could not be read). Outputs: the bars, filling the box they are put in.
 * Must not change: only components/numbers-charts.tsx imports it, on demand, so its code is not part of the page's own download. One
 * money axis for both figures; a month that could not be read has no bar.
 */
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

import { INVOICED_COLOUR, RECEIVED_COLOUR, type CashBarRow } from "@/components/numbers/cash-bars-colours";
import { gbp } from "@/lib/money";

const axis = { tickLine: false, axisLine: false, tick: { fontSize: 12, fill: "var(--muted-foreground)" } } as const;
const kGbp = (value: number) => (Math.abs(value) >= 1000 ? `£${Math.round(value / 100) / 10}k` : `£${Math.round(value)}`);

export function CashBarsChart({ data }: { data: CashBarRow[] }) {
  const named: Record<string, string> = { invoiced: "Invoiced ex VAT", received: "Received" };
  return (
    <ResponsiveContainer width="100%" height="100%">
      <BarChart data={data} margin={{ top: 8, right: 4, bottom: 0, left: -4 }}>
        <CartesianGrid stroke="var(--line)" vertical={false} />
        <XAxis dataKey="label" {...axis} interval="preserveStartEnd" />
        <YAxis {...axis} width={52} tickFormatter={kGbp} />
        <Tooltip cursor={{ fill: "var(--line)", fillOpacity: 0.4 }} formatter={(value, name) => [gbp(Number(value), 0), named[String(name)] ?? String(name)]} />
        <Bar dataKey="invoiced" fill={INVOICED_COLOUR} maxBarSize={22} radius={0} isAnimationActive={false} />
        <Bar dataKey="received" fill={RECEIVED_COLOUR} maxBarSize={22} radius={0} isAnimationActive={false} />
      </BarChart>
    </ResponsiveContainer>
  );
}
