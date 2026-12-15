/**
 * Inputs: Supabase client, job records/patches, and offline queue callbacks for Finish/Start/Pause/Release/Assign transitions.
 * Outputs: discriminated status-update outcomes (applied, queued, refused/error) with exact changed IDs and missed reasons.
 * Must not change: `finish_job` RPC lock order, non-replacement of recorded start/finish times, and offline queue semantics.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { DEMO_MODE } from "@/lib/demo";
import { missedReason } from "@/lib/job-actions";
import type { WorkshopJob } from "@/lib/jobs/row-to-job";
import { newClientOpId, runRefusal } from "@/lib/machine-runs";
import { loadOfflineSnapshot, queueOffline, reportOffline, saveOfflineSnapshot } from "@/lib/offline/scope";
import { isNetworkError } from "@/lib/offline/store";
import { ValidationError } from "@/lib/validation/schemas";

export type JobsUpdateOutcome =
  | { kind: "queued"; touchedIds: string[]; finishAt?: string }
  | { kind: "applied"; changedIds: string[]; updated: number; missed: number; reason: string; refreshLive: boolean };

/**
 * Persists a job status/timestamp patch online (using `finish_job` RPC for finishes and filtered updates for starts)
 * or queues offline when the network drops. Throws on refusal or when zero rows were acknowledged.
 */
export async function persistJobsStatusUpdate(
  client: Pick<SupabaseClient, "from" | "rpc"> | null,
  ids: string[],
  patch: Partial<WorkshopJob>,
  jobs: WorkshopJob[],
  onQueuedFinish: (id: string) => void,
): Promise<JobsUpdateOutcome> {
  if (!ids.length) throw new Error("Select at least one job first.");
  let changed = ids;
  let reason = "";

  if (client && patch.finished_at) {
    // Finish goes through finish_job (migration 044): it fills an empty finish time only, ends the job's machine runs and completes
    // their bookings in the database's lock order. One call per job; a job that can't be reached is queued for when the connection is back.
    const at = patch.finished_at;
    const done: string[] = [];
    let already = 0;
    let gone = 0;
    let networkError: unknown = null;
    const pending: string[] = [];
    for (const id of ids) {
      if (networkError) { pending.push(id); continue; }
      const { data, error } = await client.rpc("finish_job", { p_job: id, p_client_op_id: newClientOpId(), p_finished_at: at });
      if (error) {
        if (isNetworkError(error)) { networkError = error; pending.push(id); continue; }
        if (error.code === "P0002") { gone += 1; continue; }
        const refused = runRefusal(error);
        throw refused ? new ValidationError(refused.message) : error;
      }
      if ((data as { changed?: boolean } | null)?.changed) done.push(id); else already += 1;
    }
    if (networkError) {
      for (const id of pending) {
        const job = jobs.find((item) => item.id === id);
        if (!(await queueOffline({ kind: "finish", jobId: id, jobNo: job?.job_no ?? "", at, clientOpId: newClientOpId() }))) throw networkError;
      }
      for (const id of pending) onQueuedFinish(id);
      const touched = [...done, ...pending];
      const copy = await loadOfflineSnapshot<Record<string, unknown>[]>("jobs");
      if (copy) void saveOfflineSnapshot("jobs", copy.data.map((row) => (touched.includes(String(row.id)) ? { ...row, ...patch } : row)));
      reportOffline(true, copy?.syncedAt);
      return { kind: "queued", touchedIds: touched, finishAt: at };
    }
    changed = done;
    if (already || gone) reason = missedReason("finish", already, gone);
    if (!changed.length) {
      if (ids.length === 1) {
        throw new ValidationError(already ? "The job wasn't updated: it was already finished, so the recorded time is kept. Reload the board." : "The job wasn't updated: removed, or you no longer have access. Reload the board.");
      }
      throw new ValidationError(`None of the selected jobs were updated: ${reason}. Reload the board.`);
    }
    return { kind: "applied", changedIds: changed, updated: changed.length, missed: ids.length - changed.length, reason, refreshLive: true };
  }

  if (client) {
    // A recorded start time is never replaced, even from a board that is out of date: the update only reaches rows where that time
    // is still empty (the others are reported as not updated, below).
    let update = client.from("jobs").update(patch).in("id", ids);
    if (patch.started_at) update = update.is("started_at", null);
    if (patch.finished_at) update = update.is("finished_at", null);
    const { data, error } = await update.select("id");
    if (error) {
      const kinds = [...(patch.started_at ? (["start"] as const) : []), ...(patch.finished_at ? (["finish"] as const) : [])];
      if (!kinds.length || !isNetworkError(error)) throw error;
      for (const id of ids) {
        const job = jobs.find((item) => item.id === id);
        for (const kind of kinds) {
          const at = (kind === "start" ? patch.started_at : patch.finished_at) as string;
          if (!(await queueOffline({ kind, jobId: id, jobNo: job?.job_no ?? "", at }))) throw error;
          if (kind === "finish") onQueuedFinish(id);
        }
      }
      const copy = await loadOfflineSnapshot<Record<string, unknown>[]>("jobs");
      if (copy) void saveOfflineSnapshot("jobs", copy.data.map((row) => (ids.includes(String(row.id)) ? { ...row, ...patch } : row)));
      reportOffline(true, copy?.syncedAt);
      return { kind: "queued", touchedIds: ids };
    }
    const returned = new Set((data ?? []).map((row) => String(row.id)));
    changed = ids.filter((id) => returned.has(id));
    const missedIds = ids.filter((id) => !returned.has(id));
    if (missedIds.length) {
      const column = patch.finished_at ? "finished_at" : "started_at";
      const { data: rows } = await client.from("jobs").select(`id, ${column}`).in("id", missedIds);
      const alreadyDone = (rows ?? []).filter((row) => Boolean((row as Record<string, unknown>)[column])).length;
      reason = missedReason(patch.finished_at ? "finish" : "start", alreadyDone, missedIds.length - alreadyDone);
    }
    if (!changed.length) {
      if (ids.length === 1) {
        throw new ValidationError(reason.startsWith("1 was already")
          ? `The job wasn't updated: it was already ${patch.finished_at ? "finished" : "started"}, so the recorded time is kept. Reload the board.`
          : "The job wasn't updated: removed, or you no longer have access. Reload the board.");
      }
      throw new ValidationError(`None of the selected jobs were updated: ${reason}. Reload the board.`);
    }
    return { kind: "applied", changedIds: changed, updated: changed.length, missed: ids.length - changed.length, reason, refreshLive: false };
  }

  if (!DEMO_MODE) throw new Error("Supabase is not configured.");
  return { kind: "applied", changedIds: changed, updated: changed.length, missed: 0, reason: "", refreshLive: false };
}
