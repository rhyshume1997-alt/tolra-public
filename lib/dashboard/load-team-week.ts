/**
 * BOUNDARY (module 7, Dashboard): the owner's team view: this week per person, and who is clocked in now, from one read of the week's records.
 * Inputs: the signed-in person's own client; the time now. Outputs: the rows (lib/team-week teamRows) and the count (lib/floor-attendance).
 * Must not change: the same records and rules as Weekly hours, so the hours and "Clocked in" here and there always agree; the clocked-in count uses
 * exactly the clock records lib/floor-attendance loadClockedIn would read (the week read covers that window and is never cut short: it throws).
 * Any failure throws: no hours and no count are shown, never part of them. A failed read of who finished jobs counts none, as before.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { loadCompanyPeople } from "@/lib/company-people";
import { clockedInNow, type ClockedIn, clockReadWindow } from "@/lib/floor-attendance";
import { teamRows, type TeamRow } from "@/lib/team-week";
import { type AttendanceEvent, localDateOf, weekStartOf } from "@/lib/time-sheet";
import { loadWeek } from "@/lib/time-week";

export type TeamWeekData = { rows: TeamRow[]; clocked: ClockedIn };

/** The clock records in the window a "clocked in now" count reads: both ends as the database compares them (from, up to but not including). */
export function clockRecordsNow(events: AttendanceEvent[], now: Date): AttendanceEvent[] {
  const { lo, hi } = clockReadWindow(now);
  const from = Date.parse(lo);
  const to = Date.parse(hi);
  return events.filter((event) => { const at = Date.parse(event.at); return at >= from && at < to; });
}

export async function loadTeamWeek(client: Pick<SupabaseClient, "from" | "rpc">, now = new Date()): Promise<TeamWeekData> {
  const weekStart = weekStartOf(localDateOf(now));
  const [week, names, finished] = await Promise.all([
    loadWeek(client, weekStart, null, Date.now(), { viewOnly: true }), // nothing is approved here
    loadCompanyPeople(client, { usernames: true }),
    client.from("jobs").select("finished_by").gte("finished_at", `${weekStart}T00:00:00`),
  ]);
  const jobNos = Object.fromEntries(Object.values(week.data.jobs).map((job) => [job.id, job.job_no]));
  return {
    rows: teamRows({
      people: week.people,
      events: week.data.events,
      labour: week.data.labour,
      jobNos,
      finishedBy: finished.error ? [] : ((finished.data ?? []) as Array<{ finished_by: string | null }>).map((row) => row.finished_by),
      names: names ?? {},
    }),
    clocked: clockedInNow(clockRecordsNow(week.data.events, now), week.data.settings, now),
  };
}
