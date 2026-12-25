"use client";

/**
 * BOUNDARY (module 2, Job Board): one job on the board, as a row of the Table, a row of the List, or a card (Cards view, and every phone).
 * Inputs: `board`, what is the same for every row (the columns, the role, the machines and people to choose from, the press handlers), and what is this
 * job's own (its run, files, inspection, pick, whether it is ticked). Outputs: the markup, and presses through `board.act`.
 * Must not change:
 * - a row is drawn again only when one of its props changes (memo), so everything it shows is a prop, and `board` is made in one useMemo in the page.
 *   What changes for every row at once (a save under way, the machines in use) is read only by the buttons and pickers that show it (board-now). The handlers in `board.act` are always the newest (lib/jobs/use-latest-handlers);
 * - column order and keys (JOB_TABLE_COLUMNS), test ids, words, button order and touch sizes; the same facts in all three views;
 * - files and inspections that have not been read, or could not be, show as a dash: never as "None" or "Not inspected".
 */
import { type ChangeEvent, type ReactNode, Fragment, memo, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { CalendarDays, CheckCheck, ChevronRight, ClipboardList, Cog, FastForward, Loader2, Mail, PauseCircle, Play, Printer, RotateCcw, ShieldCheck, Truck, Unlock, Wrench } from "lucide-react";

import { canArchiveJob } from "@/components/jobs/archive-selected-jobs";
import { WhileSaving, useMachineUse } from "@/components/jobs/board-now";
import { CancelJobButton, type CancelRequest } from "@/components/jobs/cancel-order-button";
import { JobBoardCard, type JobBoardCardProps } from "@/components/jobs/job-board-card";
import { FileNames, InternalBadge, JobMachineChips, RelatedJobLinks } from "@/components/jobs/job-board-cells";
import { OutsourcedControls, OutsourcedStatus } from "@/components/jobs/outsourced-jobs";
import { ProblemTag } from "@/components/job-problems";
import { MachinePicker, type PickerMachine } from "@/components/machine-picker";
import { ArchiveButton } from "@/components/phase-filter";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { SelectBox } from "@/components/ui/select-box";
import { TableCell, TableRow } from "@/components/ui/table";
import type { ManualState } from "@/lib/archive";
import { fmtDateTime } from "@/lib/dates";
import { DEMO_MODE } from "@/lib/demo";
import { NAME_NOT_SET } from "@/lib/display-name";
import { type BoardInspection, inspectionSummary } from "@/lib/inspection";
import { type MachinePick, type StartStage, finishCheck, stageAfterStart } from "@/lib/job-actions";
import { type BoardFiles, type JobColumn, boardDescription, jobBoardFiles } from "@/lib/job-board-files";
import { canOfferJobDeliveryNote } from "@/lib/job-delivery-note";
import { canOfferJobDeliveryNoteWithoutOrder } from "@/lib/job-delivery-note-no-order";
import { earlyReleaseOffered, flowBadge, reopenCheck, reworkTag, stageLabel } from "@/lib/job-flow";
import type { JobMachineChip } from "@/lib/job-machine-plan";
import { isCancelledJob } from "@/lib/job-status";
import { DUE_LABEL, type JobState, type Show, dueLightOf, inDueScope, inRework, showJobDate as showDate } from "@/lib/jobs/board-filters";
import type { JobPlay } from "@/lib/jobs/board-play";
import { pressJob } from "@/lib/jobs/job-press";
import type { WorkshopJob } from "@/lib/jobs/row-to-job";
import { boardRowKey } from "@/lib/jobs/use-board-selection";
import { type BenchRow, type InUseRow, type PausedRow, isStale } from "@/lib/machine-runs";
import { type PeopleMap, UNKNOWN, cleanName, personName } from "@/lib/people";
import { cn } from "@/lib/utils";

/** What a row does when it is pressed. */
export type RowHandlers = {
  play: (job: WorkshopJob, chosen?: MachinePick) => void;
  pause: (job: WorkshopJob) => void;
  finish: (id: string) => void;
  tick: (rowKey: string, event: ChangeEvent<HTMLInputElement>) => void;
  toggleDetails: (id: string) => void;
  openPicker: (id: string | null) => void;
  pickMachines: (job: WorkshopJob, pick: MachinePick) => void;
  pickStage: (id: string, stage: StartStage) => void;
  assign: (job: WorkshopJob, userId: string | null) => void;
  releaseMachine: (row: InUseRow) => void;
  releaseEarly: (job: WorkshopJob) => void;
  cancel: (request: CancelRequest) => void;
  goToJob: (id: string) => void;
  inspect: (job: WorkshopJob) => void;
  reopen: (job: WorkshopJob) => void;
  rework: (job: WorkshopJob) => void;
  worksheet: (job: WorkshopJob) => void;
  machines: (job: WorkshopJob) => void;
  deliveryNote: (job: WorkshopJob) => void;
  send: (job: WorkshopJob) => void;
};

/** What is the same for every row. */
export type RowBoard = {
  jobColumns: JobColumn[];
  activeRole: JobBoardCardProps["activeRole"];
  me: string | undefined;
  /** Machines are added on the Machine Schedule (admin or office), unless that page is hidden from this person or the company. */
  canAddMachine: boolean;
  canManageArchive: boolean;
  setArchive: (id: string, state: ManualState | "auto") => Promise<void>;
  inspectOffered: boolean;
  people: PeopleMap;
  assignable: { user_id: string; display_name: string }[];
  /** By name, A to Z. */
  machinesByName: { id: string; name: string }[];
  machinesLoaded: boolean;
  machinesLoadError: boolean;
  isPhone: boolean;
  /** Each job's files, and the inspections, have been read. */
  filesRead: boolean;
  inspectionsRead: boolean;
  act: RowHandlers;
};

/** What is this job's own. */
export type JobRowProps = {
  job: WorkshopJob;
  sectionKey: string;
  board: RowBoard;
  play: JobPlay;
  /** The run in words ("Running on Mill 1"); "" where the outsourced chip says it. */
  status: string;
  /** What is still waiting to reach the server ("Running on Mill 1, waiting to sync"). */
  waiting: string | null;
  /** Who is on it now, and its latest bench run and paused machine. */
  running: InUseRow[] | undefined;
  benchRow: BenchRow | undefined;
  pausedRow: PausedRow | undefined;
  /** lib/jobs/use-run-hours runTimers: one line each. */
  timers: string;
  chips: JobMachineChip[] | undefined;
  files: BoardFiles | undefined;
  relatedTo: WorkshopJob | undefined;
  relatedFrom: WorkshopJob[] | undefined;
  latestInspection: BoardInspection | undefined;
  hasRework: boolean;
  reworkNote: string;
  partsLine: string | null;
  cancelNote: string | null;
  tab: Exclude<Show, "all">;
  manualArchive: ManualState | undefined;
  stage: StartStage;
  starting: boolean;
  pickerOpen: boolean;
  selected: boolean;
  highlighted: boolean;
};

/** Touch sizes (coarse pointer): the workshop works with gloves, so Start / Finish are at least 64px high and every other control at least 48px. */
export function rowTouches(role: string | null | undefined) {
  const workshop = role === "workshop";
  return {
    primaryTouch: cn("min-h-12", workshop ? "pointer-coarse:h-16 pointer-coarse:min-w-16" : ""),
    boxTouch: cn("min-h-12", workshop ? "pointer-coarse:size-12" : ""),
    rowTouch: cn("min-h-12", workshop ? "pointer-coarse:h-12 pointer-coarse:min-w-12" : ""),
  };
}

const clockTime = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { timeZone: "Europe/London", hour: "2-digit", minute: "2-digit" });

