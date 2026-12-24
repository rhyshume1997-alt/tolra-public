"use client";

/**
 * BOUNDARY (module 2, Jobs; used by the Job Board and by Sales Orders): the one box for cancelling an order or a job, the "Put back?" box, and
 * the button that opens either.
 * Inputs: what was pressed (`request`), and what to do once something may have changed. Outputs: the two boxes, one at a time.
 * Must not change:
 * - every rule, read and write is in lib/jobs/cancel-order.ts; this file only shows its answers;
 * - nothing can be confirmed until the check has come back, or with no connection (it is never queued on the device);
 * - a failure stays in the box and pressing again finishes the rest; closing the box after one refreshes the page behind it.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Ban, RotateCcw } from "lucide-react";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { REASON_MIN } from "@/lib/job-flow";
import {
  CANCEL_REASON_MAX, type CancelCheck, type CancelTarget, NEEDS_CONNECTION, canCancelJob, canCancelOrder, canPutBackJob, canPutBackOrder, cancelOrder, checkCancelReason,
  loadCancelCheck, putBackOrder,
} from "@/lib/jobs/cancel-order";
import type { WorkshopJob } from "@/lib/jobs/row-to-job";
import type { SalesOrder } from "@/lib/sales-orders/sales-order-row";
import { supabase } from "@/lib/supabase";
import { useSaving } from "@/lib/use-saving";

/** `ref`: the record as the person sees it on the page ("J-0001", "Order 4500"). `hasJob`: there is a job to come off or go back on the board. `finished`: finished after it was cancelled. */
export type CancelRequest = CancelTarget & { action: "cancel" | "put-back"; ref: string; closesOrder: boolean; hasJob: boolean; finished?: boolean };

const subscribeOnline = (changed: () => void) => {
  window.addEventListener("online", changed);
  window.addEventListener("offline", changed);
  return () => { window.removeEventListener("online", changed); window.removeEventListener("offline", changed); };
};
const useOnline = () => useSyncExternalStore(subscribeOnline, () => navigator.onLine !== false, () => true);

/** The row button. Cancel uses the shared red button style (red words on a pale red); the outline style in app/globals.css sets its own text colour, so a red text class never shows. Put back is plain. */
export function CancelOrderButton({ request, size = "sm", className, disabled, onPress }: { request: CancelRequest; size?: "sm" | "default"; className?: string; disabled?: boolean; onPress: (request: CancelRequest) => void }) {
  const label = request.action === "put-back" ? "Put back" : request.closesOrder ? "Cancel order" : "Cancel job";
  return (
    <Button type="button" variant={request.action === "cancel" ? "destructive" : "outline"} size={size} className={className} disabled={disabled}
      data-testid={request.action === "put-back" ? "put-back" : "cancel-order"} aria-label={`${label}: ${request.ref}`} onClick={() => onPress(request)}>
      {request.action === "put-back" ? <RotateCcw className="size-4" /> : <Ban className="size-4" />}<span aria-hidden>{label}</span>
    </Button>
  );
}

/** The Job Board's button for one job: Cancel order, Cancel job, Put back, or nothing (finished work is never cancelled). */
export function CancelJobButton({ job, ...button }: { job: Pick<WorkshopJob, "id" | "job_no" | "from_sales_order" | "finished_at" | "inspected_at" | "stage" | "cancelled"> } & Omit<Parameters<typeof CancelOrderButton>[0], "request">) {
  const action = canPutBackJob(job) ? "put-back" : canCancelJob(job) ? "cancel" : null;
  if (!action) return null;
  return <CancelOrderButton {...button} request={{ jobId: job.id, action, ref: job.job_no, closesOrder: Boolean(job.from_sales_order), hasJob: true, finished: Boolean(job.finished_at) }} />;
}

/** The Sales Orders button for one order. */
export function CancelSalesOrderButton({ order, ...button }: { order: Pick<SalesOrder, "id" | "ref" | "status" | "convertedJob" | "jobState"> } & Omit<Parameters<typeof CancelOrderButton>[0], "request">) {
  const action = canPutBackOrder(order) ? "put-back" : canCancelOrder(order) ? "cancel" : null;
  if (!action) return null;
  return <CancelOrderButton {...button} request={{ orderId: order.id, action, ref: `Order ${order.ref}`, closesOrder: true, hasJob: Boolean(order.convertedJob) }} />;
}

/** "Order 4500 will be closed and J-0001 will come off the Job Board...": only what is really there. */
export function cancelWords(check: Extract<CancelCheck, { status: "ready" }>): string {
  const order = check.order ? `Order ${check.order.ref} will be closed` : "";
  const job = check.job ? `${check.job.jobNo} will come off the Job Board, the late lists and the machine schedule` : "";
  return `Use this when the customer has cancelled. ${[order, job].filter(Boolean).join(" and ")}. Nothing is deleted and nothing is e-mailed. You can put it back.`;
}

