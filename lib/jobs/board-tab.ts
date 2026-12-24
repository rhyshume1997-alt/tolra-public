/**
 * BOUNDARY (module 2, Jobs): which Job Board tab a job is on: Open, Complete or Archived. Pure.
 * Inputs: the board's job, its by-hand archive choice, the company's archive age, whether someone is on the job now. Output: the tab.
 * Must not change:
 * - a cancelled job is under Archived, unless someone is on it now (a Start sent late): then it stays under Open so it can be paused;
 * - an unfinished job that is not cancelled is never archived, whatever was chosen by hand before;
 * - work finished after a cancel is real work: the choice the cancel made no longer counts.
 */
import { phaseOf as archivePhase } from "@/lib/archive";
import { isCancelledJob } from "@/lib/job-status";
import { type JobState, phaseOf } from "@/lib/jobs/board-filters";

export function boardTabOf(job: JobState, manual: Parameters<typeof archivePhase>[1], months: Parameters<typeof archivePhase>[2], onItNow: boolean): "active" | "done" | "archived" {
  if (isCancelledJob(job)) return onItNow ? "active" : "archived";
  const phase = phaseOf(job);
  if (phase === "active") return "active";
  return archivePhase({ final: true, finalDate: job.inspected_at }, job.cancelled ? undefined : manual, months) === "archived" ? "archived" : phase;
}
