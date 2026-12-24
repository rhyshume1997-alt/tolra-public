"use client";

/**
 * The Job Board's outsourced-jobs state (Jobs, module 2; proposal p177): one hook the board calls once, and the context the chip, the buttons,
 * the overdue list and the purchase-order prompts read. All data comes through lib/jobs/outsourced-store.ts.
 *
 * Inputs: the board's jobs, a refresh key (changes when the machine plans reload), the company switch (organization_settings.hidden_nav marker
 * "outsourced-jobs:on", OFF by default), the signed-in role and session.
 * Outputs: OutsourcedJobsValue. With the switch OFF, or the database update not applied yet, the value is the inert one: nothing is read after
 * the settings, nothing is shown, and the Jobs page behaves exactly as before. A real read error is `error` (the panel says so and offers Retry);
 * it is never turned into "no outsourced jobs".
 * Must not change: the inert default (the board must work with no provider), the fail-closed rules, or "writes only through the store".
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";

import { toDateInput } from "@/lib/dates";
import { canManageOutsourcing, canReceiveBackOutsourced, outsourcedJobsEnabled } from "@/lib/jobs/outsourced-switch";
import {
  chipReplacesStatus, finishWarning, noMachineYet, overdueRecords, poPrompts,
  type OutsourcedRecord, type PoPrompt, type ReceivedPo,
} from "@/lib/jobs/outsourced-state";
import { backIn, loadOutsourcing, loadPlannedJobIds, loadReceivedPos, markOutsourced, sendOut, undoOutsourced, type Loaded, type MutationResult } from "@/lib/jobs/outsourced-store";
import { useOrgSettings } from "@/lib/org-settings";
import { supabase } from "@/lib/supabase";
import { useUser } from "@/lib/use-user";

export type OutsourcedAvailability = "off" | "loading" | "unavailable" | "ready" | "error";

export type BoardJob = { id: string; job_no: string; finished_at?: string | null; started_at?: string | null; cancelled?: boolean };

export type OutsourcedJobsValue = {
  availability: OutsourcedAvailability;
  /** The records could not be read (real error): the message to show with Retry. */
  error: string | null;
  /** The person may mark, send out and undo a mark (admin or office, not a read-only support session). */
  canManage: boolean;
  /** The person may press Back in (admin, office or workshop, not a read-only support session). */
  canReceive: boolean;
  /** The question to ask before Finish when any of these jobs is still out at a supplier (In progress); null when none is. Never blocks. */
  finishNote: (jobIds: readonly string[]) => string | null;
  today: string;
  record: (jobId: string) => OutsourcedRecord | undefined;
  /** The job is marked as outsourced (any state): it needs no machine and has no Play. */
  has: (jobId: string) => boolean;
  /** The chip stands in for the board's normal status badge (To be sent or In progress, not finished). */
  replacesStatus: (jobId: string) => boolean;
  noMachine: (jobId: string) => boolean;
  overdue: { record: OutsourcedRecord; jobNo: string }[];
  prompts: (PoPrompt & { jobNo: string })[];
  /** The purchase-order check failed (the prompts may be missing); `null` when it is fine. */
  promptsError: string | null;
  reload: () => void;
  mark: (jobId: string) => Promise<MutationResult>;
  send: (input: { jobId: string; supplierId: string; dueBack: string | null }) => Promise<MutationResult>;
  back: (jobId: string) => Promise<MutationResult>;
  undo: (jobId: string) => Promise<MutationResult>;
};

const NOT_CONNECTED: MutationResult = { ok: false, message: "Outsourced jobs need a connection.", unavailable: false };

/** What the board gets with the switch off, with no provider, or before the database update is applied: nothing to show, nothing to do. */
export const INERT_OUTSOURCED: OutsourcedJobsValue = {
  availability: "off", error: null, canManage: false, canReceive: false, finishNote: () => null, today: "", record: () => undefined, has: () => false, replacesStatus: () => false, noMachine: () => false,
  overdue: [], prompts: [], promptsError: null, reload: () => undefined, mark: async () => NOT_CONNECTED, send: async () => NOT_CONNECTED, back: async () => NOT_CONNECTED, undo: async () => NOT_CONNECTED,
};

export const OutsourcedJobsContext = createContext<OutsourcedJobsValue>(INERT_OUTSOURCED);
export const useOutsourced = () => useContext(OutsourcedJobsContext);

const PO_READ_ERROR = "The purchase orders can't be checked right now, so \"Back in\" prompts may be missing.";

