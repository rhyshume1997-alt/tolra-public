/**
 * Inputs: WorkshopJob rows, filter selections (due light, stage, show tab, job type), and machine/file lookup maps.
 * Outputs: typed filter/status classifiers, board metrics, machine-grouped sections, demo rows, and export row objects.
 * Must not change: due-light classification rules, phase classification (complete -> done else active), and export column keys/labels.
 */
import { fmtDate, fmtDateTime } from "@/lib/dates";
import { DEMO_MODE } from "@/lib/demo";
import { isInRework } from "@/lib/job-actions";
import { type BoardFiles, jobBoardFiles } from "@/lib/job-board-files";
import { flowBadge, jobStatusOf, reworkTag, stageLabel } from "@/lib/job-flow";
import { DUE_CHIPS, hasRequiredDate, isCancelledJob } from "@/lib/job-status";
import { groupJobsByMachine } from "@/lib/machine-runs";
import type { WorkshopJob } from "@/lib/jobs/row-to-job";

export const JOB_FILTER_LABELS: Record<string, string> = {
  overdue: "Jobs past their required date",
  "awaiting-inspection": "Jobs waiting for inspection",
  "complete-unbilled": "Complete jobs not yet fully despatched or invoiced",
  problems: "Jobs with a problem reported",
};

export type JobType = "all" | "customer" | "internal";

export type JobState = {
  id?: string;
  started_at?: string;
  finished_at?: string;
  inspected_at?: string;
  due_date?: string;
  status: string;
  stage?: string;
  cancelled?: boolean;
};

/**
 * The due-date light (On time, At risk, Late, No due date): for Not started and Running jobs only, the jobs the due-date chips
 * count. A job waiting for inspection or Complete shows its status alone. Always shown with its word, never colour alone.
 */
export type DueLight = (typeof DUE_CHIPS)[number]["value"];
export const DUE_LABEL = Object.fromEntries(DUE_CHIPS.map((chip) => [chip.value, chip.label])) as Record<DueLight, string>;

export type Show = "active" | "done" | "archived" | "all";

/**
 * The selection bar on a phone (below sm): the shared toolbar (components/list-toolbar) laid out in three columns, its buttons'
 * words wrapping inside them (each at least 48px tall, taller if its words need three lines; the workshop's Finish Selected keeps
 * its 64px on a touch screen), and the reason Finish Selected is off on a row of its own.
 */
export const SELECTION_BAR_PHONE = [
  "max-sm:[&_[role=toolbar]]:grid max-sm:[&_[role=toolbar]]:grid-cols-3 max-sm:[&_[role=toolbar]]:items-center",
  "max-sm:[&_[role=toolbar]>button]:h-auto max-sm:[&_[role=toolbar]>button]:px-2 max-sm:[&_[role=toolbar]>button]:py-1 max-sm:[&_[role=toolbar]>button]:text-center max-sm:[&_[role=toolbar]>button]:leading-tight max-sm:[&_[role=toolbar]>button]:whitespace-normal",
  "max-sm:[&_[data-testid=finish-blocked]]:col-span-full",
].join(" ");

// Sample rows. Only ever used when DEMO_MODE is on; real tenants start empty and trust the database.
export const DEMO_JOBS: WorkshopJob[] = [
  { id: "1", job_no: "JNR-J-218", customer: "Aerospace Components", description: "Titanium brackets", stage: "machining", due_date: "2026-05-14", value: 8400, status: "on_track", started_at: "2026-05-14T07:15:00Z", specification: "Ti-6Al-4V Grade 5, 50 units, milled pockets, deburr all edges, inspect first-off.", drawings: ["ACL-BRACKET-REV3.pdf", "MATERIAL-SPEC-TI-G5.pdf"] },
  { id: "2", job_no: "JNR-J-219", customer: "Industrial Systems", description: "Aluminium plates", stage: "setup", due_date: "2026-05-18", value: 15600, status: "on_track", specification: "6082 aluminium, saw cut blanks, face both sides, drill M8 pattern.", drawings: ["ISL-PLATE-2026-04.pdf"] },
  { id: "3", job_no: "JNR-J-220", customer: "Precision Engineering", description: "SS shafts", stage: "inspection", due_date: "2026-05-12", value: 6200, status: "at_risk", started_at: "2026-05-13T08:10:00Z", finished_at: "2026-05-14T10:40:00Z", specification: "316 stainless shafts, turn to tolerance, polish bearing faces.", drawings: ["PEG-SHAFT-316.pdf"] },
];

