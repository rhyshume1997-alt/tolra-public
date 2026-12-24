/**
 * BOUNDARY (module 2, Jobs): which Job Board tab a job is on (Open, Complete or Archived), whether the tiles count it, and what is said on a
 * cancelled job that is not simply over. Pure.
 * Inputs: the board's job, its by-hand archive choice, the company's archive age, whether someone is on the job now. Output: the tab, the count, the words.
 * Must not change:
 * - a cancelled job is under Archived, unless someone is on it now (a Start sent late): then it stays under Open so it can be paused,
 *   and says so, but no tile counts it, as no other screen does;
 * - an unfinished job that is not cancelled is never archived, whatever was chosen by hand before;
 * - work finished after a cancel is real work: the choice the cancel made no longer counts.
 */
import { phaseOf as archivePhase } from "@/lib/archive";
import { CANCELLED_STILL_RUNNING, isCancelledJob } from "@/lib/job-status";
import { hasCancelMark } from "@/lib/jobs/cancel-order";
import { type JobState, phaseOf } from "@/lib/jobs/board-filters";

export function boardTabOf(job: JobState, manual: Parameters<typeof archivePhase>[1], months: Parameters<typeof archivePhase>[2], onItNow: boolean): "active" | "done" | "archived" {
  if (isCancelledJob(job)) return onItNow ? "active" : "archived";
  const phase = phaseOf(job);
  if (phase === "active") return "active";
  return archivePhase({ final: true, finalDate: job.inspected_at }, job.cancelled ? undefined : manual, months) === "archived" ? "archived" : phase;
}

/**
 * The ids of the cancelled jobs someone is on now, as one piece of text: it stays equal when the board's minute-by-minute refresh changes nothing about them,
 * so that refresh does not rebuild the list (a rebuilt list scrolls a newly made job into view again, taking an open Filters box off the screen).
 */
export const cancelledStillOn = <T extends JobState & { id: string }>(jobs: readonly T[], onItNow: (job: T) => boolean): string =>
  jobs.filter((job) => isCancelledJob(job) && onItNow(job)).map((job) => job.id).sort().join(" ");

/** The jobs under Open that count as open: not a cancelled one that is only there to be paused (the dashboard leaves it out too). */
export const countsAsOpen = (job: JobState, tab: "active" | "done" | "archived"): boolean => tab === "active" && !isCancelledJob(job);

export const FINISHED_AFTER_CANCEL = "Finished after it was cancelled: the office needs to press Put back";

/** What the row says when a cancel and the work crossed (made with no signal, sent later). Until Put back the customer portal hides the finished job. */
export function cancelNote(job: JobState, onItNow: boolean): string | null {
  if (isCancelledJob(job)) return onItNow ? CANCELLED_STILL_RUNNING : null;
  return hasCancelMark(job) ? FINISHED_AFTER_CANCEL : null;
}
