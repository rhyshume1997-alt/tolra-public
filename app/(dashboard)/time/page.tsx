"use client";

import { HoursRedesign } from "@/components/time/hours-redesign";

/** Weekly hours, Today tab (migrations 050, 051): clock in/out, breaks, the jobs worked and the time on each, totals. The new view is the only view. */
export default function WeeklyHoursTodayPage() {
  return <HoursRedesign tab="today" />;
}
