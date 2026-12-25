/**
 * BOUNDARY (module 7, Dashboard): the days the dashboard's figures are counted on, worked out once for a visit.
 * Inputs: the time now. Outputs: `dashboardDates` (UK days as YYYY-MM-DD, the six months of the charts, and this week from Monday).
 * Must not change: due within 7 days is lib/dates dueWindow; the months are UK calendar months, named from the 15th so no month is skipped.
 */
import { dueWindow, toDateInput } from "@/lib/dates";

const DAY_MS = 86_400_000;

export type Month = { key: string; month: string };

export type DashboardDates = {
  today: string;
  /** The last day of the due-within-7-days window; the label shows the date the count used. */
  weekEnd: string;
  months: Month[];
  /** The first day of the six months. */
  since: string;
  monthStart: string;
  ninetyDaysAgo: string;
  monday: Date;
  sunday: Date;
  nowIso: string;
};

const monthKey = (iso: string) => toDateInput(iso).slice(0, 7);

export function lastSixMonths(now = new Date()): Month[] {
  const out: Month[] = [];
  for (let i = 5; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 15);
    out.push({ key: monthKey(d.toISOString()), month: new Intl.DateTimeFormat("en-GB", { month: "short", timeZone: "Europe/London" }).format(d) });
  }
  return out;
}

export function dashboardDates(now = new Date()): DashboardDates {
  const { today, end: weekEnd } = dueWindow(now);
  const months = lastSixMonths(now);
  const monday = new Date(now);
  monday.setHours(0, 0, 0, 0);
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
  return {
    today, weekEnd, months,
    since: `${months[0].key}-01`,
    monthStart: `${months[5].key}-01`,
    ninetyDaysAgo: toDateInput(new Date(now.getTime() - 90 * DAY_MS)),
    monday,
    sunday: new Date(monday.getTime() + 7 * DAY_MS),
    nowIso: now.toISOString(),
  };
}