/**
 * A job's status (Not started, Running, Waiting for inspection, Complete), its Rework tag and its due-date light: the same badges, words
 * and colours on the cards, the table and the list. `progress` (cards and table) is the plain run text after them while it adds something.
 */
export function JobStatusBadges({ job, progress, failedUndecided = false, compact = false, paused = false, wrap: wrapBadges = false, note }: { job: JobState; note: string | null; progress?: string; failedUndecided?: boolean; compact?: boolean; paused?: boolean; wrap?: boolean }) {
  const status = flowBadge(job, { paused });
  const tag = reworkTag(job, failedUndecided);
  const due = dueLightOf(job);
  // compact (List) and wrap (Table): a long badge ("Waiting for inspection") wraps inside a narrow cell instead of spilling out of it.
  const wrap = compact || wrapBadges ? "h-auto whitespace-normal text-left" : undefined;
  const showProgress = progress && inDueScope(job) && progress !== status.label;
  return (
    <span data-testid="job-status" className={cn("inline-flex min-w-0 flex-wrap items-center gap-1 text-xs font-semibold", compact ? "flex-col items-start gap-0.5" : "")}>
      <OutsourcedStatus jobId={job.id} className={wrap}><StatusBadge status={status.status} label={status.label} className={wrap} /></OutsourcedStatus>
      {tag ? <StatusBadge data-testid="rework-tag" status={tag.status} label={tag.label} className={wrap} /> : null}
      <ProblemTag jobId={job.id} className={wrap} />
      {due ? <StatusBadge data-testid="due-light" status={due} label={DUE_LABEL[due]} className={wrap} /> : null}
      {note ? <span data-testid="cancel-note" className="min-w-0 max-w-full basis-full whitespace-normal text-red-700 dark:text-red-400">{note}</span> : null}
      {showProgress ? <span data-testid="job-progress-text" className="min-w-0 max-w-full basis-full whitespace-normal font-normal text-slate-600 [overflow-wrap:anywhere] dark:text-slate-300">{`\u00b7 ${progress}`}</span> : null}
    </span>
  );
}

const NOT_OPENED: Parameters<typeof MachinePicker>[0]["paused"] = new Map();
/** The machine picker with the machines as they are used now; it can't be used while a change is being saved. */
function RowMachinePicker(props: Omit<Parameters<typeof MachinePicker>[0], "inUse" | "paused" | "disabled">) {
  const { inUse, paused } = useMachineUse();
  // Who paused each machine is only read inside the picker, and writing it out for every closed one takes a phone longer than drawing the rows.
  const [opened, setOpened] = useState(false);
  if (props.open && !opened) setOpened(true);
  return <WhileSaving>{(saving) => <MachinePicker {...props} inUse={inUse} paused={opened ? paused : NOT_OPENED} disabled={saving} />}</WhileSaving>;
}

