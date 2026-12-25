"use client";

/**
 * BOUNDARY (module 7, Dashboard): the charts drawn with recharts. Inputs: the points and their label. Outputs: a chart of a fixed height.
 * Must not change: no data reads; each height is the one components/dashboard/lazy-charts keeps free while this file is on its way. The dashboard
 * loads this file apart from the page; whoever needs only a panel or a bar takes it from components/dashboard-panels.
 */
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

import { gbp } from "@/lib/money";
import { COLOUR_TOKENS } from "@/lib/status-colours";

export { BarList, LIGHT_COLOUR, LightDot, Panel, SplitBar } from "@/components/dashboard-panels";

const axis = { tickLine: false, axisLine: false, tick: { fontSize: 12, fill: "var(--muted-foreground)" } } as const;
const kGbp = (value: number) => (Math.abs(value) >= 1000 ? `£${Math.round(value / 100) / 10}k` : `£${Math.round(value)}`);

/** Money per month (received, or invoiced ex VAT: `label` names which), as a line with a light fill under it. */
export function RevenueLine({ data, label = "Received" }: { data: Array<{ month: string; revenue: number }>; label?: string }) {
  return (
    <div className="h-56">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: -4 }}>
          <CartesianGrid stroke="var(--line)" vertical={false} />
          <XAxis dataKey="month" {...axis} />
          <YAxis {...axis} width={52} tickFormatter={kGbp} />
          <Tooltip cursor={{ stroke: "var(--line)" }} formatter={(value) => [gbp(Number(value), 0), label]} />
          <Area type="linear" dataKey="revenue" stroke="var(--brand)" strokeWidth={2.5} fill="var(--brand)" fillOpacity={0.08} dot={{ r: 3, fill: "var(--brand)", strokeWidth: 0 }} activeDot={{ r: 5 }} />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

/** A small line of one figure over time (the money-owed trend): no axes, a fixed height so it never moves the page, a tooltip per point. */
export function Sparkline({ data, label }: { data: Array<{ date: string; value: number }>; label: string }) {
  return (
    <div className="h-16" role="img" aria-label={`${label}: ${data.length} points, latest ${gbp(data[data.length - 1]?.value ?? 0, 0)}`}>
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={data} margin={{ top: 4, right: 4, bottom: 4, left: 4 }}>
          <Tooltip cursor={{ stroke: "var(--line)" }} labelFormatter={(value) => String(value)} formatter={(value) => [gbp(Number(value), 0), label]} />
          <Line type="linear" dataKey="value" stroke="var(--brand)" strokeWidth={2} dot={false} activeDot={{ r: 4 }} isAnimationActive={false} />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

/** On-time delivery per month as a line, with the target drawn across. */
export function PercentLine({ data, target }: { data: Array<{ month: string; percent: number | null }>; target: number }) {
  return (
    <div className="h-44">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: -12 }}>
          <CartesianGrid stroke="var(--line)" vertical={false} />
          <XAxis dataKey="month" {...axis} />
          <YAxis {...axis} width={44} domain={[0, 100]} ticks={[0, 50, 100]} tickFormatter={(value) => `${value}%`} />
          <ReferenceLine y={target} stroke={COLOUR_TOKENS.green.light} strokeDasharray="4 4" label={{ value: `Target ${target}%`, position: "insideBottomRight", fontSize: 11, fill: "var(--muted-foreground)" }} />
          <Tooltip formatter={(value) => [value === null ? "No dated jobs" : `${value}%`, "On time"]} />
          <Line type="linear" dataKey="percent" stroke="var(--brand)" strokeWidth={2.5} connectNulls dot={{ r: 3, fill: "var(--brand)", strokeWidth: 0 }} />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

/** Jobs coming due per day over the next two weeks; today and overdue days stand out. */
export function DueColumns({ data }: { data: Array<{ date: string; count: number }> }) {
  const rows = data.map((day) => ({ ...day, label: new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", timeZone: "Europe/London" }).format(new Date(`${day.date}T12:00:00Z`)) }));
  return (
    <div className="h-44">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={rows} margin={{ top: 8, right: 4, bottom: 0, left: -24 }}>
          <CartesianGrid stroke="var(--line)" vertical={false} />
          <XAxis dataKey="label" {...axis} interval={1} />
          <YAxis {...axis} allowDecimals={false} width={40} />
          <Tooltip cursor={{ fill: "var(--canvas)" }} formatter={(value) => [`${value} job${Number(value) === 1 ? "" : "s"}`, "Due"]} />
          <Bar dataKey="count" fill="var(--brand)" maxBarSize={28} radius={0} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
