"use client";

/**
 * BOUNDARY (module 7, Shell): how much is waiting in Needs Approval, asked for once and shared by both menus and the dashboard.
 * Inputs: the signed-in person, company and view (lib/use-user); the queue's own rule (lib/approval-queue awaitingApproval); the events
 * "approval-count-change" (the queue page's own count, and whose it is) and REOPEN_COUNT_EVENT (a reopen asked for or decided).
 * Outputs: `useApprovalCount` (e-mails waiting; null until known) and
 * `usePendingReopenCount` (reopened jobs waiting for a sign-off, 113).
 * Must not change: read as the signed-in person, so the database decides what is counted, and only for admin and office, who have the queue; a
 * failed read is never shown as 0; both events correct the number at once; forgotten with the kept lists (lib/kept-lists).
 */
import { useEffect, useSyncExternalStore } from "react";

import { awaitingApproval } from "@/lib/approval-queue";
import { missingDbObject } from "@/lib/db-features";
import { keptList } from "@/lib/kept-lists";
import { viewOwner } from "@/lib/kept-view";
import { REOPEN_COUNT_EVENT } from "@/lib/reopen-sign-off";
import { createSharedCount, type SharedCount } from "@/lib/shared-count";
import { supabase } from "@/lib/supabase";
import { useUser } from "@/lib/use-user";
import type { UserRole } from "@/types";

export const APPROVAL_COUNT_EVENT = "approval-count-change";
/** `owner`: the company and person whose queue was counted (lib/kept-view viewOwner). */
export type ApprovalCountDetail = { owner: string | null; count: number };
const QUEUE_ROLES: UserRole[] = ["admin", "office"];

async function readApprovals(): Promise<number | null> {
  if (!supabase) return null;
  const { count, error } = await awaitingApproval(supabase.from("email_history").select("*", { count: "exact", head: true }));
  return error ? null : count ?? 0;
}

/** Reopens still waiting for an admin. 0 on a database without 113; null when the read failed. */
export async function loadPendingReopenCount(): Promise<number | null> {
  if (!supabase) return null;
  const { count, error } = await supabase.from("reopen_requests").select("id", { count: "exact", head: true }).eq("status", "pending");
  if (error) return missingDbObject(error) ? 0 : null;
  return count ?? 0;
}

const approvals = createSharedCount(readApprovals);
const reopens = createSharedCount(loadPendingReopenCount);
keptList(() => { approvals.forget(); reopens.forget(); });

/** The two events are listened for only while something shows a count. */
let showing = 0;
const onApprovals = (event: Event) => {
  const { owner, count } = (event as CustomEvent<ApprovalCountDetail>).detail;
  approvals.publish(owner, count);
};
const onReopens = () => reopens.refresh();
const listenTo = (store: SharedCount) => (listener: () => void) => {
  if (showing === 0) {
    window.addEventListener(APPROVAL_COUNT_EVENT, onApprovals);
    window.addEventListener(REOPEN_COUNT_EVENT, onReopens);
  }
  showing += 1;
  const stop = store.subscribe(listener);
  return () => {
    stop();
    showing -= 1;
    if (showing > 0) return;
    window.removeEventListener(APPROVAL_COUNT_EVENT, onApprovals);
    window.removeEventListener(REOPEN_COUNT_EVENT, onReopens);
  };
};
const subscribeApprovals = listenTo(approvals);
const subscribeReopens = listenTo(reopens);
const unknown = () => null;

function useShared(store: SharedCount, subscribe: (listener: () => void) => () => void): number | null {
  const { profile, activeRole } = useUser();
  const owner = QUEUE_ROLES.includes(activeRole) ? viewOwner(profile) : null;
  useEffect(() => { if (owner) store.ask(owner); }, [owner, store]);
  return useSyncExternalStore(subscribe, () => store.get(owner), unknown);
}

/** E-mails waiting for approval; null while unknown (not read yet, the read failed, or this person has no queue). */
export function useApprovalCount(): number | null {
  return useShared(approvals, subscribeApprovals);
}

/** Reopened jobs waiting for a sign-off; null while unknown. */
export function usePendingReopenCount(): number | null {
  return useShared(reopens, subscribeReopens);
}