/** The pieces the three views share. */
function rowParts(row: JobRowProps) {
  const { job, board, play, running, benchRow, pausedRow, chips, cancelNote, hasRework, reworkNote, partsLine, status, waiting, latestInspection } = row;
  const { act, activeRole, me } = board;
  const isViewer = activeRole === "viewer";
  const canSend = activeRole === "admin" || activeRole === "office";
  const { primaryTouch, boxTouch, rowTouch } = rowTouches(activeRole);

  const files = jobBoardFiles(job, row.files ? new Map([[job.id, row.files]]) : null);
  const noFiles = board.filesRead ? "None" : UNKNOWN;
  const inspectionNote = board.inspectionsRead ? inspectionSummary(latestInspection, Boolean(job.inspected_at)) : job.inspected_at ? "Inspected" : UNKNOWN;
  /** 081: the job's latest inspection failed with no disposition recorded (a fail made the older way): red until it is. */
  const failedUndecided = Boolean(latestInspection && latestInspection.result === "fail" && !latestInspection.disposition);
  const finish = finishCheck(job, { viewer: isViewer });
  /** Reopen (081): who may, with a reason; the server checks again (and refuses once it has gone out or been invoiced). */
  const canReopen = reopenCheck(job, { role: activeRole, me }).allowed;
  // From a sales order (the order's lines) or, for a job with no order, typed lines linked to the job and its customer (release 147).
  const offersDeliveryNote = !isCancelledJob(job) && (canOfferJobDeliveryNote(activeRole, job) || canOfferJobDeliveryNoteWithoutOrder(activeRole, job));

  /** Cancel order / Cancel job, or Put back (admin and office; the rules are in lib/jobs/cancel-order). */
  const cancelButton = (card = false) => (board.canManageArchive && !DEMO_MODE ? <WhileSaving>{(saving) => <CancelJobButton job={job} size={card ? "default" : "sm"} className={rowTouch} disabled={saving} onPress={act.cancel} />}</WhileSaving> : null);
  /** An admin's early release (081): with a reason; the server checks again and records it. */
  const releaseButton = (card = false) => (earlyReleaseOffered(job, activeRole)
    ? <WhileSaving>{(saving) => <Button size={card ? undefined : "sm"} variant="outline" className={rowTouch} disabled={saving} title="Let it go out before it passes inspection (admin, with a reason)" onClick={() => act.releaseEarly(job)}><FastForward className="size-4" /> Release early</Button>}</WhileSaving>
    : null);
  /** Archive / Unarchive (components/phase-filter, shared by every list): wrapped so its button is a 48px row target here only. */
  const archiveButton = (
    <span className="contents [&_button]:min-h-12"><ArchiveButton id={job.id} phase={row.tab === "archived" ? "archived" : "done"} manual={row.manualArchive} onSet={board.setArchive} /></span>
  );
  const relatedLinks = <RelatedJobLinks to={row.relatedTo} from={row.relatedFrom} onGoToJob={act.goToJob} />;

  /** Play (green outline) or Pause (solid amber) for one job (plan 2.1). Words always shown; "Starting..." while the server answers. */
  const playButton = (size: "sm" | "default") => <>{playOnly(size)}<OutsourcedControls job={job} /></>;
  const playOnly = (size: "sm" | "default") => {
    const { state, pick } = play;
    if (!state.button) return null;
    const needPick = state.button === "play" && !pick.bench && !pick.machines.length;
    const label = row.starting ? "Starting…" : needPick && play.allPlannedBusy ? "Pick a machine" : state.label;
    return (
      <WhileSaving>{(saving) => <Button size={size} variant={state.button === "pause" ? "pause" : "start"} data-testid="play-pause" data-state={state.kind} className={cn("px-3", saving || needPick ? "opacity-60" : "", primaryTouch)}
        aria-label={state.aria} aria-busy={row.starting || undefined} aria-disabled={needPick || undefined} title={needPick ? "Pick a machine (or No machine (bench)) in the Machine column" : state.aria}
        onClick={() => (state.button === "pause" ? act.pause(job) : act.play(job))}>
        {row.starting ? <Loader2 className="size-4 animate-spin" /> : state.button === "pause" ? <PauseCircle className="size-4" /> : <Play className="size-4" />}<span aria-hidden>{label}</span>
      </Button>}</WhileSaving>
    );
  };

  /** The machines to tick: this job's planned ones first, then the rest, each A to Z. */
  const pickerMachines = (): PickerMachine[] => {
    const plan = new Map((chips ?? []).map((chip) => [chip.machine_id, chip]));
    const choices = board.machinesByName.map((m) => ({ id: m.id, name: m.name, planned: plan.has(m.id), booked: Boolean(plan.get(m.id)?.booked) }));
    return [...choices.filter((m) => m.planned), ...choices.filter((m) => !m.planned)];
  };
  /**
   * The Machine column (plan 2.2): while running, every machine the job holds ("Mill, since 09:12"), an admin's Release on each, and Add;
   * on the bench "N/A (bench)"; otherwise the picker Play starts on (prefilled per R2.4). A viewer, or a finished job: text only.
   */
  const machineCell = (sheet = false) => {
    const { view, state } = play;
    const rows = running ?? [];
    const canPick = Boolean(state.button) && (activeRole === "admin" || activeRole === "office" || activeRole === "workshop");
    const timers = row.timers ? row.timers.split("\n") : [];
    const picker = (isRunning: boolean) => (
      <RowMachinePicker jobNo={job.job_no} jobId={job.id} machines={pickerMachines()} pick={play.pick} role={activeRole} loadFailed={board.machinesLoadError} loading={!board.machinesLoaded} canAddMachine={board.canAddMachine}
        running={isRunning} sheet={sheet} active={sheet === board.isPhone} open={row.pickerOpen} onOpenChange={(open) => act.openPicker(open ? job.id : null)}
        onChange={(pick) => act.pickMachines(job, pick)} onAdd={(ids) => act.play(job, { machines: ids, bench: false })} onStart={(chosen) => act.play(job, chosen)} touch="min-h-12"
        stage={stageAfterStart(job.stage, "machining") ? { value: row.stage, fromSetup: job.stage === "setup", onChange: (next) => act.pickStage(job.id, next) } : null} />
    );
    return (
      <div data-testid="machine-cell" className="min-w-0 max-w-full space-y-1 font-sans text-xs font-normal [overflow-wrap:anywhere]">
        {rows.length ? (
          <span data-testid="job-in-use" className="flex flex-wrap items-center gap-x-2 gap-y-1 font-semibold text-red-700 dark:text-red-400">
            {rows.map((run) => (
              <span key={run.run_id} className="inline-flex flex-wrap items-center gap-1" data-stale={isStale(run) ? "true" : undefined}>
                <span className="rounded-none bg-red-100 px-1.5 py-0.5 text-[11px] uppercase tracking-wide text-red-800 dark:bg-red-900/40 dark:text-red-200">In use</span>
                <span className="font-normal text-slate-700 dark:text-slate-200">{run.machine_name}, since {fmtDateTime(run.started_at)}{isStale(run) ? " (no Finish or Pause for 12 h+)" : ""}</span>
                {activeRole === "admin" ? <WhileSaving>{(saving) => <Button size="sm" variant="outline" className={cn("h-7 px-2 text-xs", rowTouch)} aria-label={`Release ${run.machine_name}`} title="Free this machine (the run ends now; recorded)" disabled={saving} onClick={() => act.releaseMachine(run)}><Unlock className="size-3.5" /> Release</Button>}</WhileSaving> : null}
              </span>
            ))}
          </span>
        ) : null}
        {rows.length ? (
          <span className="block space-y-0.5 font-medium text-slate-700 dark:text-slate-200">
            {timers.map((line) => <span key={line} data-testid="run-timer" className="block">{line}</span>)}
          </span>
        ) : null}
        {view.running && view.bench ? <span data-testid="machine-na" className="block font-semibold text-slate-700 dark:text-slate-200">N/A (bench)</span> : null}
        {view.running && view.bench && !rows.length && timers.length ? <span data-testid="run-timer" className="block font-medium text-slate-700 dark:text-slate-200">{timers[0]}</span> : null}
        {!view.running && play.benchPaused && !job.finished_at ? <span data-testid="machine-na" className="block text-slate-600 dark:text-slate-300">N/A (bench)</span> : null}
        {waiting ? <span data-testid="run-waiting" className="block font-medium text-amber-800 dark:text-amber-300">{waiting}</span> : null}
        {canPick ? picker(view.running) : null}
        <JobMachineChips job={job} chips={chips} />
        {!rows.length && !canPick && !chips?.length && !play.benchPaused ? <span className="text-slate-400">—</span> : null}
      </div>
    );
  };
  /**
   * The Operator column (plan 2.4): "You", the assignee's name or "Unassigned"; "On it now: Dave" when the person running it is someone
   * else; "Paused by Dave 12:05" while paused. Admin and office assign from a select; workshop takes or hands back their own job.
   */
  const operatorCell = () => {
    // Someone with no display name is still shown as assigned, never as a bare "—" (they are prompted to add a name).
    const named = job.assigned_to && job.assigned_to !== me ? personName(board.people, job.assigned_to) : null;
    const name = job.assigned_to ? (job.assigned_to === me ? "You" : named === UNKNOWN ? NAME_NOT_SET : named) : null;
    const canPick = (activeRole === "admin" || activeRole === "office") && !job.inspected_at && !isCancelledJob(job);
    const runners = [...new Set((running ?? []).filter((run) => run.operator_id && run.operator_id !== job.assigned_to).map((run) => run.operator_name ?? "someone"))];
    if (benchRow?.is_open && benchRow.operator_id && benchRow.operator_id !== job.assigned_to) runners.push(benchRow.operator_name ?? "someone");
    const pausedBy = play.paused && !play.view.waiting
      ? pausedRow ? `Paused by ${pausedRow.paused_by_name ?? pausedRow.operator_name ?? "someone"} ${clockTime(pausedRow.paused_at)}`
        : benchRow && !benchRow.is_open && benchRow.ended_at && benchRow.end_reason === "paused" ? `Paused ${clockTime(benchRow.ended_at)}` : null
      : null;
    return (
      <span data-testid="job-assignee" className="flex flex-wrap items-center gap-1 font-sans text-xs font-normal text-slate-600 dark:text-slate-300">
        {name ? <>Assigned to <span className="font-semibold text-ink" data-testid="job-operator">{name}</span></> : <span className="text-slate-400" data-testid="job-operator">Unassigned</span>}
        {canPick ? (
          <WhileSaving>{(saving) => <select aria-label={`Assign ${job.job_no}`} className="ml-1 min-h-12 max-w-full rounded-none border border-slate-300 bg-white px-1 py-0.5 text-xs dark:bg-slate-900" value={job.assigned_to ?? ""} disabled={saving} onChange={(event) => act.assign(job, event.target.value || null)}>
            <option value="">Unassigned</option>
            {board.assignable.map((person) => <option key={person.user_id} value={person.user_id}>{person.display_name}</option>)}
          </select>}</WhileSaving>
        ) : null}
        {activeRole === "workshop" && me && !job.inspected_at && !isCancelledJob(job) ? (
          job.assigned_to === me
            ? <WhileSaving>{(saving) => <Button size="sm" variant="outline" className={cn("h-7 px-2 text-xs", rowTouch)} disabled={saving} onClick={() => act.assign(job, null)}>Hand back</Button>}</WhileSaving>
            : <WhileSaving>{(saving) => <Button size="sm" variant="outline" className={cn("h-7 px-2 text-xs", rowTouch)} disabled={saving} onClick={() => act.assign(job, me)}>Take this job</Button>}</WhileSaving>
        ) : null}
        {runners.length ? <span data-testid="on-it-now" className="block w-full">On it now: {runners.join(", ")}</span> : null}
        {pausedBy ? <span data-testid="paused-by" className="block w-full">{pausedBy}</span> : null}
      </span>
    );
  };

  return {
    job, act, activeRole, isViewer, canSend, primaryTouch, boxTouch, rowTouch, files, noFiles, inspectionNote, failedUndecided, finish, canReopen, offersDeliveryNote, cancelButton, releaseButton, archiveButton,
    relatedLinks, playButton, machineCell, operatorCell, cancelNote, hasRework, reworkNote, partsLine, status, play, inspectOffered: board.inspectOffered, canManageArchive: board.canManageArchive, jobColumns: board.jobColumns,
    highlight: row.highlighted ? "ring-2 ring-brand ring-inset bg-amber-50 dark:bg-amber-900/30" : "",
  };
}

