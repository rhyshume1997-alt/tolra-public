"use client";

/**
 * BOUNDARY (module 2, Job Board): the board's dialogs that can do nothing without a connection, with their code fetched when first opened.
 * Inputs and outputs: each dialog's own props. `BOARD_ON_DEMAND`: the same dialogs, for the page to fetch in a quiet moment (warmWhenIdle).
 * Must not change: the worksheet, inspection, rework, machines, photos and Pause / Finish dialogs work offline, and New job says so itself when there is no connection, so they are never listed here.
 */
import type { ComponentProps } from "react";

import type { CancelOrderDialog as CancelOrder } from "@/components/jobs/cancel-order-dialog";
import { dialogOnDemand } from "@/components/ui/on-demand";
import type { ReleaseEarlyDialog as ReleaseEarly } from "@/components/release-early-dialog";
import type { ReopenJobDialog as Reopen } from "@/components/reopen-job-dialog";

export const CancelOrderDialog = dialogOnDemand<ComponentProps<typeof CancelOrder>>(() => import("@/components/jobs/cancel-order-dialog").then((module) => module.CancelOrderDialog), (props) => props.request !== null);
export const ReopenJobDialog = dialogOnDemand<ComponentProps<typeof Reopen>>(() => import("@/components/reopen-job-dialog").then((module) => module.ReopenJobDialog), (props) => props.job !== null);
export const ReleaseEarlyDialog = dialogOnDemand<ComponentProps<typeof ReleaseEarly>>(() => import("@/components/release-early-dialog").then((module) => module.ReleaseEarlyDialog), (props) => props.job !== null);

export const BOARD_ON_DEMAND = [CancelOrderDialog, ReopenJobDialog, ReleaseEarlyDialog];
