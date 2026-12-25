"use client";

/**
 * BOUNDARY (module 2, Jobs; used by the Job Board and by Sales Orders): the row button that asks to cancel an order or a job, or to put it back.
 * Inputs: the job or the order. Output: what was pressed (`CancelRequest`), for components/jobs/cancel-order-dialog.tsx.
 * Must not change: who and what is offered comes from lib/jobs/cancel-order.ts; the button changes nothing by itself.
 */
import { Ban, RotateCcw } from "lucide-react";

import { Button } from "@/components/ui/button";
import { type CancelTarget, canCancelJob, canCancelOrder, canPutBackJob, canPutBackOrder } from "@/lib/jobs/cancel-order";
import type { WorkshopJob } from "@/lib/jobs/row-to-job";
import type { SalesOrder } from "@/lib/sales-orders/sales-order-row";

/** `ref`: the record as the person sees it on the page ("J-0001", "Order 4500"). `hasJob`: there is a job to come off or go back on the board. `finished`: finished after it was cancelled. */
export type CancelRequest = CancelTarget & { action: "cancel" | "put-back"; ref: string; closesOrder: boolean; hasJob: boolean; finished?: boolean };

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
