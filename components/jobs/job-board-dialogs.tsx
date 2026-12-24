"use client";

/**
 * Inputs: active dialog targets (bulk finish plan, delivery-note job, discard flag, release machine row, send-to-workshop job) and callbacks.
 * Outputs: modal dialog components for Jobs board operational actions.
 * Must not change: `data-testid="bulk-confirm"`, `bulk-targets`, `bulk-skipped`, release reason 3–500 char validation, and send-to-workshop form fields.
 */
import { ConfirmDialog } from "@/components/confirm-dialog";
import { DespatchFromOrder } from "@/components/despatch-from-order";
import { JobDeliveryNoteForm } from "@/components/job-delivery-note-form";
import { FinishConfirm } from "@/components/jobs/outsourced-jobs";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { fmtDateTime } from "@/lib/dates";
import { type BulkKind, type planBulk, summariseJobNumbers } from "@/lib/job-actions";
import { showJobDate } from "@/lib/jobs/board-filters";
import type { WorkshopJob } from "@/lib/jobs/row-to-job";
import type { BenchState, InUseRow } from "@/lib/machine-runs";
import { cn } from "@/lib/utils";

export function BulkFinishConfirmDialog({
  bulkKind,
  bulkPlan,
  selectedCount,
  visibleIds,
  saving,
  onCancel,
  onConfirm,
}: {
  bulkKind: BulkKind | null;
  bulkPlan: ReturnType<typeof planBulk> | null;
  selectedCount: number;
  visibleIds: Set<string>;
  saving: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <FinishConfirm
      jobIds={bulkPlan?.targets.map(({ job }) => job.id) ?? []}
      open={Boolean(bulkKind && bulkPlan)}
      title={bulkPlan && bulkKind ? (bulkPlan.targets.length ? `Finish ${bulkPlan.targets.length} selected job${bulkPlan.targets.length === 1 ? "" : "s"}?` : "No selected job can be finished") : "Bulk action"}
      description={bulkPlan && bulkKind ? (
        <div className="space-y-3 text-sm" data-testid="bulk-confirm">
          {bulkPlan.targets.length ? (
            <p data-testid="bulk-targets"><span className="font-semibold">Will be finished ({bulkPlan.targets.length}):</span> <span className="font-mono">{summariseJobNumbers(bulkPlan.targets.map(({ job }) => job.job_no))}</span></p>
          ) : <p>Every selected job is already finished, cancelled, or in rework.</p>}
          {bulkPlan.skipped.length ? (
            <p data-testid="bulk-skipped"><span className="font-semibold">Left as they are ({bulkPlan.skipped.length}):</span> <span className="font-mono">{summariseJobNumbers(bulkPlan.skipped.map(({ job }) => job.job_no))}</span>. Recorded start and finish times are never replaced.</p>
          ) : null}
          {bulkPlan.targets.some(({ job }) => !visibleIds.has(job.id)) ? <p>{bulkPlan.targets.filter(({ job }) => !visibleIds.has(job.id)).length} of these are selected but not shown by the current filters.</p> : null}
          <p className="text-slate-500">Only the {selectedCount} selected job{selectedCount === 1 ? "" : "s"} are affected, not every filtered job.</p>
        </div>
      ) : ""}
      confirmLabel={bulkPlan && bulkKind ? `Finish ${bulkPlan.targets.length} job${bulkPlan.targets.length === 1 ? "" : "s"}` : "Confirm"}
      confirmDisabled={!bulkPlan?.targets.length}
      busy={saving}
      onCancel={onCancel}
      onConfirm={onConfirm}
    />
  );
}

