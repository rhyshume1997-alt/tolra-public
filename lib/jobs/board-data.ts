/**
 * Inputs: Supabase client, job IDs, workshop email payloads, and offline snapshot helpers.
 * Outputs: typed Job Board machine plans, run facts, active machine lists, stage-advance results, and workshop email responses.
 * Must not change: offline snapshot keys ("job_machines", "machines"), `/api/send-job` idempotency contract, and two-query stage advance filter.
 */
import { DEMO_MODE } from "@/lib/demo";
import { fetchAll } from "@/lib/fetch-all";
import { type StartStage, stagesBeforeStart } from "@/lib/job-actions";
import { type JobMachineChip, loadBoardJobMachines } from "@/lib/job-machine-plan";
import { withReleaseReasons } from "@/lib/machine-runs";
import { saveOfflineSnapshot } from "@/lib/offline/scope";
import { supabase } from "@/lib/supabase";

/**
 * Every job's machines in one go (read by the whole company); null when it can't be read (the board still shows). The plan joined with
 * the job's bookings (lib/job-machine-plan): a machine booked on the schedule shows its booked hours, even when the plan row isn't linked.
 */
export async function loadJobMachines(): Promise<Map<string, JobMachineChip[]> | null> {
  const map = await loadBoardJobMachines();
  // Kept on the device (migration 044), so an offline Start still asks which planned machine the job runs on.
  if (map) void saveOfflineSnapshot("job_machines", [...map]);
  return map;
}

/**
 * Each unfinished job's runs, read straight from machine_runs (plan R2.3: SELECT for the four roles, no SQL): whether it ever ran, what is
 * open, how its latest run ended and what it last ran on. One paged read joined to the job (unfinished jobs only), not one per id chunk.
 * Null when it can't be read.
 */
export async function loadRunFacts(): Promise<Record<string, unknown>[] | null> {
  if (!supabase) return null;
  const client = supabase;
  try {
    const { rows } = await fetchAll((from, to) => client.from("machine_runs").select("id, job_id, machine_id, started_at, ended_at, end_reason, ended_by, jobs!inner(finished_at)")
      .is("jobs.finished_at", null).order("id").range(from, to));
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    let runs: Record<string, unknown>[] = rows.map(({ jobs: _job, ...run }) => run);
    // 092: why an admin released a job's machine (on the job time it ended). Not readable (before 092, other people's time): no reason.
    const released = [...new Set(runs.filter((r) => r.end_reason === "admin_released").map((r) => r.job_id as string))];
    for (let i = 0; i < released.length; i += 200) {
      const reasons = await client.from("operator_sessions").select("job_id, ended_at, end_reason").eq("end_source", "admin_released").in("job_id", released.slice(i, i + 200));
      if (!reasons.error) runs = withReleaseReasons(runs, reasons.data);
    }
    return runs;
  } catch {
    return null;
  }
}

export type ActiveMachine = { id: string; name: string };

/** Loads active machines for the MachinePicker and caches them offline; returns null on failure so the UI never treats errors as empty. */
export async function loadActiveMachines(): Promise<{ ok: true; machines: ActiveMachine[] } | { ok: false }> {
  if (!supabase) return { ok: true, machines: [] };
  try {
    const { data, error } = await supabase.from("machines").select("id, name, active").order("name");
    if (error) return { ok: false };
    const machines = (data ?? []).filter((m) => m.active !== false).map((m) => ({ id: String(m.id), name: String(m.name) }));
    void saveOfflineSnapshot("machines", machines);
    return { ok: true, machines };
  } catch {
    return { ok: false };
  }
}

/**
 * Moves jobs still at an earlier stage (or null stage) to `to` using two filtered updates
 * (PostgREST refuses an `or` filter on an update with 42703).
 */
export async function advanceJobStageRequest(
  ids: string[],
  to: StartStage,
): Promise<{ movedIds: Set<string>; error: unknown | null }> {
  if (!supabase || DEMO_MODE || !ids.length) return { movedIds: new Set(), error: null };
  const from = stagesBeforeStart(to);
  const [named, empty] = await Promise.all([
    supabase.from("jobs").update({ stage: to }).in("id", ids).in("stage", from).select("id"),
    supabase.from("jobs").update({ stage: to }).in("id", ids).is("stage", null).select("id"),
  ]);
  const error = named.error ?? empty.error;
  if (error) return { movedIds: new Set(), error };
  const movedIds = new Set([...(named.data ?? []), ...(empty.data ?? [])].map((row) => String((row as { id: unknown }).id)));
  return { movedIds, error: null };
}

export type SendWorkshopEmailResult =
  | { kind: "sent" }
  | { kind: "drafted" }
  | { kind: "accepted" }
  | { kind: "unknown"; message: string }
  /** `message`: the reason to show, when the job was cancelled since the box was opened. */
  | { kind: "failed"; message?: string };

/** Sends a job sheet email via `/api/send-job` with a caller-supplied idempotency key. */
export async function sendJobToWorkshopRequest(
  payload: { job_id: string; recipient_email: string; subject: string; body: string; idempotency_key: string },
  fetchImpl: typeof fetch = fetch,
): Promise<SendWorkshopEmailResult> {
  const response = await fetchImpl("/api/send-job", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const result = (await response.json().catch(() => ({}))) as { status?: string; code?: string; error?: string };
  if (result.status === "unknown") {
    return { kind: "unknown", message: result.error ?? "We couldn't confirm whether this email was sent. Don't send it again yet." };
  }
  if (result.code === "job_cancelled" && result.error) return { kind: "failed", message: result.error };
  if (!response.ok || result.status === "failed") return { kind: "failed" };
  if (result.status === "sent") return { kind: "sent" };
  if (result.status === "drafted") return { kind: "drafted" };
  return { kind: "accepted" };
}
