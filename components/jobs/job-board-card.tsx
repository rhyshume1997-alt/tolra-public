"use client";

/**
 * Inputs: a WorkshopJob, visibility flags, rendered slot elements (badges, machine/operator cells, play/release/archive controls), and action callbacks.
 * Outputs: the stacked Job Board card rendered on phones and in Cards view.
 * Must not change: `data-testid="job-card"`, caption labels, touch target classes, or button order/visibility.
 */
import Link from "next/link";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { Cog, RotateCcw, ShieldCheck, Truck, Wrench } from "lucide-react";

import { DeliveryNotesFor } from "@/components/delivery-notes-for";
import { FileNames, InternalBadge } from "@/components/jobs/job-board-cells";
import { SelectBox } from "@/components/ui/select-box";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { fmtDateTime } from "@/lib/dates";
import { canListDeliveryNotes } from "@/lib/delivery-notes-for";
import { type BoardFiles, boardDescription, jobBoardFiles } from "@/lib/job-board-files";
import { stageLabel } from "@/lib/job-flow";
import { DUE_LABEL, inRework, showJobDate } from "@/lib/jobs/board-filters";
import type { WorkshopJob } from "@/lib/jobs/row-to-job";
import { cn } from "@/lib/utils";

export type JobBoardCardProps = {
  job: WorkshopJob;
  activeRole: Parameters<typeof canListDeliveryNotes>[0];
  highlighted: boolean;
  highlightClassName: string;
  selected: boolean;
  saving: boolean;
  isViewer: boolean;
  inspectOffered: boolean;
  canSend: boolean;
  canManageArchive: boolean;
  canReopen: boolean;
  hasRework: boolean;
  offerDeliveryNote: boolean;
  finish: { shown: boolean; enabled: boolean; reason: string };
  boxTouch: string;
  primaryTouch: string;
  rowTouch: string;
  filesByJob: Map<string, BoardFiles> | null;
  fieldOn: (key: string) => boolean;
  inspectionNote: string;
  partsLine: string | null;
  reworkNote: string | null;
  statusBadges: ReactNode;
  machineCell: ReactNode;
  operatorCell: ReactNode;
  relatedLinks: ReactNode;
  playButton: ReactNode;
  releaseButton: ReactNode;
  archiveButton: ReactNode;
  onToggleSelected: (id: string) => void;
  onAskFinish: (id: string) => void;
  onInspect: (job: WorkshopJob) => void;
  onReopen: (job: WorkshopJob) => void;
  onRework: (job: WorkshopJob) => void;
  onWorksheet: (job: WorkshopJob) => void;
  onMachines: (job: WorkshopJob) => void;
  onDeliveryNote: (job: WorkshopJob) => void;
  onSend: (job: WorkshopJob) => void;
};