export async function loadDemoJobs(): Promise<WorkshopJob[]> {
  if (!DEMO_MODE) return [];
  const { JNR_TEST_JOBS } = await import("@/lib/jnr-test-data");
  return [
    ...JNR_TEST_JOBS.map((job): WorkshopJob => ({ id: job.id, job_no: job.jobNo, customer: job.customer, description: job.description, stage: job.stage, due_date: job.dueDate, value: job.value, status: job.status, specification: job.specification, drawings: [], customer_po: job.customerPo, date_received: job.dateReceived, date_required: job.dateRequired, quote_ref: job.quoteRef, quantity_required: job.quantityRequired, drawing_no: job.drawingNo })),
    ...DEMO_JOBS,
  ];
}

/** A failed inspection holds the job in the rework stage (migration 037) until the rework is finished and it is inspected again. */
export const inRework = (job: JobState) => isInRework(job);

export const inDueScope = (job: JobState) => {
  if (isCancelledJob(job)) return false; // Nothing is due on a cancelled job.
  const status = jobStatusOf(job);
  return status === "not_started" || status === "running";
};

export function dueLightOf(job: JobState): DueLight | null {
  if (!inDueScope(job)) return null;
  if (!hasRequiredDate(job)) return "no_due_date";
  return job.status === "overdue" || job.status === "at_risk" ? job.status : "on_track";
}

/** Where a job sits on the Show tabs: Open (Not started, Running, Waiting for inspection) or Complete (archived is worked out separately). */
export const phaseOf = (job: JobState): "active" | "done" => (jobStatusOf(job) === "complete" ? "done" : "active");

export function formatStageLabel(value: string): string {
  return value.replaceAll("_", " ").replace(/\b\w/g, (char) => char.toUpperCase());
}

/** Dates come from the database as ISO text; show them in UK format. */
export const showJobDate = (value?: string) => (value ? fmtDate(value) : "");

const AVG_DAY_MS = 86_400_000;

export function averageJobDays(jobs: WorkshopJob[]): number | null {
  const durations = jobs
    .map((job) => (job.started_at && job.finished_at ? new Date(job.finished_at).getTime() - new Date(job.started_at).getTime() : NaN))
    .filter((ms) => Number.isFinite(ms) && ms >= 0);
  if (!durations.length) return null;
  return durations.reduce((sum, ms) => sum + ms, 0) / durations.length / AVG_DAY_MS;
}

export type JobBoardSection = { key: string; title: string; jobs: WorkshopJob[] };

/** Groups visible jobs into a single board section or by planned + active machines. */
export function buildJobBoardSections(
  groupBy: "none" | "machine",
  visible: WorkshopJob[],
  machinesFor: (job: WorkshopJob) => Array<{ machine_id: string; name: string }>,
): JobBoardSection[] {
  if (groupBy !== "machine") return [{ key: "all", title: "", jobs: visible }];
  return groupJobsByMachine(visible, machinesFor);
}

/** Formats visible/selected jobs for CSV, Excel, Word, and PDF exports with identical status wording to the board. */
export function buildJobExportRows(
  jobs: WorkshopJob[],
  opts: {
    filesByJob: Map<string, BoardFiles> | null;
    isPaused: (job: WorkshopJob) => boolean;
    failedUndecided: (job: WorkshopJob) => boolean;
    problemIds: ReadonlySet<string>;
  },
) {
  return jobs.map((job) => ({
    "Job No": job.job_no,
    Customer: job.customer,
    Description: job.description,
    Specification: job.specification,
    Drawings: jobBoardFiles(job, opts.filesByJob).drawings.join(", "),
    Stage: stageLabel(job.stage),
    Due: showJobDate(job.due_date) || DUE_LABEL.no_due_date,
    Started: job.started_at ? fmtDateTime(job.started_at) : "Not started",
    Finished: job.finished_at ? fmtDateTime(job.finished_at) : "Not finished",
    Status: [
      flowBadge(job, { paused: opts.isPaused(job) }).label,
      reworkTag(job, opts.failedUndecided(job))?.label,
      dueLightOf(job) ? DUE_LABEL[dueLightOf(job)!] : null,
      opts.problemIds.has(job.id) ? "Problem" : null,
    ].filter(Boolean).join(", "),
  }));
}
