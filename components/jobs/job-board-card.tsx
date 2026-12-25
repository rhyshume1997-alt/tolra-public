"use client";

/**
 * Inputs: a WorkshopJob, visibility flags, rendered slot elements (badges, machine/operator cells, play/release/archive controls), and action callbacks.
 * Which buttons wait while a change is being saved comes from board-now.
 * Outputs: the stacked Job Board card rendered on phones and in Cards view.
 * Must not change: `data-testid="job-card"`, caption labels, touch target classes, or button order/visibility.
 */
import Link from "next/link";
import type { ChangeEvent, ReactNode } from "react";
import { toast } from "sonner";
import { Cog, RotateCcw, ShieldCheck, Truck, Wrench } from "lucide-react";

import { DeliveryNotesFor } from "@/components/delivery-notes-for";
import { SelectBox } from "@/components/ui/select-box";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { canListDeliveryNotes } from "@/lib/delivery-notes-for";
import { WhileSaving } from "@/components/jobs/board-now";
import { canArchiveJob } from "@/components/jobs/archive-selected-jobs";
import { isCancelledJob } from "@/lib/job-status";
import { inRework } from "@/lib/jobs/board-filters";
import { pressJob } from "@/lib/jobs/job-press";
import type { WorkshopJob } from "@/lib/jobs/row-to-job";
import { cn } from "@/lib/utils";

export type JobBoardCardProps = {
  job: WorkshopJob;
  activeRole: Parameters<typeof canListDeliveryNotes>[0];
  highlighted: boolean;
  highlightClassName: string;
  selected: boolean;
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
  statusBadges: ReactNode;
  relatedLinks: ReactNode;
  playButton: ReactNode;
  releaseButton: ReactNode;
  archiveButton: ReactNode;
  /** Cancel order / Cancel job, or Put back (components/jobs/cancel-order-button); last in the row. */
  cancelButton?: ReactNode;
  children: ReactNode;
  /** The tick box's own event goes with it: a Shift-click ticks a range. */
  onToggleSelected: (id: string, event: ChangeEvent<HTMLInputElement>) => void;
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
  statusBadges,
  relatedLinks,
  playButton,
  releaseButton,
  archiveButton,
  cancelButton,
  children,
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
            <SelectBox boxClassName={boxTouch} aria-label={`Select ${job.job_no}`} checked={selected} onChange={(event) => onToggleSelected(job.id, event)} />
            <p className="min-w-0 font-mono font-semibold break-all">{job.job_no}</p>
          </div>
          {statusBadges}
        </div>
        {children}
        {relatedLinks}
        {canListDeliveryNotes(activeRole) ? <DeliveryNotesFor query={{ jobId: job.id, jobNo: job.job_no }} /> : null}
        <div className="flex flex-wrap gap-2">
          {playButton}
          {finish.shown ? <WhileSaving>{(saving) => <Button variant="finish" className={cn(primaryTouch, saving || !finish.enabled ? "opacity-50" : "")} aria-disabled={saving || !finish.enabled || undefined} title={finish.reason || "Finish"} onClick={() => (!finish.enabled ? toast.info(`${job.job_no}: ${finish.reason}`) : onAskFinish(job.id))}>{job.finished_at ? "Finished" : "Finish"}</Button>}</WhileSaving> : null}
          {isViewer || !inspectOffered || !job.finished_at || job.inspected_at || (inRework(job) && activeRole !== "admin") ? null : <WhileSaving>{(saving) => <Button variant="outline" className={rowTouch} disabled={saving} onClick={() => onInspect(job)}><ShieldCheck className="size-4 text-orange-600 dark:text-orange-400" /> Inspected</Button>}</WhileSaving>}
          {canReopen ? <WhileSaving>{(saving) => <Button variant="outline" className={rowTouch} disabled={saving} onClick={() => onReopen(job)}><RotateCcw className="size-4" /> Reopen</Button>}</WhileSaving> : null}
          {releaseButton}
          {hasRework ? <Button variant="outline" className={rowTouch} onClick={() => onRework(job)}><Wrench className="size-4" /> Rework</Button> : null}
          <Button variant="outline" className={rowTouch} onPointerDown={() => pressJob(job.id)} onClick={() => onWorksheet(job)}>Worksheet</Button>
          {isViewer || isCancelledJob(job) ? null : <Button variant="outline" className={rowTouch} aria-label={`Machines for ${job.job_no}`} onClick={() => onMachines(job)}><Cog className="size-4" /> Machines</Button>}
          <Button asChild variant="outline" className={rowTouch}><Link href={`/jobs/${job.id}/print`} prefetch={false}>Print</Link></Button>
          {offerDeliveryNote ? <Button variant="outline" className={rowTouch} onClick={() => onDeliveryNote(job)}><Truck className="size-4" /> Delivery note</Button> : null}
          {canSend && !isCancelledJob(job) ? <WhileSaving>{(saving) => <Button onClick={() => onSend(job)} disabled={saving} className={cn("bg-brand text-brand-ink", rowTouch)}>Send</Button>}</WhileSaving> : null}
          {canManageArchive && canArchiveJob(job) ? archiveButton : null}
          {cancelButton}
        </div>
      </CardContent>
    </Card>
  );
}
