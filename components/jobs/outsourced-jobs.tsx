"use client";

/**
 * Outsourced jobs on the Job Board (Jobs, module 2; proposal p177): the status chip, the "No machine yet" flag, the row buttons (Mark as
 * outsourced, Send out, Back in) and the panel with overdue jobs and "is it back in?" prompts. Everything is behind the company switch
 * outsourced-jobs:on (OFF by default): with it off, or before the database update is applied, every piece here renders nothing.
 *
 * Inputs: the context from useOutsourcedJobs (lib/jobs/use-outsourced-jobs.ts) and the job a piece is drawn for. Outputs: markup, and calls to
 * the guarded changes in that hook. The page file only mounts these (an import, the provider, the chip, the buttons, the panel).
 * Must not change: the three labels and colours (lib/jobs/outsourced-state.ts), the button words, "a prompt never moves a job by itself", and
 * that no piece shows anything for a role that cannot act except the status itself.
 */
import { useState, type ComponentProps, type ReactNode } from "react";
import { toast } from "sonner";

import { dialogOnDemand, useWarm } from "@/components/ui/on-demand";
import type { BackInDialog as BackIn, DialogJob, RemoveBookingDialog as RemoveBooking, SendOutDialog as SendOut, UndoDialog as Undo } from "@/components/jobs/outsourced-dialogs";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { useMaybeUser } from "@/lib/use-user";
import { actionOffered, canUndo, daysOverdue, dueBackText, nextAction, OUTSOURCED_BUTTONS, OUTSOURCED_UNDO_LABEL, outsourcedChip } from "@/lib/jobs/outsourced-state";
import { loadRemovableBookings, type JobBooking } from "@/lib/jobs/outsourced-store";
import { OutsourcedJobsContext, useOutsourced, type OutsourcedJobsValue } from "@/lib/jobs/use-outsourced-jobs";
import { supabase } from "@/lib/supabase";

export { useOutsourcedJobs } from "@/lib/jobs/use-outsourced-jobs";

// Outsourcing needs a connection, and most companies have it off: the dialogs' code is fetched in a quiet moment on a board that offers the
// buttons (OutsourcedProvider), or else when one is first opened.
const dialogs = () => import("@/components/jobs/outsourced-dialogs");
const isFor = ({ job }: { job: DialogJob | null }) => job !== null;
const SendOutDialog = dialogOnDemand<ComponentProps<typeof SendOut>>(() => dialogs().then((module) => module.SendOutDialog), isFor);
const BackInDialog = dialogOnDemand<ComponentProps<typeof BackIn>>(() => dialogs().then((module) => module.BackInDialog), isFor);
const RemoveBookingDialog = dialogOnDemand<ComponentProps<typeof RemoveBooking>>(() => dialogs().then((module) => module.RemoveBookingDialog), isFor);
const UndoDialog = dialogOnDemand<ComponentProps<typeof Undo>>(() => dialogs().then((module) => module.UndoDialog), isFor);
const DIALOGS = [SendOutDialog, BackInDialog, RemoveBookingDialog, UndoDialog];

/** Mounts the value the board got from useOutsourcedJobs for everything below it, and has the dialogs' code ready for the first tap. */
export function OutsourcedProvider({ value, children }: { value: OutsourcedJobsValue; children: ReactNode }) {
  useWarm(value.availability === "ready" && (value.canManage || value.canReceive), DIALOGS);
  return <OutsourcedJobsContext.Provider value={value}>{children}</OutsourcedJobsContext.Provider>;
}

/**
 * A job's status badges: the board's own status badge (passed as children) unless the job is To be sent or In progress at the supplier, in which
 * case the outsourced chip stands in for it; then the Overdue badge and the small "No machine yet" flag where they apply.
 */
export function OutsourcedStatus({ jobId, className, children }: { jobId: string | undefined; className?: string; children: ReactNode }) {
  const out = useOutsourced();
  if (out.availability !== "ready" || !jobId) return <>{children}</>;
  const record = out.record(jobId);
  const chip = record ? outsourcedChip(record, { today: out.today }) : null;
  return (
    <>
      {chip && out.replacesStatus(jobId) ? null : children}
      {chip ? <StatusBadge data-testid="outsourced-chip" data-outsourced-state={chip.state} status={chip.badge.status} label={chip.text} className={className} /> : null}
      {chip?.overdue ? <StatusBadge data-testid="outsourced-overdue" status="overdue" label="Overdue" className={className} /> : null}
      {out.noMachine(jobId) ? <StatusBadge data-testid="no-machine-flag" status={null} label="No machine yet" unmapped={{ variant: "outline" }} className={className} /> : null}
    </>
  );
}