/** One job in the Table. */
export const JobTableRow = memo(function JobTableRow(row: JobRowProps) {
  const {
    job, act, activeRole, isViewer, canSend, primaryTouch, boxTouch, rowTouch, files, noFiles, inspectionNote, failedUndecided, finish, canReopen, offersDeliveryNote, cancelButton, releaseButton, archiveButton,
    relatedLinks, playButton, machineCell, operatorCell, cancelNote, hasRework, reworkNote, status, play, inspectOffered, canManageArchive, jobColumns, highlight,
  } = rowParts(row);
  // The cells keyed by the shared column list (lib/job-board-files), so a row renders exactly the headers shown.
  const tableCellsFor = (job: WorkshopJob): Record<string, ReactNode> => ({
    ref: (
      <TableCell className="font-mono font-semibold whitespace-normal"><span className="flex flex-wrap items-center gap-1">{job.job_no}{job.is_internal ? <InternalBadge /> : null}</span>{relatedLinks}</TableCell>
    ),
    customer: (
      <TableCell className="whitespace-normal"><span className="block break-words">{job.customer}</span></TableCell>
    ),
    description: (
      <TableCell className="whitespace-normal"><span data-testid="job-description" className="block break-words">{boardDescription(job.description, job.specification)}</span></TableCell>
    ),
    specification: (
      <TableCell className="whitespace-normal break-words text-xs text-slate-600 dark:text-slate-300">{job.specification || "None recorded"}</TableCell>
    ),
    drawings: (
      <TableCell className="whitespace-normal break-words text-xs text-brand"><FileNames names={files.drawings} empty={noFiles} testId="job-drawings" /></TableCell>
    ),
    attachments: (
      <TableCell className="whitespace-normal break-words text-xs text-slate-600 dark:text-slate-300"><FileNames names={files.attachments} empty={noFiles} testId="job-attachments" /></TableCell>
    ),
    stage: (
      <TableCell className="min-w-0 whitespace-normal break-words">{stageLabel(job.stage)}</TableCell>
    ),
    machine: (
      <TableCell className="whitespace-normal">{machineCell()}</TableCell>
    ),
    operator: (
      <TableCell className="whitespace-normal">{operatorCell()}</TableCell>
    ),
    due: (
      <TableCell className="min-w-0 whitespace-normal break-words"><span className="block"><CalendarDays className="mr-1 inline size-4" />{showDate(job.due_date) || DUE_LABEL.no_due_date}</span><JobStatusBadges job={job} note={cancelNote} progress={status} failedUndecided={failedUndecided} paused={play.paused} wrap /></TableCell>
    ),
    started: (
      <TableCell className="min-w-0 whitespace-normal break-words">{job.started_at ? fmtDateTime(job.started_at) : "Not started"}</TableCell>
    ),
    finished: (
      <TableCell className="min-w-0 whitespace-normal break-words">{job.finished_at ? fmtDateTime(job.finished_at) : "Not finished"}</TableCell>
    ),
    inspection: (
      <TableCell className="min-w-0 whitespace-normal break-words text-xs text-slate-600 dark:text-slate-300">{job.finished_at ? inspectionNote : "Not finished"}
        {reworkNote ? <span className="mt-1 block">Rework: {reworkNote}</span> : null}</TableCell>
    ),
    actions: (
      <TableCell className="whitespace-normal"><div className="flex flex-wrap items-center gap-2">
        {playButton("sm")}
        {finish.shown ? <WhileSaving>{(saving) => <Button size="sm" variant="finish" className={cn(primaryTouch, saving || !finish.enabled ? "opacity-50" : "")} aria-disabled={saving || !finish.enabled || undefined} title={finish.reason || "Finish"} onClick={() => (!finish.enabled ? toast.info(`${job.job_no}: ${finish.reason}`) : act.finish(job.id))}>{job.finished_at ? "Finished" : "Finish"}</Button>}</WhileSaving> : null}
        {isViewer || !inspectOffered || !job.finished_at || job.inspected_at || (inRework(job) && activeRole !== "admin") ? null : <WhileSaving>{(saving) => <Button size="sm" variant="outline" className={rowTouch} disabled={saving} onClick={() => act.inspect(job)}><ShieldCheck className="size-4 text-orange-600 dark:text-orange-400" /> Inspected</Button>}</WhileSaving>}
        {canReopen ? <WhileSaving>{(saving) => <Button size="sm" variant="outline" className={rowTouch} disabled={saving} onClick={() => act.reopen(job)}><RotateCcw className="size-4" /> Reopen</Button>}</WhileSaving> : null}
        {releaseButton()}
        {hasRework ? <Button size="sm" variant="outline" className={rowTouch} onClick={() => act.rework(job)}><Wrench className="size-4" /> Rework</Button> : null}
        <Button size="sm" variant="outline" className={rowTouch} onPointerDown={() => pressJob(job.id)} onClick={() => act.worksheet(job)}><ClipboardList className="size-4" /> Worksheet</Button>
        {isViewer || isCancelledJob(job) ? null : <Button size="sm" variant="outline" className={rowTouch} aria-label={`Machines for ${job.job_no}`} onClick={() => act.machines(job)}><Cog className="size-4" /> Machines</Button>}
        <Button asChild size="sm" variant="outline" className={rowTouch}><Link href={`/jobs/${job.id}/print`} prefetch={false}><Printer className="size-4" /> Print</Link></Button>
        {offersDeliveryNote ? <Button size="sm" variant="outline" className={rowTouch} onClick={() => act.deliveryNote(job)}><Truck className="size-4" /> Delivery note</Button> : null}
        {canSend && !isCancelledJob(job) ? <WhileSaving>{(saving) => <Button size="sm" className={cn("bg-brand text-brand-ink", rowTouch)} disabled={saving} onClick={() => act.send(job)}><Mail className="size-4" /> Send</Button>}</WhileSaving> : null}
        {canManageArchive && canArchiveJob(job) ? archiveButton : null}
        {cancelButton()}
      </div></TableCell>
    ),
  });
  return (
    <TableRow data-job-id={job.id} data-highlighted={row.highlighted ? "true" : undefined} className={highlight}>
      <TableCell><SelectBox boxClassName={boxTouch} aria-label={`Select ${job.job_no}`} checked={row.selected} onChange={(event) => act.tick(boardRowKey(row.sectionKey, job.id), event)} /></TableCell>
      {((cells) => jobColumns.map((column) => <Fragment key={column.key}>{cells[column.key]}</Fragment>))(tableCellsFor(job))}
    </TableRow>
  );
});