/** The inside of the cancel box (no state of its own, so tests can render it). */
export function CancelOrderBody({ check, reason, error, busy, online, onReason }: { check: CancelCheck | null; reason: string; error: string | null; busy: boolean; online: boolean; onReason: (value: string) => void }) {
  const alert = "rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-200";
  if (!check) return <p role="status" className="text-sm text-slate-600 dark:text-slate-300">{online ? "Checking…" : NEEDS_CONNECTION}</p>;
  if (check.status !== "ready") return <p role="alert" data-testid="cancel-refused" className={alert}>{check.message}</p>;
  return (
    <div className="grid gap-3 text-sm" data-testid="cancel-order-form">
      {check.leftAlone.length ? (
        <div data-testid="cancel-left-alone">
          <p className="font-medium">These stay as they are, sort them separately:</p>
          <ul className="mt-1 list-disc space-y-1 pl-5">{check.leftAlone.map((line, index) => <li key={`${index}-${line}`} className="break-words">{line}</li>)}</ul>
        </div>
      ) : null}
      <label className="grid gap-1 text-xs text-slate-500">Why is it cancelled? (required, at least {REASON_MIN} characters)
        <Textarea name="cancel_reason" rows={3} maxLength={CANCEL_REASON_MAX} value={reason} disabled={busy} onChange={(event) => onReason(event.target.value)} placeholder="For example: customer rang, they no longer need the parts" />
      </label>
      {!online ? <p role="status">{NEEDS_CONNECTION}</p> : null}
      {error ? <p role="alert" className={alert}>{error}</p> : null}
    </div>
  );
}

export function CancelOrderDialog({ request, orgId, onClose, onChanged }: { request: CancelRequest | null; orgId: string | null | undefined; onClose: () => void; onChanged: () => void }) {
  const [check, setCheck] = useState<CancelCheck | null>(null);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const { saving, run } = useSaving();
  const [attempt, setAttempt] = useState(0);
  const online = useOnline();
  /** Something was tried and failed, so part of it may be saved: the page behind is read again when the box closes. */
  const tried = useRef(false);

  useEffect(() => { setCheck(null); setReason(""); setError(null); tried.current = false; }, [request]);
  useEffect(() => {
    if (!request || request.action !== "cancel" || !online || !supabase) return;
    let active = true;
    void loadCancelCheck(supabase, request).then((answer) => { if (active) setCheck(answer); });
    return () => { active = false; };
  }, [request, online, attempt]);

  const close = () => {
    if (saving) return;
    onClose();
    if (tried.current) onChanged();
  };
  const confirm = () => void run(async () => {
    if (!request || !supabase) return;
    setError(null);
    const deps = { client: supabase, orgId };
    const done = request.action === "cancel" ? await cancelOrder(deps, request, reason) : await putBackOrder(deps, request);
    if (!done.ok) {
      tried.current = true;
      return setError(done.message);
    }
    toast.success(done.message);
    if (done.warning) toast.warning(done.warning, { duration: 15_000 });
    onClose();
    onChanged();
  });

  if (!request) return null;
  if (request.action === "put-back") {
    return (
      <ConfirmDialog open title={`Put ${request.ref} back?`} confirmLabel={saving ? "Putting back…" : "Put back"} busy={saving} confirmDisabled={!online} onCancel={close} onConfirm={confirm}
        description={request.finished
          ? "It was finished after it was cancelled, so it counts as real work. This takes the cancelled mark off it. Its times stay as they are."
          : !request.hasJob ? "It opens again, so it can be made into a job."
          : "It goes back on the Job Board with the same dates, so it may show as late. Machine bookings are not put back: book them again."}>
        {!online ? <p role="status" className="text-sm">{NEEDS_CONNECTION}</p> : null}
        {error ? <p role="alert" className="text-sm text-red-700 dark:text-red-400">{error}</p> : null}
      </ConfirmDialog>
    );
  }
  const ready = check?.status === "ready";
  const failed = check?.status === "failed";
  const label = (ready ? Boolean(check.order) : request.closesOrder) ? "Cancel order" : "Cancel job";
  return (
    <ConfirmDialog open destructive={!failed} title={`Cancel ${request.ref}?`} description={ready ? cancelWords(check) : "Nothing has been changed."} cancelLabel="Keep it"
      confirmLabel={failed ? "Try again" : saving ? "Cancelling…" : label} busy={saving} confirmDisabled={!online || (!failed && (!ready || !checkCancelReason(reason).ok))}
      onCancel={close} onConfirm={failed ? () => { setCheck(null); setAttempt((n) => n + 1); } : confirm}>
      <CancelOrderBody check={check} reason={reason} error={error} busy={saving} online={online} onReason={setReason} />
    </ConfirmDialog>
  );
}
