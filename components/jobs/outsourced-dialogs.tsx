"use client";

/**
 * The three small dialogs of outsourced jobs (Jobs, module 2; proposal p177): Send out (supplier and optional due-back date), Back in (a
 * confirmation), Undo (a confirmation), and the offer to take a job's machine booking off the schedule when it is marked as outsourced. Same dialog pattern as the
 * other Job Board dialogs (components/ui/dialog, components/confirm-dialog).
 *
 * Inputs: the job, the role and callbacks. Outputs: calls the changes in lib/jobs/use-outsourced-jobs (Send out, Back in) and the existing
 * schedule function deleteBooking (lib/machine-schedule.ts, called, never edited); nothing here writes a table.
 * Must not change: the button words (Send out, Back in, Remove booking, Keep booking), "never forced": the booking is only removed when the
 * person presses Remove booking.
 */
import { useEffect, useState } from "react";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/confirm-dialog";
import { SupplierPicker } from "@/components/jobs/supplier-picker";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { OUTSOURCED_BUTTONS, OUTSOURCED_UNDO_LABEL, type PickerSupplier } from "@/lib/jobs/outsourced-state";
import type { JobBooking, Loaded } from "@/lib/jobs/outsourced-store";
import { createSupplierOnce, loadPickerSuppliers, type SuppliersApi } from "@/lib/jobs/outsourced-suppliers";
import { useOutsourced } from "@/lib/jobs/use-outsourced-jobs";
import { friendlyError } from "@/lib/friendly-error";
import { deleteBooking } from "@/lib/machine-schedule";
import { fetchSuppliersFromSupabase, saveSupplierToSupabase } from "@/lib/supabase-business";

export type DialogJob = { id: string; job_no: string };

/** The existing Suppliers functions, passed through unchanged. */
const suppliersApi: SuppliersApi = {
  list: () => fetchSuppliersFromSupabase(),
  create: (input) => saveSupplierToSupabase({ name: input.name, email: input.email }),
};

export type SendOutFormProps = {
  jobNo: string;
  today: string;
  suppliers: Loaded<PickerSupplier[]> | null;
  chosen: PickerSupplier | null;
  role: string | null | undefined;
  dueBack: string;
  error: string | null;
  busy: boolean;
  onChoose: (supplier: PickerSupplier | null) => void;
  onCreate: (name: string) => ReturnType<typeof createSupplierOnce>;
  onAdded: (supplier: PickerSupplier) => void;
  onDueBack: (value: string) => void;
  onRetry: () => void;
  onCancel: () => void;
  onSubmit: () => void;
};

/** The Send out form (no state of its own, so it renders the same on the server in tests). */
export function SendOutForm(props: SendOutFormProps) {
  const { suppliers, chosen, busy } = props;
  return (
    <div className="grid gap-3" data-testid="send-out-form">
      <div className="grid gap-1 text-xs text-slate-500">
        <span>Supplier (the company doing the work)</span>
        {!suppliers ? <p className="text-sm text-slate-500" role="status">Loading suppliers…</p> : null}
        {suppliers?.status === "error" ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800" role="alert">
            <span>{suppliers.message}</span>
            <Button type="button" variant="outline" size="sm" className="min-h-12" onClick={props.onRetry}>Retry</Button>
          </div>
        ) : null}
        {suppliers?.status === "ready" ? (
          <SupplierPicker suppliers={suppliers.value} chosen={chosen} role={props.role} disabled={busy} onChange={props.onChoose} onCreate={props.onCreate} onAdded={props.onAdded} />
        ) : null}
      </div>
      <label className="grid gap-1 text-xs text-slate-500">Due back (optional)
        <Input type="date" name="due_back" className="min-h-12" min={props.today} value={props.dueBack} disabled={busy} onChange={(event) => props.onDueBack(event.target.value)} />
      </label>
      {props.error ? <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{props.error}</p> : null}
      <div className="flex justify-end gap-2">
        <Button variant="outline" className="min-h-12" disabled={busy} onClick={props.onCancel}>Cancel</Button>
        <Button className="min-h-12 bg-brand text-brand-ink hover:bg-brand-hover" disabled={busy || !chosen} onClick={props.onSubmit}>{busy ? "Saving…" : OUTSOURCED_BUTTONS.send_out}</Button>
      </div>
    </div>
  );
}

