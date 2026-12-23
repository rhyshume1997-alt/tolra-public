"use client";

/**
 * Inputs: job file lists, related job records, and planned machine chips.
 * Outputs: pure presentation cells shared across Jobs board table, list, and stacked cards.
 * Must not change: `data-testid` attributes (`internal-badge`, `related-links`, `related-to`, `related-from`, `job-machines`).
 */
import { Fragment } from "react";

import { type JobMachineChip, chipBookingSuffix } from "@/lib/job-machine-plan";
import type { WorkshopJob } from "@/lib/jobs/row-to-job";
import { formatHours } from "@/lib/so-machines";

/** File names on the board (drawings or attachments), wrapped in full; the same on the table, list and cards. */
export function FileNames({ names, empty = "", testId }: { names: string[]; empty?: string; testId: string }) {
  return names.length ? <span data-testid={testId} className="block break-words">{names.join(", ")}</span> : empty ? <>{empty}</> : null;
}

/** The "Internal" tag, the same in the list, the table and the cards. */
export function InternalBadge() {
  return <span data-testid="internal-badge" className="inline-flex shrink-0 items-center rounded-none bg-violet-100 px-1.5 py-0.5 font-sans text-[11px] font-semibold text-violet-800 dark:bg-violet-900/40 dark:text-violet-200">Internal</span>;
}

/** The related job (forward) and the jobs related to this one (back), each a link that finds the row on the board. */
export function RelatedJobLinks({
  job,
  jobById,
  relatedFrom,
  onGoToJob,
}: {
  job: WorkshopJob;
  jobById: Map<string, WorkshopJob>;
  relatedFrom: Map<string, WorkshopJob[]>;
  onGoToJob: (id: string) => void;
}) {
  const to = job.related_job_id ? jobById.get(job.related_job_id) : undefined;
  const from = relatedFrom.get(job.id) ?? [];
  if (!to && !from.length) return null;
  const link = (target: WorkshopJob) => (
    <button key={target.id} type="button" className="min-h-12 font-mono font-semibold text-brand underline underline-offset-2 pointer-coarse:px-2" onClick={() => onGoToJob(target.id)}>{target.job_no}</button>
  );
  return (
    <span data-testid="related-links" className="flex flex-wrap items-center gap-x-1 font-sans text-xs font-normal text-slate-600 dark:text-slate-300">
      {to ? <span data-testid="related-to">Related to {link(to)}</span> : null}
      {from.length ? <span data-testid="related-from">Related: {from.map((item, i) => <Fragment key={item.id}>{i ? ", " : ""}{link(item)}</Fragment>)}</span> : null}
    </span>
  );
}

/** "Planned: Mill 6 h, Lathe 2.5 h (booked)": the job's plan in one grey line, the same in the list, the table and the cards. */
export function JobMachineChips({ job, chips }: { job: WorkshopJob; chips?: JobMachineChip[] }) {
  if (!chips?.length) return null;
  return (
    <span className="block font-sans text-xs font-normal text-slate-500 dark:text-slate-400">Planned: <span data-testid="job-machines">
      {chips.map((chip, i) => <span key={chip.machine_id}>{i ? ", " : ""}{chip.name} {formatHours(chip.hours)}{chipBookingSuffix(chip, Boolean(job.finished_at))}</span>)}
    </span></span>
  );
}
