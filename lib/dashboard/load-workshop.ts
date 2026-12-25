/**
 * BOUNDARY (module 7, Dashboard): the workshop and viewer figures (Jobs running, Due within 7 days, Delivery notes, My jobs, Priority jobs, the
 * week's bookings).
 * Inputs: the signed-in person's own client, their id, how to get the jobs still in play (asked for once, shared with Needs attention), and the keys
 * of the tiles on the page. Outputs: the figures; each is null when its read failed or its tile is hidden.
 * Must not change: read only; no money and no quotes are read here; cancelled jobs are left out of every list, except one this person still has a run
 * open on, which My jobs shows so it can be paused; every read is asked for at once.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { activeJobFigures, type ActiveJob } from "@/lib/dashboard/active-jobs";
import { dashboardDates } from "@/lib/dashboard/dashboard-dates";
import { head, NOT_READ, q } from "@/lib/dashboard/queries";
import type { TileKeys } from "@/lib/dashboard/load-overview";
import { NOT_CANCELLED_JOBS_FILTER } from "@/lib/job-status";
import { MY_JOB_COLUMNS, MY_JOBS_LIMIT, type MyJobInput, myJobs, type MyJob } from "@/lib/my-jobs";

export type WorkshopData = {
  /** Running: started and not finished, or in rework (the Job Board's Running). */
  running: number | null;
  dueThisWeek: number | null;
  /** The last day of the window dueThisWeek was counted over (YYYY-MM-DD), so the label shows the date the count used. */
  dueBy: string;
  deliveryNotes: number | null;
  priorityJobs: Array<{ id: string; jobNo: string; description: string; stage: string; status: string }> | null;
  bookings: Array<{ id: string; machine: string; jobNo: string; start: string }> | null;
  myJobs: MyJob[] | null;
  /** A read behind any of it failed: a figure is a dash, or a list may miss a name or a job. */
  someFailed: boolean;
};
export const workshopFailed = (data: WorkshopData) => data.someFailed;

export async function loadWorkshopData(client: Pick<SupabaseClient, "from">, userId: string | null | undefined, activeJobs: () => Promise<ActiveJob[] | null>, keys: TileKeys): Promise<WorkshopData> {
  const { today, weekEnd, monday, sunday } = dashboardDates();
  const wantsMine = Boolean(userId) && keys.has("my-jobs");
  const wantsSchedule = keys.has("workshop-schedule");
  const wantsJobs = keys.has("jobs-running") || keys.has("due-this-week");
  // Its own object: NOT_READ itself is what a read that failed gives (lib/dashboard/queries q).
  const skipped = Promise.resolve({ ...NOT_READ });

  const [active, notes, priority, bookings, machines, mineRes, cancelledRuns] = await Promise.all([
    wantsJobs ? activeJobs() : null,
    keys.has("delivery-notes") ? q(head(client, "delivery_notes").eq("status", "awaiting")) : skipped,
    keys.has("priority-jobs")
      ? q(client.from("jobs").select("id, job_no, description, stage, status, date_required").is("finished_at", null).or(NOT_CANCELLED_JOBS_FILTER).order("date_required", { ascending: true, nullsFirst: false }).limit(5))
      : skipped,
    wantsSchedule
      ? q(client.from("machine_bookings").select("id, job_no, start_at, machine_id").neq("status", "complete").gte("start_at", monday.toISOString()).lt("start_at", sunday.toISOString()).order("start_at").limit(8))
      : skipped,
    wantsSchedule ? q(client.from("machines").select("id, name")) : skipped,
    wantsMine
      ? q(client.from("jobs").select(MY_JOB_COLUMNS).eq("assigned_to", userId!).or("finished_at.is.null,stage.eq.rework").or(NOT_CANCELLED_JOBS_FILTER).order("date_required", { ascending: true, nullsFirst: false }).limit(200))
      : skipped,
    // A cancelled job this person still has a run open on (a Start made with no signal): listed so they can pause it.
    wantsMine
      ? q(client.from("machine_runs").select(`jobs!inner(${MY_JOB_COLUMNS})`).eq("operator_id", userId!).is("ended_at", null).eq("jobs.status", "cancelled").is("jobs.finished_at", null).limit(MY_JOBS_LIMIT))
      : skipped,
  ]);
  const figures = active ? activeJobFigures(active, today, weekEnd) : null;
  const names = new Map((machines.data ?? []).map((m) => [String(m.id), String(m.name ?? "")]));
  // Fetch a bounded larger set: DB order ignores due_date fallback, so myJobs sorts by effective date and caps display at 20.
  const stillRunning = new Map<string, MyJobInput>((cancelledRuns.data ?? []).map((row) => [String(row.jobs.id), row.jobs]));
  return {
    running: figures?.running ?? null,
    dueThisWeek: figures?.unfinishedDue ?? null,
    dueBy: weekEnd,
    deliveryNotes: notes.count,
    priorityJobs: priority.data ? priority.data.map((row) => ({ id: String(row.id), jobNo: row.job_no || "", description: row.description || "", stage: row.stage || "", status: row.status || "" })) : null,
    bookings: bookings.data ? bookings.data.map((row) => ({ id: String(row.id), machine: names.get(String(row.machine_id)) || "Machine", jobNo: row.job_no || "", start: row.start_at })) : null,
    myJobs: userId && mineRes.data ? myJobs([...mineRes.data, ...stillRunning.values()], userId, MY_JOBS_LIMIT, today, new Set(stillRunning.keys())) : null,
    someFailed: (wantsJobs && !active) || [notes, priority, bookings, machines, mineRes, cancelledRuns].includes(NOT_READ),
  };
}