/** One job in the List: a compact row, and its details (progress, parts, cancel, release and archive) when opened. */
export const JobListRow = memo(function JobListRow({ expanded: open, ...row }: JobRowProps & { expanded: boolean }) {
  const {
    job, act, activeRole, isViewer, canSend, primaryTouch, boxTouch, rowTouch, files, noFiles, inspectionNote, failedUndecided, finish, canReopen, offersDeliveryNote, cancelButton, releaseButton, archiveButton,
    relatedLinks, playButton, machineCell, operatorCell, cancelNote, hasRework, reworkNote, partsLine, status, play, inspectOffered, canManageArchive, jobColumns, highlight,
  } = rowParts(row);
  /** A row action: icon plus its word on every screen, so no action is named only by a hover tooltip (the name is there for screen readers too). */
  // A disabled tap (or Enter on it) says why: aria-disabled + a toast with the reason, not the hover title alone.
  // `waits`: it can't be used while a change is being saved either.
  const rowAction = ({ label: text, title, icon, variant = "outline", className, disabled = false, waits = false, onPress, onClick, primary }: { label: string; title: string; icon: ReactNode; variant?: "start" | "finish" | "outline" | "default"; className?: string; disabled?: boolean; waits?: boolean; onPress?: () => void; onClick: () => void; primary?: boolean }) => {
    const button = (off: boolean) => (
      <Button size="sm" variant={variant} className={cn("px-3", off ? "opacity-50" : "", className, primary ? primaryTouch : rowTouch)} title={title} aria-label={text} aria-disabled={off || undefined} onPointerDown={onPress} onClick={() => (off ? toast.info(title) : onClick())}>{icon}<span aria-hidden>{text}</span></Button>
    );
    return waits ? <WhileSaving>{(saving) => button(saving || disabled)}</WhileSaving> : button(disabled);
  };
  const listCellsFor = (job: WorkshopJob): Record<string, ReactNode> => ({
    ref: (
      <TableCell className="font-mono font-semibold whitespace-normal"><span data-testid="job-no-cell" className="flex min-w-0 flex-wrap items-center gap-x-1"><span className="min-w-0 [overflow-wrap:anywhere]" title={job.job_no}>{job.job_no}</span>{job.is_internal ? <InternalBadge /> : null}</span>{relatedLinks}</TableCell>
    ),
    customer: (
      <TableCell className="whitespace-normal"><span className="block break-words">{job.customer}</span></TableCell>
    ),
    description: (
      <TableCell className="whitespace-normal"><span className="block break-words text-slate-600 dark:text-slate-300">{boardDescription(job.description, job.specification)}</span></TableCell>
    ),
    specification: (
      <TableCell className="whitespace-normal break-words text-xs text-slate-600 dark:text-slate-300">{job.specification || "None recorded"}</TableCell>
    ),
    drawings: (
      <TableCell className="whitespace-normal break-words text-xs text-brand"><FileNames names={files.drawings} empty={noFiles} testId="job-drawings" /></TableCell>
    ),
    attachments: (
      <TableCell className="whitespace-normal break-words text-xs text-slate-600 dark:text-slate-300"><FileNames names={files.attachments} empty={noFiles} testId="job-attachments" /></TableCell>
    ),
    stage: (
      <TableCell className="whitespace-normal"><span className="block min-w-0 truncate break-words">{stageLabel(job.stage)}</span><span data-testid="job-progress" className="block min-w-0 [overflow-wrap:anywhere] text-xs text-slate-500 dark:text-slate-400">{status}</span></TableCell>
    ),
    machine: (
      <TableCell className="whitespace-normal">{machineCell()}</TableCell>
    ),
    operator: (
      <TableCell className="whitespace-normal">{operatorCell()}</TableCell>
    ),
    due: (
      <TableCell data-testid="due-status-cell" className="whitespace-normal"><span className="flex min-w-0 flex-col items-start gap-0.5">{job.due_date ? <span className="block whitespace-nowrap font-medium">{showDate(job.due_date)}</span> : null}<JobStatusBadges job={job} note={cancelNote} failedUndecided={failedUndecided} compact paused={play.paused} /></span></TableCell>
    ),
    started: (
      <TableCell className="min-w-0 whitespace-normal break-words">{job.started_at ? fmtDateTime(job.started_at) : "Not started"}</TableCell>
    ),
    finished: (
      <TableCell className="min-w-0 whitespace-normal break-words">{job.finished_at ? fmtDateTime(job.finished_at) : "Not finished"}</TableCell>
    ),
    inspection: (
      <TableCell className="min-w-0 whitespace-normal break-words text-xs text-slate-600 dark:text-slate-300">{job.finished_at ? inspectionNote : "Not finished"}
        {reworkNote ? <span className="mt-1 block">Rework: {reworkNote}</span> : null}</TableCell>
    ),
    actions: (
      <TableCell>
        <div className="flex flex-wrap justify-end gap-1 pointer-coarse:gap-2">
          {playButton("sm")}
          {finish.shown ? rowAction({ label: job.finished_at ? "Finished" : "Finish", variant: "finish", primary: true, title: job.finished_at ? `Finished ${fmtDateTime(job.finished_at)}` : finish.reason || "Finish", icon: <CheckCheck className="size-4" />, waits: true, disabled: !finish.enabled, onClick: () => act.finish(job.id) }) : null}
          {isViewer || (!inspectOffered && !job.inspected_at) ? null : rowAction({ label: "Inspected", title: job.inspected_at ? `Inspected ${fmtDateTime(job.inspected_at)}${job.inspected_by ? ` by ${cleanName(job.inspected_by) ?? UNKNOWN}` : ""}` : inRework(job) ? (activeRole === "admin" ? "In rework: an admin can record a concession" : "In rework: finish the rework first") : job.finished_at ? "Record inspection" : "Finish the job first", icon: <ShieldCheck className="size-4 text-orange-600 dark:text-orange-400" />, waits: true, disabled: !job.finished_at || Boolean(job.inspected_at) || (inRework(job) && activeRole !== "admin"), onClick: () => act.inspect(job) })}
          {canReopen ? rowAction({ label: "Reopen", title: "Reopen: back to Running, with a reason", icon: <RotateCcw className="size-4" />, waits: true, onClick: () => act.reopen(job) }) : null}
          {hasRework ? rowAction({ label: "Rework", title: inRework(job) ? "Rework: open the failed inspection's rework" : "Rework history", icon: <Wrench className="size-4" />, onClick: () => act.rework(job) }) : null}
          {rowAction({ label: "Worksheet", title: "Worksheet", icon: <ClipboardList className="size-4" />, onPress: () => pressJob(job.id), onClick: () => act.worksheet(job) })}
          {isViewer || isCancelledJob(job) ? null : rowAction({ label: "Machines", title: "Machines and hours", icon: <Cog className="size-4" />, onClick: () => act.machines(job) })}
          <Button asChild size="sm" variant="outline" className={cn("px-3", rowTouch)}><Link href={`/jobs/${job.id}/print`} prefetch={false} aria-label="Print"><Printer className="size-4" /><span aria-hidden>Print</span></Link></Button>
          {offersDeliveryNote ? rowAction({ label: "Delivery note", title: "Make a delivery note from this job", icon: <Truck className="size-4" />, onClick: () => act.deliveryNote(job) }) : null}
          {canSend && !isCancelledJob(job) ? rowAction({ label: "Send", title: "Send to workshop", icon: <Mail className="size-4" />, variant: "default", className: "bg-brand text-brand-ink", waits: true, onClick: () => act.send(job) }) : null}
        </div>
      </TableCell>
    ),
  });
  const listCells = listCellsFor(job);
  const canRelease = earlyReleaseOffered(job, activeRole);
  return (
    <>
      <TableRow data-job-id={job.id} data-highlighted={row.highlighted ? "true" : undefined} className={highlight}>
        <TableCell><SelectBox boxClassName={boxTouch} aria-label={`Select ${job.job_no}`} checked={row.selected} onChange={(event) => act.tick(boardRowKey(row.sectionKey, job.id), event)} /></TableCell>
        <TableCell className="px-0"><Button size="icon-sm" variant="ghost" className={boxTouch} aria-expanded={open} aria-label={`${open ? "Hide" : "Show"} details for ${job.job_no}`} onClick={() => act.toggleDetails(job.id)}><ChevronRight className={`size-4 transition-transform ${open ? "rotate-90" : ""}`} /></Button></TableCell>
        {jobColumns.map((column) => <Fragment key={column.key}>{listCells[column.key]}</Fragment>)}
      </TableRow>
      {open ? (
        <TableRow className="bg-slate-50/70 dark:bg-white/5">
          <TableCell />
          <TableCell colSpan={jobColumns.length + 1} className="whitespace-normal text-xs text-slate-600 dark:text-slate-300">
            {/* Held at the left like the job number, so it shows without scrolling the wide table sideways. */}
            <div className="sticky left-12 grid w-fit max-w-xl gap-2 pointer-coarse:left-18">
            <dl className="flex flex-wrap gap-x-6 gap-y-1">
              <div><dt className="field-label inline">Progress: </dt><dd className="inline">{status}</dd></div>
              {partsLine ? <div><dt className="field-label inline">Parts logged: </dt><dd className="inline font-semibold tabular-nums" data-testid="job-parts">{partsLine}</dd></div> : null}
            </dl>
            <div className="flex flex-wrap gap-2 empty:hidden">
              {cancelButton()}
              {canRelease ? releaseButton() : null}
              {canManageArchive && canArchiveJob(job) ? archiveButton : null}
            </div>
            </div>
          </TableCell>
        </TableRow>
      ) : null}
    </>
  );
});

