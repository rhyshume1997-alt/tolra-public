/**
 * BOUNDARY (module 2, Job Board Play/Pause; migration 049, plan R2.2 to R3.4): what one job's row says about its runs, worked out once.
 * Inputs (`PlaySources`): who is on what now, the bench runs, each job's last run, this device's waiting Starts and Pauses, the plans and the
 * ticked machines. Output (`jobPlay`): the run state, the button, the words, whether it is paused, and what Play would start on. Pure.
 * Must not change:
 * - the job's actual active work wins: while a machine run is open (live, or as bench_runs_state says) it is on the machine, never "Paused" or on
 *   the bench;
 * - the last run not read yet, with no offline copy, never claims "not timed";
 * - this device's waiting Starts and Pauses are folded in, in the order they were made (lib/job-actions pendingRunView);
 * - `offered` false (a viewer, or an outsourced job: it needs no machine) gives the words with no button.
 */
import { type JobRunState, type MachinePick, type PlayState, type RunView, defaultPick, pendingRunView, playState, runViewLabel } from "@/lib/job-actions";
import type { JobMachineChip } from "@/lib/job-machine-plan";
import type { WorkshopJob } from "@/lib/jobs/row-to-job";
import { type BenchRow, type InUseRow, type JobRunFacts, benchState, releaseFacts } from "@/lib/machine-runs";
import type { OutboxEntry } from "@/lib/offline/outbox";
import type { PeopleMap } from "@/lib/people";

export type PlaySources = {
  byJob: Map<string, InUseRow[]>;
  byMachine: Map<string, InUseRow>;
  benchByJob: Map<string, BenchRow>;
  /** Null: not read yet, and no offline copy. */
  runFacts: Map<string, JobRunFacts> | null;
  pending: OutboxEntry[];
  people: PeopleMap;
  machineName: (id: string) => string;
  planned: Map<string, JobMachineChip[]>;
  picks: Map<string, MachinePick>;
};

export type JobPlay = {
  view: RunView;
  state: PlayState;
  /** The run in words; the page blanks it for a job whose outsourced chip stands in for its status. */
  status: string;
  paused: boolean;
  benchPaused: boolean;
  /** What Play starts on: the ticked machines, else the free planned ones (Resume: what it last ran on). */
  pick: MachinePick;
  /** Planned machines, all held by other jobs: Play says "Pick a machine" (R2.4). */
  allPlannedBusy: boolean;
};

/** Another job is on that machine now. */
export const heldByOther = (byMachine: PlaySources["byMachine"], jobId: string) => (machineId: string) => {
  const row = byMachine.get(machineId);
  return Boolean(row && row.job_id !== jobId);
};

/** A change that was waiting on this device no longer is (sent, by any tab, or taken off): what was read from the server before that is out of date. */
export const leftTheQueue = (before: readonly OutboxEntry[], now: readonly OutboxEntry[]) => before.some((entry) => !now.some((item) => item.id === entry.id));

export const jobBench = (job: WorkshopJob, { benchByJob, byJob }: Pick<PlaySources, "benchByJob" | "byJob">) => benchState(benchByJob.get(job.id), job, Boolean(byJob.get(job.id)?.length));

export function jobPlay(job: WorkshopJob, sources: PlaySources, offered: boolean): JobPlay {
  const { byJob, byMachine, benchByJob, runFacts, pending, people, machineName, planned, picks } = sources;
  const bench = jobBench(job, sources);
  const benchPaused = bench === "paused";
  // The server's view of the job's runs, then this device's pending Starts and Pauses on top (R3.4).
  const server: JobRunState = { jobId: job.id, machines: (byJob.get(job.id) ?? []).map((row) => row.machine_id), bench: bench === "running" };
  const view = pendingRunView(server, pending);
  const none: Pick<JobRunFacts, "hasRuns" | "lastEnd" | "lastMachines" | "lastBench"> & Partial<JobRunFacts> = runFacts
    ? { hasRuns: false, lastEnd: null, lastMachines: [], lastBench: false }
    : { hasRuns: true, lastEnd: benchByJob.get(job.id)?.end_reason ?? null, lastMachines: [], lastBench: benchPaused };
  const facts = runFacts?.get(job.id) ?? none;
  const full = playState(job, { viewer: false }, view, { ...facts, ...releaseFacts(facts, people) }, machineName);
  const state = offered ? full : { ...full, button: null };
  const busy = heldByOther(byMachine, job.id);
  const plan = (planned.get(job.id) ?? []).map((chip) => chip.machine_id);
  // What it last ran on: what the server still has open when a Pause is waiting on this device, else its latest closed runs.
  const open = server.machines.length > 0 || server.bench;
  const pick = picks.get(job.id) ?? defaultPick({
    planned: plan, lastMachines: open ? server.machines : facts.lastMachines, lastBench: open ? server.bench : facts.lastBench || benchPaused,
    resuming: state.kind === "paused" || state.kind === "stopped_admin" || state.kind === "stopped_override", busy,
  });
  return { view, state, status: runViewLabel(view, machineName) ?? state.status, paused: state.kind === "paused", benchPaused, pick, allPlannedBusy: plan.length > 0 && plan.every(busy) };
}

/**
 * `jobPlay` worked out at most once per job for these sources. A job whose answer is the same as last time gets the same object (`last` holds
 * those between draws), so its row is not drawn again because another job started.
 */
export function playReader(sources: PlaySources, offered: (jobId: string) => boolean, last: Map<string, JobPlay>): (job: WorkshopJob) => JobPlay {
  const done = new Map<WorkshopJob, JobPlay>();
  return (job) => {
    const known = done.get(job);
    if (known) return known;
    const next = jobPlay(job, sources, offered(job.id));
    const before = last.get(job.id);
    const play = before && JSON.stringify(before) === JSON.stringify(next) ? before : next;
    last.set(job.id, play);
    done.set(job, play);
    return play;
  };
}