/**
 * The Finish confirmation (single and bulk) with the outsourced warning: the board's own ConfirmDialog, unchanged, unless one of `jobIds` is still
 * out at a supplier (Outsourced (In progress)): then it asks "This job is still out at [company]. Finish anyway?" and the confirm button reads
 * Finish anyway. Cancel and confirm do exactly what they did before: nothing is blocked and finishing proceeds as today.
 */
export function FinishConfirm({ jobIds, ...props }: ComponentProps<typeof ConfirmDialog> & { jobIds: readonly string[] }) {
  const note = useOutsourced().finishNote(jobIds);
  if (!note) return <ConfirmDialog {...props} />;
  return (
    <ConfirmDialog {...props} confirmLabel="Finish anyway"
      description={<>{props.description}<p role="alert" data-testid="outsourced-finish-warning" className="text-sm font-medium text-amber-900 dark:text-amber-200">{note}</p></>} />
  );
}

type RowJob = { id: string; job_no: string; finished_at?: string | null; cancelled?: boolean };

/**
 * The one button the job's state offers next: Mark as outsourced, Send out (admin and office) or Back in (admin, office and workshop); plus a small
 * Undo beside it while the job is To be sent (admin and office). Nothing for anyone else, or for a job the move does not apply to.
 */
export function OutsourcedControls({ job }: { job: RowJob }) {
  const out = useOutsourced();
  const activeRole = useMaybeUser()?.activeRole;
  const [sendFor, setSendFor] = useState<DialogJob | null>(null);
  const [backFor, setBackFor] = useState<DialogJob | null>(null);
  const [removeFor, setRemoveFor] = useState<DialogJob | null>(null);
  const [undoFor, setUndoFor] = useState<DialogJob | null>(null);
  const [bookings, setBookings] = useState<JobBooking[]>([]);
  const [busy, setBusy] = useState(false);
  const state = out.record(job.id)?.state;
  const action = nextAction(state);
  const may = action === "back_in" ? out.canReceive : out.canManage;
  const shown = out.availability === "ready" && may && action && actionOffered(action, state, job);
  const undoShown = out.availability === "ready" && out.canManage && canUndo(state);

  async function mark() {
    if (busy) return;
    setBusy(true);
    const done = await out.mark(job.id);
    if (!done.ok) { setBusy(false); return void toast.error(done.message); }
    toast.success(`${job.job_no} marked as outsourced.`);
    // An outsourced job needs no machine: offer (never force) taking its booking off the schedule. A failed look is said, not guessed at.
    const found = supabase ? await loadRemovableBookings(supabase, job.id) : null;
    setBusy(false);
    if (found?.status === "ready" && found.value.length) { setBookings(found.value); setRemoveFor({ id: job.id, job_no: job.job_no }); }
    else if (found?.status === "error") toast.info("Couldn't check the schedule for a booking. Check the Machines button if this job was booked.");
  }

  if (out.availability === "off") return null;
  const opened = (
    <>
      <SendOutDialog job={sendFor} role={activeRole} onClose={() => setSendFor(null)} />
      <BackInDialog job={backFor} onClose={() => setBackFor(null)} />
      <RemoveBookingDialog job={removeFor} bookings={bookings} onClose={() => setRemoveFor(null)} />
      <UndoDialog job={undoFor} onClose={() => setUndoFor(null)} />
    </>
  );
  if (!shown) return opened;
  const label = OUTSOURCED_BUTTONS[action];
  return (
    <>
      <Button size="sm" variant="outline" className="min-h-12 px-3" data-testid={`outsourced-${action}`} aria-label={`${label}: ${job.job_no}`} disabled={busy}
        onClick={() => { if (action === "mark") void mark(); else if (action === "send_out") setSendFor({ id: job.id, job_no: job.job_no }); else setBackFor({ id: job.id, job_no: job.job_no }); }}>
        <span aria-hidden>{label}</span>
      </Button>
      {undoShown ? (
        <Button size="sm" variant="ghost" className="min-h-12 px-3" data-testid="outsourced-undo" aria-label={`${OUTSOURCED_UNDO_LABEL} outsourcing: ${job.job_no}`} disabled={busy}
          onClick={() => setUndoFor({ id: job.id, job_no: job.job_no })}>
          <span aria-hidden>{OUTSOURCED_UNDO_LABEL}</span>
        </Button>
      ) : null}
      {opened}
    </>
  );
}