/** One job as a card. `sheet`: on a phone, where the machine picker opens as a sheet. */
export const JobCardRow = memo(function JobCardRow({ sheet = false, ...row }: JobRowProps & { sheet?: boolean }) {
  const {
    job, act, activeRole, isViewer, canSend, primaryTouch, boxTouch, rowTouch, files, noFiles, inspectionNote, failedUndecided, finish, canReopen, offersDeliveryNote, cancelButton, releaseButton, archiveButton,
    relatedLinks, playButton, machineCell, operatorCell, cancelNote, hasRework, reworkNote, partsLine, status, play, inspectOffered, canManageArchive, jobColumns, highlight,
  } = rowParts(row);
  /** A Cards field shows when its column does (locked columns always). */
  const fieldOn = (key: string) => jobColumns.some((column) => column.key === key);
  return (
    <JobBoardCard
      job={job}
      activeRole={activeRole}
      highlighted={row.highlighted}
      highlightClassName={highlight}
      selected={row.selected}
      isViewer={isViewer}
      inspectOffered={inspectOffered}
      canSend={canSend}
      canManageArchive={canManageArchive}
      canReopen={canReopen}
      hasRework={hasRework}
      offerDeliveryNote={offersDeliveryNote}
      finish={finish}
      boxTouch={boxTouch}
      primaryTouch={primaryTouch}
      rowTouch={rowTouch}
      statusBadges={<JobStatusBadges job={job} note={cancelNote} progress={status} failedUndecided={failedUndecided} paused={play.paused} />}
      relatedLinks={relatedLinks}
      playButton={playButton("default")}
      releaseButton={releaseButton(true)}
      archiveButton={archiveButton}
      cancelButton={cancelButton(true)}
      onToggleSelected={(id, event) => act.tick(boardRowKey(row.sectionKey, id), event)}
      onAskFinish={act.finish}
      onInspect={act.inspect}
      onReopen={act.reopen}
      onRework={act.rework}
      onWorksheet={act.worksheet}
      onMachines={act.machines}
      onDeliveryNote={act.deliveryNote}
      onSend={act.send}
    >
      {/* Captions: a stacked card has no table header to say which value is which. */}
      <dl className="grid grid-cols-2 gap-x-3 gap-y-2 text-sm">
        {fieldOn("customer") ? <div className="col-span-2 min-w-0"><dt className="label-mono field-caption">Customer</dt><dd className="flex flex-wrap items-center gap-2 break-words">{job.customer}{job.is_internal ? <InternalBadge /> : null}</dd></div> : null}
        {fieldOn("description") ? <div className="col-span-2 min-w-0"><dt className="label-mono field-caption">Description</dt><dd className="break-words text-slate-600">{boardDescription(job.description, job.specification)}</dd></div> : null}
        {fieldOn("specification") ? <div className="col-span-2 min-w-0"><dt className="label-mono field-caption">Specification</dt><dd className="break-words text-xs text-slate-600">{job.specification || "None recorded"}</dd></div> : null}
        {fieldOn("drawings") ? <div className="col-span-2 min-w-0"><dt className="label-mono field-caption">Drawings</dt><dd className="break-words text-xs text-brand"><FileNames names={files.drawings} empty={noFiles} testId="job-drawings" /></dd></div> : null}
        {fieldOn("attachments") ? <div className="col-span-2 min-w-0"><dt className="label-mono field-caption">Attachments</dt><dd className="break-words text-xs text-slate-600"><FileNames names={files.attachments} empty={noFiles} testId="job-attachments" /></dd></div> : null}
        {fieldOn("stage") ? <div className="col-span-2 min-w-0"><dt className="label-mono field-caption">Stage</dt><dd className="break-words">{stageLabel(job.stage)}</dd></div> : null}
        {fieldOn("machine") ? <div className="col-span-2 min-w-0"><dt className="label-mono field-caption">Machine</dt><dd className="break-words">{machineCell(sheet)}</dd></div> : null}
        {fieldOn("operator") ? <div className="col-span-2 min-w-0"><dt className="label-mono field-caption">Operator</dt><dd className="break-words">{operatorCell()}</dd></div> : null}
        {fieldOn("due") ? <div className="col-span-2 min-w-0"><dt className="label-mono field-caption">Due</dt><dd className="break-words">{showDate(job.due_date) || DUE_LABEL.no_due_date}</dd></div> : null}
        {fieldOn("started") ? <div className="min-w-0"><dt className="label-mono field-caption">Started</dt><dd className="break-words text-xs">{job.started_at ? fmtDateTime(job.started_at) : "Not started"}</dd></div> : null}
        {fieldOn("finished") ? <div className="min-w-0"><dt className="label-mono field-caption">Finished</dt><dd className="break-words text-xs">{job.finished_at ? fmtDateTime(job.finished_at) : "Not finished"}</dd></div> : null}
        {fieldOn("inspection") ? <div className="col-span-2 min-w-0"><dt className="label-mono field-caption">Inspection</dt><dd className="break-words text-xs">{job.finished_at ? inspectionNote : "Not finished"}</dd></div> : null}
        {partsLine ? <div className="col-span-2 min-w-0"><dt className="label-mono field-caption">Parts logged</dt><dd className="break-words text-xs font-semibold tabular-nums" data-testid="job-parts">{partsLine}</dd></div> : null}
        {reworkNote ? <div className="col-span-2 min-w-0"><dt className="label-mono field-caption">Rework</dt><dd className="break-words text-xs">{reworkNote}</dd></div> : null}
      </dl>
    </JobBoardCard>
  );
});
