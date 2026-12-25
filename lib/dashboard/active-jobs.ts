/**
 * BOUNDARY (module 7, Dashboard): the jobs still in play, read once and counted in the browser for every jobs figure on the dashboard.
 * Inputs: the signed-in person's own client (row level security decides which jobs they get); the rows; the UK dates to count by.
 * Outputs: `loadActiveJobs` (every job unfinished, not inspected or in rework; null when the read failed or was cut short) and
 * `activeJobFigures` (the Open jobs, due, late, dated and running counts, and the open rows behind the panels).
 * Must not change: each count is the same rule as the database filter it is named after (lib/job-flow, lib/job-status), to the letter:
 * "cancelled" is compared exactly as the filter compares it, and a missing value matches nothing but "is null"
 * (tests/unit/dashboard-active-jobs.test.ts works both out over the same rows). A failed read is null, never 0.
 */
import { onTimeJobCount } from "@/lib/job-status";
import { type DashboardClient, qAll } from "@/lib/dashboard/queries";

export type ActiveJob = {
  id: string; job_no: string | null; customer: string | null; status: string | null; stage: string | null;
  started_at: string | null; finished_at: string | null; inspected_at: string | null; date_required: string | null; due_date: string | null;
};

export const ACTIVE_JOB_COLUMNS = "id, job_no, customer, status, stage, started_at, finished_at, inspected_at, date_required, due_date";
/** Wide enough for the open jobs (OPEN_JOBS_FILTER), the unfinished ones and the ones waiting for inspection. Cancelled jobs are in it too. */
export const ACTIVE_JOBS_FILTER = "finished_at.is.null,inspected_at.is.null,stage.eq.rework";

export async function loadActiveJobs(client: DashboardClient): Promise<ActiveJob[] | null> {
  const { data } = await qAll((from, to) => client.from("jobs").select(ACTIVE_JOB_COLUMNS).or(ACTIVE_JOBS_FILTER).order("created_at", { ascending: false }).order("id").range(from, to));
  return data as ActiveJob[] | null;
}

/** A DATE as a number that sorts as the database sorts it (a mistyped year can have five figures); null when there is none. */
function dayNumber(value: string | null | undefined): number | null {
  const parts = /^(\d{4,})-(\d{2})-(\d{2})/.exec(value ?? "");
  return parts ? Number(parts[1]) * 10_000 + Number(parts[2]) * 100 + Number(parts[3]) : null;
}
const missing = (value: unknown) => value === null || value === undefined;

/** NOT_CANCELLED_JOBS_FILTER. */
const notCancelled = (job: ActiveJob) => missing(job.status) || job.status !== "cancelled" || !missing(job.finished_at);
/** OPEN_JOBS_FILTER. */
const isOpen = (job: ActiveJob) => job.stage === "rework" || missing(job.inspected_at);
/** RUNNING_JOBS_FILTER. */
const isRunning = (job: ActiveJob) => job.stage === "rework" || (missing(job.finished_at) && missing(job.inspected_at) && !missing(job.started_at));
/** HAS_REQUIRED_DATE_FILTER. */
const isDated = (job: ActiveJob) => !missing(job.date_required) || !missing(job.due_date);

export type ActiveJobFigures = {
  /** Not cancelled and open, for the panels that count by status and by day. */
  open: ActiveJob[];
  openJobs: number;
  /** Open, with a required or due date from today to the end of the window (both included). */
  openDue: number;
  /** Unfinished and past the required date (date_required, else due_date for older jobs). */
  late: number;
  /** Unfinished with a required date and not late. */
  onTime: number;
  running: number;
  /** Unfinished, with a required or due date in the same window (the workshop's Due within 7 days). */
  unfinishedDue: number;
};

export function activeJobFigures(rows: ActiveJob[], today: string, windowEnd: string): ActiveJobFigures {
  const from = dayNumber(today)!;
  const to = dayNumber(windowEnd)!;
  const inWindow = (value: string | null) => { const day = dayNumber(value); return day !== null && day >= from && day <= to; };
  const isDue = (job: ActiveJob) => inWindow(job.date_required) || inWindow(job.due_date);
  const isLate = (job: ActiveJob) => { const day = dayNumber(missing(job.date_required) ? job.due_date : job.date_required); return day !== null && day < from; };

  const live = rows.filter(notCancelled);
  const open = live.filter(isOpen);
  const unfinished = live.filter((job) => missing(job.finished_at));
  const late = unfinished.filter(isLate).length;
  return {
    open,
    openJobs: open.length,
    openDue: open.filter(isDue).length,
    late,
    onTime: onTimeJobCount(unfinished.filter(isDated).length, late),
    running: live.filter(isRunning).length,
    unfinishedDue: unfinished.filter(isDue).length,
  };
}