export function useOutsourcedJobs(jobs: readonly BoardJob[], refreshKey?: unknown): OutsourcedJobsValue {
  const settings = useOrgSettings();
  const { activeRole, session } = useUser();
  // On only for a settled read of this company's settings (a copy kept on this device is not enough to start reading).
  const enabled = settings.loaded && !settings.localOnly && outsourcedJobsEnabled(settings.hiddenNav);
  const [attempt, setAttempt] = useState(0);
  const [records, setRecords] = useState<Loaded<Map<string, OutsourcedRecord>> | null>(null);
  const [planned, setPlanned] = useState<Loaded<Set<string>> | null>(null);
  const [pos, setPos] = useState<Loaded<ReceivedPo[]> | null>(null);

  useEffect(() => {
    if (!enabled || !supabase) { setRecords(null); setPlanned(null); setPos(null); return; }
    let active = true;
    const client = supabase;
    void (async () => {
      const read = await loadOutsourcing(client);
      if (!active) return;
      setRecords(read);
      if (read.status !== "ready") { setPlanned(null); setPos(null); return; }
      const [plan, received] = await Promise.all([
        loadPlannedJobIds(client),
        loadReceivedPos(client, [...read.value.values()].filter((r) => r.state === "in_progress").map((r) => r.jobId)),
      ]);
      if (!active) return;
      setPlanned(plan);
      setPos(received);
    })();
    return () => { active = false; };
  }, [enabled, attempt, refreshKey]);

  const reload = useCallback(() => setAttempt((n) => n + 1), []);

  const act = useCallback(async (run: (client: NonNullable<typeof supabase>) => Promise<MutationResult>): Promise<MutationResult> => {
    if (!supabase) return NOT_CONNECTED;
    const done = await run(supabase);
    // Whatever happened, the database is the truth: read it again (a refusal such as "not the next step" usually means someone else moved it).
    setAttempt((n) => n + 1);
    return done;
  }, []);

  const canManage = canManageOutsourcing(activeRole) && !session?.read_only && !session?.support;
  const canReceive = canReceiveBackOutsourced(activeRole) && !session?.read_only && !session?.support;

  return useMemo<OutsourcedJobsValue>(() => {
    if (!enabled || !records) return enabled ? { ...INERT_OUTSOURCED, availability: "loading" } : INERT_OUTSOURCED;
    if (records.status === "unavailable") return { ...INERT_OUTSOURCED, availability: "unavailable" };
    if (records.status === "error") return { ...INERT_OUTSOURCED, availability: "error", error: records.message, reload };
    const map = records.value;
    const today = toDateInput(new Date());
    const jobNo = new Map(jobs.map((j) => [j.id, j.job_no]));
    const byId = new Map(jobs.map((j) => [j.id, j]));
    const outsourcedIds = new Set(map.keys());
    const plannedIds = planned?.status === "ready" ? planned.value : null;
    const list = [...map.values()];
    return {
      availability: "ready",
      error: null,
      canManage,
      canReceive,
      finishNote: (ids) => finishWarning(ids.map((id) => ({ jobNo: jobNo.get(id) ?? "", record: map.get(id) }))),
      today,
      record: (id) => map.get(id),
      has: (id) => map.has(id),
      replacesStatus: (id) => chipReplacesStatus(map.get(id), byId.get(id) ?? {}),
      noMachine: (id) => { const job = byId.get(id); return Boolean(job) && noMachineYet(job!, { plannedJobIds: plannedIds, outsourcedJobIds: outsourcedIds }); },
      overdue: overdueRecords(list, today).filter((r) => jobNo.has(r.jobId)).map((r) => ({ record: r, jobNo: jobNo.get(r.jobId)! })),
      prompts: pos?.status === "ready" ? poPrompts(list, pos.value).filter((p) => jobNo.has(p.jobId)).map((p) => ({ ...p, jobNo: jobNo.get(p.jobId)! })) : [],
      promptsError: pos?.status === "error" ? PO_READ_ERROR : null,
      reload,
      mark: (jobId) => act((client) => markOutsourced(client, jobId)),
      send: (input) => act((client) => sendOut(client, input)),
      back: (jobId) => act((client) => backIn(client, jobId)),
      undo: (jobId) => act((client) => undoOutsourced(client, jobId)),
    };
  }, [enabled, records, planned, pos, jobs, canManage, canReceive, reload, act]);
}