/** Stacked card for one job: phones always, and the Cards view on larger screens. */
export function JobBoardCard({
  job,
  activeRole,
  highlighted,
  highlightClassName,
  selected,
  saving,
  isViewer,
  inspectOffered,
  canSend,
  canManageArchive,
  canReopen,
  hasRework,
  offerDeliveryNote,
  finish,
  boxTouch,
  primaryTouch,
  rowTouch,
  filesByJob,
  fieldOn,
  inspectionNote,
  partsLine,
  reworkNote,
  statusBadges,
  machineCell,
  operatorCell,
  relatedLinks,
  playButton,
  releaseButton,
  archiveButton,
  onToggleSelected,
  onAskFinish,
  onInspect,
  onReopen,
  onRework,
  onWorksheet,
  onMachines,
  onDeliveryNote,
  onSend,
}: JobBoardCardProps) {
  return (
    <Card key={job.id} data-testid="job-card" data-job-no={job.job_no} data-job-id={job.id} data-highlighted={highlighted ? "true" : undefined} className={highlightClassName}>
      <CardContent className="space-y-3 p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1">
            <SelectBox boxClassName={boxTouch} aria-label={`Select ${job.job_no}`} checked={selected} onChange={() => onToggleSelected(job.id)} />
            <p className="min-w-0 font-mono font-semibold break-all">{job.job_no}</p>
          </div>
          {statusBadges}
        </div>
        {/* Captions: a stacked card has no table header to say which value is which. */}
        <dl className="grid grid-cols-2 gap-x-3 gap-y-2 text-sm">
          {fieldOn("customer") ? <div className="col-span-2 min-w-0"><dt className="label-mono field-caption">Customer</dt><dd className="flex flex-wrap items-center gap-2 break-words">{job.customer}{job.is_internal ? <InternalBadge /> : null}</dd></div> : null}
          {fieldOn("description") ? <div className="col-span-2 min-w-0"><dt className="label-mono field-caption">Description</dt><dd className="break-words text-slate-600">{boardDescription(job.description, job.specification)}</dd></div> : null}
          {fieldOn("specification") ? <div className="col-span-2 min-w-0"><dt className="label-mono field-caption">Specification</dt><dd className="break-words text-xs text-slate-600">{job.specification || "None recorded"}</dd></div> : null}
          {fieldOn("drawings") ? <div className="col-span-2 min-w-0"><dt className="label-mono field-caption">Drawings</dt><dd className="break-words text-xs text-brand"><FileNames names={jobBoardFiles(job, filesByJob).drawings} empty="None" testId="job-drawings" /></dd></div> : null}
          {fieldOn("attachments") ? <div className="col-span-2 min-w-0"><dt className="label-mono field-caption">Attachments</dt><dd className="break-words text-xs text-slate-600"><FileNames names={jobBoardFiles(job, filesByJob).attachments} empty="None" testId="job-attachments" /></dd></div> : null}
          {fieldOn("stage") ? <div className="col-span-2 min-w-0"><dt className="label-mono field-caption">Stage</dt><dd className="break-words">{stageLabel(job.stage)}</dd></div> : null}
          {fieldOn("machine") ? <div className="col-span-2 min-w-0"><dt className="label-mono field-caption">Machine</dt><dd className="break-words">{machineCell}</dd></div> : null}
          {fieldOn("operator") ? <div className="col-span-2 min-w-0"><dt className="label-mono field-caption">Operator</dt><dd className="break-words">{operatorCell}</dd></div> : null}
          {fieldOn("due") ? <div className="col-span-2 min-w-0"><dt className="label-mono field-caption">Due</dt><dd className="break-words">{showJobDate(job.due_date) || DUE_LABEL.no_due_date}</dd></div> : null}
          {fieldOn("started") ? <div className="min-w-0"><dt className="label-mono field-caption">Started</dt><dd className="break-words text-xs">{job.started_at ? fmtDateTime(job.started_at) : "Not started"}</dd></div> : null}
          {fieldOn("finished") ? <div className="min-w-0"><dt className="label-mono field-caption">Finished</dt><dd className="break-words text-xs">{job.finished_at ? fmtDateTime(job.finished_at) : "Not finished"}</dd></div> : null}
          {fieldOn("inspection") ? <div className="col-span-2 min-w-0"><dt className="label-mono field-caption">Inspection</dt><dd className="break-words text-xs">{job.finished_at ? inspectionNote : "Not finished"}</dd></div> : null}
          {partsLine ? <div className="col-span-2 min-w-0"><dt className="label-mono field-caption">Parts logged</dt><dd className="break-words text-xs font-semibold tabular-nums" data-testid="job-parts">{partsLine}</dd></div> : null}
          {reworkNote ? <div className="col-span-2 min-w-0"><dt className="label-mono field-caption">Rework</dt><dd className="break-words text-xs">{reworkNote}</dd></div> : null}
        </dl>
        {relatedLinks}
        {canListDeliveryNotes(activeRole) ? <DeliveryNotesFor query={{ jobId: job.id, jobNo: job.job_no }} /> : null}
        <div className="flex flex-wrap gap-2">
          {playButton}
          {finish.shown ? <Button variant="finish" className={cn(primaryTouch, saving || !finish.enabled ? "opacity-50" : "")} aria-disabled={saving || !finish.enabled || undefined} title={finish.reason || "Finish"} onClick={() => (!finish.enabled ? toast.info(`${job.job_no}: ${finish.reason}`) : onAskFinish(job.id))}>{job.finished_at ? "Finished" : "Finish"}</Button> : null}
          {isViewer || !inspectOffered || !job.finished_at || job.inspected_at || (inRework(job) && activeRole !== "admin") ? null : <Button variant="outline" className={rowTouch} disabled={saving} onClick={() => onInspect(job)}><ShieldCheck className="size-4 text-orange-600 dark:text-orange-400" /> Inspected</Button>}
          {canReopen ? <Button variant="outline" className={rowTouch} disabled={saving} onClick={() => onReopen(job)}><RotateCcw className="size-4" /> Reopen</Button> : null}
          {releaseButton}
          {hasRework ? <Button variant="outline" className={rowTouch} onClick={() => onRework(job)}><Wrench className="size-4" /> Rework</Button> : null}
          <Button variant="outline" className={rowTouch} onClick={() => onWorksheet(job)}>Worksheet</Button>
          {isViewer ? null : <Button variant="outline" className={rowTouch} aria-label={`Machines for ${job.job_no}`} onClick={() => onMachines(job)}><Cog className="size-4" /> Machines</Button>}
          <Button asChild variant="outline" className={rowTouch}><Link href={`/jobs/${job.id}/print`}>Print</Link></Button>
          {offerDeliveryNote ? <Button variant="outline" className={rowTouch} onClick={() => onDeliveryNote(job)}><Truck className="size-4" /> Delivery note</Button> : null}
          {canSend ? <Button onClick={() => onSend(job)} disabled={saving} className={cn("bg-brand text-brand-ink", rowTouch)}>Send</Button> : null}
          {canManageArchive && job.inspected_at ? archiveButton : null}
        </div>
      </CardContent>
    </Card>
  );
}