/** Send out: choose the supplier (or add one), optionally a due-back date. */
export function SendOutDialog({ job, role, onClose }: { job: DialogJob | null; role: string | null | undefined; onClose: () => void }) {
  const out = useOutsourced();
  const [suppliers, setSuppliers] = useState<Loaded<PickerSupplier[]> | null>(null);
  const [chosen, setChosen] = useState<PickerSupplier | null>(null);
  const [dueBack, setDueBack] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const open = Boolean(job);

  useEffect(() => {
    if (!open) return;
    setChosen(null); setDueBack(""); setError(null); setSuppliers(null);
    let active = true;
    void loadPickerSuppliers(suppliersApi).then((loaded) => { if (active) setSuppliers(loaded); });
    return () => { active = false; };
  }, [open, attempt]);

  async function submit() {
    if (!job || busy) return;
    if (!chosen) return setError("Choose the supplier it is going to.");
    if (dueBack && dueBack < out.today) return setError("The due-back date must be today or later.");
    setBusy(true); setError(null);
    const done = await out.send({ jobId: job.id, supplierId: chosen.id, dueBack: dueBack || null });
    setBusy(false);
    if (!done.ok) return setError(done.message);
    toast.success(`${job.job_no} sent out to ${chosen.name}.`);
    onClose();
  }

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next && !busy) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Send out {job?.job_no}</DialogTitle>
          <DialogDescription>Choose the company it is going to. The job shows as Outsourced (In progress) until you mark it Back in. Who sent it and when are recorded.</DialogDescription>
        </DialogHeader>
        <SendOutForm jobNo={job?.job_no ?? ""} today={out.today} suppliers={suppliers} chosen={chosen} role={role} dueBack={dueBack} error={error} busy={busy}
          onChoose={setChosen} onCreate={(name) => createSupplierOnce(suppliersApi, name, role)}
          onAdded={(added) => setSuppliers((current) => (current?.status === "ready" ? { status: "ready", value: [...current.value, added] } : current))}
          onDueBack={setDueBack} onRetry={() => setAttempt((n) => n + 1)} onCancel={onClose} onSubmit={() => void submit()} />
      </DialogContent>
    </Dialog>
  );
}

/** Back in: one confirmation (it is recorded with the person's name and the time). */
export function BackInDialog({ job, onClose }: { job: DialogJob | null; onClose: () => void }) {
  const out = useOutsourced();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { setBusy(false); setError(null); }, [job]);

  async function confirm() {
    if (!job || busy) return;
    setBusy(true); setError(null);
    const done = await out.back(job.id);
    setBusy(false);
    if (!done.ok) return setError(done.message);
    toast.success(`${job.job_no} is back in.`);
    onClose();
  }

  return (
    <ConfirmDialog open={Boolean(job)} title={`${job?.job_no ?? "Job"} back in?`} confirmLabel={OUTSOURCED_BUTTONS.back_in} busy={busy} onConfirm={() => void confirm()} onCancel={() => { if (!busy) onClose(); }}
      description="The job came back from the supplier. It then carries on as usual: finish, inspection, delivery note. Who and when are recorded.">
      {error ? <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</p> : null}
    </ConfirmDialog>
  );
}

/** Undo a mistaken Mark as outsourced (only while To be sent): one confirmation, then the job is as it was before it was marked. */
export function UndoDialog({ job, onClose }: { job: DialogJob | null; onClose: () => void }) {
  const out = useOutsourced();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { setBusy(false); setError(null); }, [job]);

  async function confirm() {
    if (!job || busy) return;
    setBusy(true); setError(null);
    const done = await out.undo(job.id);
    setBusy(false);
    if (!done.ok) return setError(done.message);
    toast.success(`${job.job_no} is no longer marked as outsourced.`);
    onClose();
  }

  return (
    <ConfirmDialog open={Boolean(job)} title={`Undo outsourcing for ${job?.job_no ?? "this job"}?`} confirmLabel={OUTSOURCED_UNDO_LABEL} busy={busy} onConfirm={() => void confirm()} onCancel={() => { if (!busy) onClose(); }}
      description="Use this if it was marked as outsourced by mistake. The job goes back to how it was before it was marked. It can't be undone once it has been sent out.">
      {error ? <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</p> : null}
    </ConfirmDialog>
  );
}

const hoursText = (hours: number) => `${Math.round(hours * 100) / 100} h`;

/** The offer after "Mark as outsourced": the job still holds machine booking(s) on the schedule. Removing them is the person's choice. */
export function RemoveBookingDialog({ job, bookings, onClose }: { job: DialogJob | null; bookings: JobBooking[]; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { setBusy(false); setError(null); }, [job]);

  async function remove() {
    if (!job || busy) return;
    setBusy(true); setError(null);
    let removed = 0;
    let failure: string | null = null;
    for (const booking of bookings) {
      try {
        await deleteBooking(booking.id);
        removed += 1;
      } catch (err) {
        failure = friendlyError(err, "Couldn't remove a booking.");
        break;
      }
    }
    setBusy(false);
    if (failure) return setError(`${removed ? `${removed} of ${bookings.length} removed. ` : ""}${failure}`);
    toast.success(`${removed === 1 ? "Booking" : "Bookings"} for ${job.job_no} removed from the schedule.`);
    onClose();
  }

  const total = bookings.reduce((sum, b) => sum + b.hours, 0);
  return (
    <Dialog open={Boolean(job)} onOpenChange={(next) => { if (!next && !busy) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Remove {job?.job_no} from the schedule?</DialogTitle>
          <DialogDescription>
            {`This job still holds ${bookings.length === 1 ? "a machine booking" : `${bookings.length} machine bookings`} (${hoursText(total)}). An outsourced job needs no machine. Remove ${bookings.length === 1 ? "it" : "them"} to free the time, or keep ${bookings.length === 1 ? "it" : "them"} as ${bookings.length === 1 ? "it is" : "they are"}.`}
          </DialogDescription>
        </DialogHeader>
        {error ? <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</p> : null}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="outline" className="min-h-12" disabled={busy} onClick={onClose}>Keep booking</Button>
          <Button className="min-h-12 bg-brand text-brand-ink hover:bg-brand-hover" disabled={busy} onClick={() => void remove()}>{busy ? "Removing…" : "Remove booking"}</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
