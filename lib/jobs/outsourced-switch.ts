/**
 * The "Outsourced jobs" switch (Jobs, module 2; proposal p177). OFF by default. No database change: the choice lives in the company's
 * existing organization_settings.hidden_nav list as a positive marker, the same way as lib/costing/costing-switch.ts and
 * lib/iso/iso-switch.ts. The admin-only switch row in components/jobs/jobs-reports-settings-card.tsx saves the change built here through
 * saveOrgSettings; nothing in this file writes.
 *
 * Inputs: the company's hidden_nav list and the signed-in role. Outputs: whether the feature is on, who may use it, and the hidden_nav change.
 * Must not change: the marker text (stored in a company's settings once used), the default of off, or the role lists without a decision.
 * Off means no outsourced read, no chip, no button and no flag anywhere on the Jobs page.
 * Pure (no React, no browser, no I/O) so the board, the card and the tests share one rule.
 */
import type { UserRole } from "@/types";

/** Stored in hidden_nav when an admin has switched outsourced jobs on. Absent (the default) means off. */
export const OUTSOURCED_JOBS_ON_MARKER = "outsourced-jobs:on";

/** On only when the marker is present. */
export function outsourcedJobsEnabled(hiddenNav?: readonly string[] | null): boolean {
  return Boolean(hiddenNav?.includes(OUTSOURCED_JOBS_ON_MARKER));
}

/** Admin only: office, workshop, viewer and anything unknown are refused (Settings is admin-only). */
export function canSwitchOutsourcedJobs(role: UserRole | string | null | undefined): boolean {
  return role === "admin";
}

/**
 * Who may mark, send out and undo a mistaken mark (the database functions allow exactly these two roles). Workshop and viewer only see the
 * status (workshop may also take work Back in, below): choosing the supplier is an office decision (proposal p177).
 */
export function canManageOutsourcing(role: UserRole | string | null | undefined): boolean {
  return role === "admin" || role === "office";
}

/**
 * Who may press Back in (receive the work back): admin and office, and workshop (owner decision 1 Dec, read as "Back in only": the bench sees the
 * parcel arrive). Must match the role array receive_back_job passes to outsourcing_caller() in p177. Viewer and anything unknown: no.
 */
export function canReceiveBackOutsourced(role: UserRole | string | null | undefined): boolean {
  return role === "admin" || role === "office" || role === "workshop";
}

/** The hidden_nav change that switches outsourced jobs on or off (the shape the Job reports card applies). */
export function outsourcedJobsSwitchChange(on: boolean): { add: string[]; remove: string[] } {
  return on ? { add: [OUTSOURCED_JOBS_ON_MARKER], remove: [] } : { add: [], remove: [OUTSOURCED_JOBS_ON_MARKER] };
}

/** The full hidden_nav list after switching on or off: every other entry is kept in order, only the marker is added or removed. Never mutates `current`. */
export function nextOutsourcedHiddenNav(current: readonly string[], on: boolean): string[] {
  const kept = current.filter((entry) => entry !== OUTSOURCED_JOBS_ON_MARKER);
  return on ? [...kept, OUTSOURCED_JOBS_ON_MARKER] : kept;
}