/**
 * Overdue outsourced jobs, "is it back in?" prompts from received purchase orders, and the read error with Retry. Nothing when there is nothing to say.
 * `part`: the board holds only its newest jobs yet. Both lists name jobs of the board, so neither is drawn until every job is in.
 */
export function OutsourcedPanel({ part = false }: { part?: boolean }) {
  const out = useOutsourced();
  const [backFor, setBackFor] = useState<DialogJob | null>(null);
  if (out.availability === "error") {
    return (
      <Card><CardContent className="flex flex-wrap items-center justify-between gap-3 p-4" data-testid="outsourced-error">
        <p role="alert" className="text-sm text-red-700">{out.error}</p>
        <Button variant="outline" className="min-h-12" onClick={out.reload}>Retry</Button>
      </CardContent></Card>
    );
  }
  if (part || out.availability !== "ready" || (!out.overdue.length && !out.prompts.length && !out.promptsError)) return null;
  return (
    <Card data-testid="outsourced-panel">
      <CardContent className="grid gap-4 p-4">
        {out.overdue.length ? (
          <section aria-labelledby="outsourced-overdue-heading" data-testid="outsourced-overdue-list" className="grid gap-2">
            <h2 id="outsourced-overdue-heading" className="text-sm font-semibold">Outsourced jobs past their due-back date</h2>
            <ul className="grid gap-2">
              {out.overdue.map(({ record, jobNo }) => (
                <li key={record.jobId} data-job-id={record.jobId} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                  <span className="min-w-0 break-words">
                    <strong className="font-mono font-semibold">{jobNo}</strong>
                    {` ${record.supplierName ?? "Supplier"}, due back ${dueBackText(record.dueBack)} (${daysOverdue(record.dueBack ?? "", out.today)} ${daysOverdue(record.dueBack ?? "", out.today) === 1 ? "day" : "days"} late)`}
                  </span>
                  {out.canReceive ? <Button size="sm" variant="outline" className="min-h-12 px-3" aria-label={`${OUTSOURCED_BUTTONS.back_in}: ${jobNo}`} onClick={() => setBackFor({ id: record.jobId, job_no: jobNo })}>{OUTSOURCED_BUTTONS.back_in}</Button> : null}
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        {out.prompts.length ? (
          <section aria-labelledby="outsourced-prompt-heading" data-testid="outsourced-po-prompts" className="grid gap-2">
            <h2 id="outsourced-prompt-heading" className="text-sm font-semibold">Purchase order received: is the job back in?</h2>
            <ul className="grid gap-2">
              {out.prompts.map((prompt) => (
                <li key={prompt.jobId} data-job-id={prompt.jobId} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                  <span className="min-w-0 break-words">{`${prompt.poLabel} from ${prompt.supplier} was received. Is `}<strong className="font-mono font-semibold">{prompt.jobNo}</strong>{" back in?"}</span>
                  {out.canReceive ? <Button size="sm" variant="outline" className="min-h-12 px-3" aria-label={`${OUTSOURCED_BUTTONS.back_in}: ${prompt.jobNo}`} onClick={() => setBackFor({ id: prompt.jobId, job_no: prompt.jobNo })}>{OUTSOURCED_BUTTONS.back_in}</Button> : null}
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        {out.promptsError ? <p role="status" data-testid="outsourced-po-error" className="flex flex-wrap items-center gap-2 text-sm text-slate-600 dark:text-slate-300">{out.promptsError}<Button size="sm" variant="outline" className="min-h-12" onClick={out.reload}>Retry</Button></p> : null}
        <BackInDialog job={backFor} onClose={() => setBackFor(null)} />
      </CardContent>
    </Card>
  );
}