export function JobDeliveryNoteDialog({
  job,
  onClose,
}: {
  job: WorkshopJob | null;
  onClose: () => void;
}) {
  return (
    <Dialog open={Boolean(job)} onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Delivery note - {job?.job_no}</DialogTitle>
          <DialogDescription>
            {job?.from_sales_order
              ? <>Made from this job&apos;s sales order for {job?.customer}, with the quantity despatched on each line.</>
              : <>This job has no sales order: list what is going out. The note is linked to this job and to {job?.customer}&apos;s customer record.</>}
          </DialogDescription>
        </DialogHeader>
        {job?.from_sales_order ? <DespatchFromOrder key={job.id} source="job" presetId={job.id} onCreated={onClose} /> : null}
        {job && !job.from_sales_order ? <JobDeliveryNoteForm key={job.id} job={job} onCreated={onClose} /> : null}
      </DialogContent>
    </Dialog>
  );
}

export function DiscardWorksheetDialog({
  open,
  onOpenChange,
  onDiscard,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDiscard: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Discard unsaved worksheet changes?</DialogTitle>
          <DialogDescription>You have changed this worksheet since it was last saved. Closing now loses those changes.</DialogDescription>
        </DialogHeader>
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)}>Keep editing</Button>
          <Button variant="destructive" onClick={onDiscard}>Discard changes</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function ReleaseMachineDialog({
  row,
  reason,
  saving,
  onReasonChange,
  onCancel,
  onConfirm,
}: {
  row: InUseRow | null;
  reason: string;
  saving: boolean;
  onReasonChange: (value: string) => void;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <ConfirmDialog
      open={Boolean(row)}
      title={row ? `Release ${row.machine_name}?` : "Release machine"}
      description={row ? (
        <div className="space-y-2 text-sm">
          <p>{row.job_no} is recorded as using it{row.operator_name ? ` (${row.operator_name})` : ""} since {fmtDateTime(row.started_at)}. Releasing ends that run now; the time until now counts as run time. Say why (recorded).</p>
          <Textarea aria-label="Why?" placeholder="Why? (3 to 500 characters, recorded)" maxLength={500} value={reason} onChange={(event) => onReasonChange(event.target.value)} />
        </div>
      ) : ""}
      confirmLabel="Release machine"
      confirmDisabled={reason.trim().length < 3}
      destructive
      busy={saving}
      onCancel={onCancel}
      onConfirm={onConfirm}
    />
  );
}

export function SendJobToWorkshopDialog({
  job,
  defaultEmail,
  saving,
  onClose,
  onSubmit,
}: {
  job: WorkshopJob | null;
  defaultEmail: string;
  saving: boolean;
  onClose: () => void;
  onSubmit: (job: WorkshopJob, formData: FormData) => Promise<void>;
}) {
  return (
    <Dialog open={Boolean(job)} onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Send {job?.job_no} to Workshop</DialogTitle>
          <DialogDescription>Email the job sheet to the workshop team.</DialogDescription>
        </DialogHeader>
        {job ? (
          <form action={(formData) => onSubmit(job, formData)} className="space-y-3">
            <Input name="email" type="email" required placeholder="Workshop email" defaultValue={defaultEmail} />
            <Input name="subject" defaultValue={`JOB SHEET - ${job.job_no} - ${job.customer}`} />
            <Textarea name="body" defaultValue={`${job.job_no}\n${job.customer}\n${job.description}\nDue: ${showJobDate(job.due_date)}`} />
            <Button className="bg-brand text-brand-ink" disabled={saving}>{saving ? "Sending..." : "Send"}</Button>
          </form>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

/** On an unfinished job's worksheet: it is paused or running on the bench. Nothing for a job that is not on the bench. */
export function WorksheetBenchNote({ state }: { state: BenchState }) {
  if (state !== "paused" && state !== "running") return null;
  const paused = state === "paused";
  return (
    <p data-testid="worksheet-bench" className="text-sm"><span className={cn("rounded-none px-1.5 py-0.5 text-xs font-semibold uppercase tracking-wide", paused ? "bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-100" : "bg-emerald-100 text-emerald-900 dark:bg-emerald-900/40 dark:text-emerald-100")}>{paused ? "Paused" : "Running"}</span> <span className="text-slate-600 dark:text-slate-300">{paused ? "Start on the board resumes it." : "On the bench (no machine)."}</span></p>
  );
}
