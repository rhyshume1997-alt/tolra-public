"use client";

/**
 * BOUNDARY (module 2, Job Board bulk action): "Archive selected" / "Restore selected" (components/archive-selected.tsx) for jobs.
 * Inputs: the ticked jobs that are on the board now, whether each is archived, useArchive("jobs"), and the page's busy flag.
 * Outputs: the shared control with the jobs it may act on, and the ids the database confirmed.
 * Must not change:
 * - only a job whose own Archive / Unarchive button is offered (it has passed inspection) is archived or restored; the others are left out
 *   and the control says so;
 * - always mounted, also with nothing ticked, so a run keeps its dialog. On a phone it takes no room until a ticked job can be archived or
 *   restored (the selection bar there is two rows).
 */
import { ArchiveSelected, type ArchiveSelectedRecord } from "@/components/archive-selected";
import { ageArchives, type useArchive } from "@/lib/archive";
import { jobStatusOf } from "@/lib/job-flow";
import type { WorkshopJob } from "@/lib/jobs/row-to-job";
import { cn } from "@/lib/utils";

type JobArchive = Pick<ReturnType<typeof useArchive>, "canManage" | "manual" | "months" | "setMany" | "fresh">;

/** The size the phone selection bar gives its own buttons (lib/jobs/board-filters SELECTION_BAR_PHONE), which these are one level too deep for. */
const PHONE_BUTTON = "max-sm:h-auto max-sm:px-2 max-sm:py-1 max-sm:leading-tight max-sm:whitespace-normal max-sm:pointer-coarse:h-auto max-sm:pointer-coarse:px-2";

/** The Archive button's own rule on the board's rows and cards. A job with a cancelled mark has Put back instead. */
export const canArchiveJob = (job: Pick<WorkshopJob, "inspected_at" | "cancelled">) => Boolean(job.inspected_at) && !job.cancelled;

/** Said when ticked jobs are left out; undefined when none are. */
export function leftOutJobsNote(count: number): string | undefined {
  if (!count) return undefined;
  return count === 1 ? "1 ticked job hasn't passed inspection, so it can't be archived or restored." : `${count} ticked jobs haven't passed inspection, so they can't be archived or restored.`;
}

export function jobArchiveRecords(jobs: readonly WorkshopJob[], archive: Pick<JobArchive, "manual" | "months">, isArchived: (job: WorkshopJob) => boolean): ArchiveSelectedRecord[] {
  return jobs.filter(canArchiveJob).map((job) => ({
    id: job.id,
    label: job.job_no,
    phase: isArchived(job) ? "archived" : "done",
    manual: archive.manual.get(job.id),
    ageArchived: ageArchives({ final: jobStatusOf(job) === "complete", finalDate: job.inspected_at }, archive.months),
  }));
}

export function ArchiveSelectedJobs({ jobs, archive, isArchived, disabled, onConfirmed, buttonClassName }: {
  /** Ticked and in the current filtered list. */
  jobs: readonly WorkshopJob[];
  archive: JobArchive;
  isArchived: (job: WorkshopJob) => boolean;
  disabled: boolean;
  onConfirmed: (ids: string[]) => void;
  buttonClassName?: string;
}) {
  const records = jobArchiveRecords(jobs, archive, isArchived);
  return (
    <span data-testid="archive-selected-jobs" className={records.length ? "contents" : "hidden sm:contents"}>
      <ArchiveSelected
        records={records}
        noun={{ one: "job", many: "jobs" }}
        canManage={archive.canManage}
        setMany={archive.setMany}
        fresh={archive.fresh}
        disabled={disabled}
        onConfirmed={onConfirmed}
        leftOutNote={leftOutJobsNote(jobs.length - records.length)}
        buttonClassName={cn(buttonClassName, PHONE_BUTTON)}
      />
    </span>
  );
}
