"use client";

/**
 * Inputs: signed-in user/role, org settings, and live Supabase workshop tables/RPCs.
 * Outputs: interactive Job Board route delegating filters, data loading, status updates, rows, cards and dialogs to `lib/jobs/*` and `components/jobs/*`.
 * Must not change: protected board semantics, column order (`JOB_TABLE_COLUMNS`), no bulk Start, bulk Archive only for jobs whose own Archive button is offered, outsourced job controls, and PDF warm/export entry points.
 * The rows are drawn a page at a time (lib/jobs/use-drawn-rows): counts, Select all, print, export and bulk actions always use every listed job (`visible`, `sections`), never `rows.drawn`.
 */

import { LoadingState } from "@/components/ui/premium";
import { BoardNow, type MachineUse } from "@/components/jobs/board-now";
import { BoardUpdatingNote, BoardWorkArea } from "@/components/jobs/board-refresh";
import { JobsRedesign, JobsSecondaryFilters, type JobsViewProps } from "@/components/jobs/jobs-redesign";
import { JobLookup } from "@/components/jobs/job-lookup";
import { ArchiveSelectedJobs } from "@/components/jobs/archive-selected-jobs";
import type { CancelRequest } from "@/components/jobs/cancel-order-button";
import { type JobRowProps, type RowBoard, type RowHandlers, JobCardRow, JobListRow, JobTableRow, rowTouches } from "@/components/jobs/job-board-row";
import { BOARD_ON_DEMAND, CancelOrderDialog, ReleaseEarlyDialog, ReopenJobDialog } from "@/components/jobs/job-board-online-dialogs";
import { AfterFirstDraw } from "@/components/ui/after-first-draw";
import { JobsPaginationBar } from "@/components/jobs/jobs-pagination";
import { warmWhenIdle } from "@/components/ui/on-demand";
import { BulkFinishConfirmDialog, DiscardWorksheetDialog, JobDeliveryNoteDialog, ReleaseMachineDialog, SendJobToWorkshopDialog, WorksheetBenchNote } from "@/components/jobs/job-board-dialogs";
import { useCompanyUiSwitch } from "@/lib/use-company-ui-switch";
import { StatTile } from "@/components/stat-tile";
import { COLOUR_CLASSES } from "@/lib/status-colours";
import { ActivityPanel } from "@/components/activity-panel";
import { BoughtInProfit } from "@/components/bought-in-profit";
import { JobOpeningProvider } from "@/components/jobs/job-opening";
import { JobMarginCard } from "@/components/jobs/job-margin-card";
import { type CSSProperties, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Plus } from "lucide-react";

import { BOARD_KPI_LABEL, BOARD_TABLE_HEADINGS, BoardFilterRow, BoardHeading } from "@/components/board-heading";
import { ColumnToggle } from "@/components/column-toggle";
import { FilterBar } from "@/components/filter-bar";
import { ListToolbar } from "@/components/list-toolbar";
import { ViewSwitcher } from "@/components/view-switcher";
import { useIsPhone, useViewMode } from "@/lib/view-mode";
import { useArchive } from "@/lib/archive";
import { Button } from "@/components/ui/button";
import { SelectBox } from "@/components/ui/select-box";
import { cn } from "@/lib/utils";
import { linkedJobId } from "@/lib/job-link";
import { type BulkKind, DEFAULT_START_STAGE, bulkDisabledReason, type MachinePick, type StartStage, canPauseRole, finishCheck, finishPatch, groupByPatch, planBulk, runViewLabel } from "@/lib/job-actions";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { InspectionDialog } from "@/components/inspection-dialog";
import { ReworkDialog } from "@/components/rework-dialog";
import { JobWorksheetForm } from "@/components/job-worksheet-form";
import { JobDrawingRevision } from "@/components/job-drawing-revision";
import { NewJobDialog } from "@/components/new-job-dialog";
import { JobMachinesDialog } from "@/components/job-machines-dialog";
import { type JobMachineChip } from "@/lib/job-machine-plan";
import { PausedMachineDialog } from "@/components/paused-machine-dialog";
import { type BenchRow, type InUseRow, type JobRunFacts, type PausedRow, type RunStartAnswer, SERVER_UPGRADE_REASON, benchAfter, benchRows, inUseRows, indexInUse, isServerTooOld, missingRunsReason, newClientOpId, pausedAckPayload, pausedFor, pausedRows, requestedRunsPresent, runFactsByJob, runRefusal } from "@/lib/machine-runs";
import { conflictEntries, pendingEntries, rejectedEntries, setReplayMachineNames, type OutboxEntry, type RunPauseOp, type RunStartOp } from "@/lib/offline/outbox";
import { offlineScope } from "@/lib/offline/scope";
import { onSyncComplete, runStartArgs } from "@/lib/offline/sync";
import { type PeopleMap, personName } from "@/lib/people";
import { canReadUsernames, loadCompanyPeople } from "@/lib/company-people";
import { JobPhotos } from "@/components/job-photos";
import { auditEvent } from "@/lib/audit";
import { cleanName } from "@/lib/people";
import { jobsEmptyHint } from "@/lib/empty-hints";
import { NAME_NOT_SET } from "@/lib/display-name";
import { loadOfflineSnapshot, offlineSaver, queueOffline, reportOffline, saveOfflineSnapshot } from "@/lib/offline/scope";
import { isNetworkError } from "@/lib/offline/store";
import { ListFilterNotice, useListFilter } from "@/components/list-filter-notice";
import { unbilledJobsOf } from "@/lib/attention-load";
import { JobProblemsPanel, OpenProblemsTruncatedNotice, ProblemJobsContext } from "@/components/job-problems";
import { jobsWithProblems, loadOpenProblems } from "@/lib/job-problems";
import { jobMatchesFilter } from "@/lib/list-filter";
import { nowIso, toDateInput } from "@/lib/dates";
import { DUE_CHIPS, formatAverageJobTime, isCancelledJob, jobMatchesStatus } from "@/lib/job-status";
import { DEMO_MODE } from "@/lib/demo";
import { EXPORT_TITLES, exportRows, exportSpreadsheet } from "@/lib/export-records";
import { warmPdfExport } from "@/lib/pdf-warm";
import { JOB_COLUMNS } from "@/lib/import-columns";
import { exportScopeRows, exportScopeTitle } from "@/lib/spreadsheet";
import { friendlyError } from "@/lib/friendly-error";
import { type BoardInspection, type RecordedInspection, inspectedActionOffered, latestByJob, loadCanInspect, loadInspections } from "@/lib/inspection";
import { JOB_STAGES, JOB_STATUS_LABELS, type JobStatusKey, STAGE_LABELS, confirmedFinishers, finishesLeftQueue, jobStatusOf, reworkTag, stageOf } from "@/lib/job-flow";
import { REWORK_STATUS_LABELS, type ReworkRecord, loadReworks, quantityText } from "@/lib/rework";
import { NO_PARTS, loadPartsDone, partsText, requiredParts, type PartsTotals } from "@/lib/job-parts";
import { ValidationError } from "@/lib/validation/schemas";
import { supabase } from "@/lib/supabase";
import { useSaving } from "@/lib/use-saving";
import { useNow } from "@/lib/use-now";
import { useUser } from "@/lib/use-user";
import { canOpenDestination } from "@/lib/destinations";
import { useOrgSettings } from "@/lib/org-settings";
import { type WorkshopJob, reopenedJob, rowToJob, worksheetJobOf } from "@/lib/jobs/row-to-job";
import { type BoardFiles, shownJobColumns, loadBoardJobFiles } from "@/lib/job-board-files";
import { useColumnVisibility } from "@/lib/org-settings";
import { FinishConfirm, OutsourcedPanel, OutsourcedProvider, useOutsourcedJobs } from "@/components/jobs/outsourced-jobs";
import { BatchTraceabilityButton } from "@/components/jobs/batch-traceability-button";
import {
  JOB_FILTER_LABELS,
  SELECTION_BAR_PHONE,
  type Show,
  averageJobDays,
  buildJobBoardSections,
  buildJobExportRows,
  formatStageLabel,
  inDueScope,
  inRework,
} from "@/lib/jobs/board-filters";
import { advanceJobStageRequest, loadActiveMachines, loadJobMachines, loadRunFacts, sendJobToWorkshopRequest } from "@/lib/jobs/board-data";
import { jobLookupOf, pickedJobLookup } from "@/lib/jobs/job-lookup";
import { heldByOther, jobBench, leftTheQueue, playReader, type JobPlay } from "@/lib/jobs/board-play";
import { boardTabOf, cancelNote, cancelledStillOn, countsAsOpen } from "@/lib/jobs/board-tab";
import { boardStartsAtTop } from "@/lib/jobs/board-early-read";
import { useBoardJobs } from "@/lib/jobs/use-board-jobs";
import { boardRowKey, useBoardSelection } from "@/lib/jobs/use-board-selection";
import { EVERY_JOB, useBoardView } from "@/lib/jobs/use-board-view";
import { JOBS_PAGE_SIZE, useDrawnRows } from "@/lib/jobs/use-drawn-rows";
import { keepEqual } from "@/lib/jobs/keep-equal";
import { useLatestHandlers } from "@/lib/jobs/use-latest-handlers";
import { runTimers, useRunHours } from "@/lib/jobs/use-run-hours";
import { type ReturnEvent, createReturnAsk } from "@/lib/access-recheck";
import { viewOwner } from "@/lib/kept-view";
import { inLookup } from "@/lib/list-lookup";
import { useListedTicks } from "@/lib/jobs/use-listed-ticks";
import { persistJobsStatusUpdate } from "@/lib/jobs/status-flows";

/** How long the later reads wait for who is on what, once the jobs are in. */
const LIVE_FIRST_MS = 1500;
/** How often an open board asks who is on which machine. */
const LIVE_EVERY_MS = 60_000;
type LiveAsk = { withPeople: boolean; unlessFresh: boolean };
const JOB_STATUS_KEYS = Object.keys(JOB_STATUS_LABELS) as JobStatusKey[];
const NO_JOBS: WorkshopJob[] = [];

export default function JobsPage() {
  const redesign = useCompanyUiSwitch("ui-jobs-v2:on");
  const { activeRole, profile, hiddenSections } = useUser();
  const orgSettings = useOrgSettings();
  // Who this visit's filters are kept for, and what the board is narrowed to (lib/jobs/use-board-view): Open jobs by default.
  const owner = viewOwner(profile);
  /** Opened by a tap on a link or by a refresh (never by Back): the page starts at its top. Asked before the board takes the read that says so. */
  const [tapped] = useState(boardStartsAtTop);
  // `refreshing`: the cards are the copy kept from the last visit, shown but inert until the server's rows are in (lib/jobs/use-board-jobs).
  // `part`: they are only the newest jobs, so nothing on the screen counts them or says that a job isn't there.
  const { jobs, loading, refreshing, part, loadError, loadJobs, changeJobs, boardChanged } = useBoardJobs(profile?.organization_id ?? null, owner);
  const [attempt, setAttempt] = useState(0);
  const { view: narrowed, changeView, jumpTo, jumped } = useBoardView(owner);
  const { show, statusTile, reworkOnly, jobType, statusFilters, stageFilters, groupBy, lookup } = narrowed;
  // /jobs?filter=overdue|awaiting-inspection (the dashboard's "View all"): only those jobs, whatever Show says.
  const [listFilter, clearListFilter] = useListFilter("jobs");
  const [newJobOpen, setNewJobOpen] = useState(false);
  // The machines each job runs on (job_machines, migrations 042/043): shown on every view, edited in a dialog.
  const [machinesByJob, setMachinesByJob] = useState<Map<string, JobMachineChip[]>>(new Map());
  const outsourced = useOutsourcedJobs(jobs, machinesByJob);
  const [machineJob, setMachineJob] = useState<WorkshopJob | null>(null);
  // Each job's drawings and attachments (job_files): shown on every view; the board works without them when they can't be read.
  const [filesByJob, setFilesByJob] = useState<Map<string, BoardFiles> | null>(null);
  // Live machine use and assignment (migration 044): who is on what now, the company's people by display name, the machines to start on.
  const [inUse, setInUse] = useState<InUseRow[]>([]);
  // Bench jobs (migration 046): each unfinished job's latest bench run (a run with no machine), for Pause and "Paused".
  const [bench, setBench] = useState<BenchRow[]>([]);
  const [people, setPeople] = useState<PeopleMap>({});
  const [assignable, setAssignable] = useState<{ user_id: string; display_name: string }[]>([]);
  const [machinesList, setMachinesList] = useState<{ id: string; name: string }[]>([]);
  /** The machines read failed (the picker then says so rather than "No machines set up yet"). */
  const [machinesLoadError, setMachinesLoadError] = useState(false);
  /** The machines read has finished once (a list, an offline copy, or a failure): until then an empty picker says "Loading machines…". */
  const [machinesLoaded, setMachinesLoaded] = useState(false);
  // Job Board Play/Pause (migration 049, plan R2.2, R2.3, R3.4): each job's run facts, the machines paused on another job, this device's
  // pending Starts and Pauses (folded into the board's state, so it survives a reload), the Machine column's picks, the Start in flight.
  const [runFacts, setRunFacts] = useState<Map<string, JobRunFacts> | null>(null);
  const [paused, setPaused] = useState<PausedRow[]>([]);
  const [pending, setPending] = useState<OutboxEntry[]>([]);
  const [picks, setPicks] = useState<Map<string, MachinePick>>(new Map());
  const [startingId, setStartingId] = useState<string | null>(null);
  // The stage Play moves a job to (Machining by default; Setup when chosen in the picker).
  const [stages, setStages] = useState<Map<string, StartStage>>(new Map());
  const [pickerFor, setPickerFor] = useState<string | null>(null);
  const [prompt, setPrompt] = useState<{ job: WorkshopJob; pick: MachinePick; rows: PausedRow[]; takeover: string[] } | null>(null);
  const jobsRef = useRef(jobs);
  useEffect(() => { jobsRef.current = jobs; }, [jobs]);
  const live = useMemo(() => indexInUse(inUse), [inUse]);
  // Counts up once per load, when the jobs read has ended and who is on what has been asked: the reads the first rows don't need start then.
  const [secondary, setSecondary] = useState(0);
  // The live run timer: one clock for the whole board (a minute), and the hours the running jobs work against.
  const now = useNow();
  const { bookings, plan: runPlan, refresh: refreshRunHours, onReturn: hoursOnReturn } = useRunHours(inUse, secondary > 0);
  const benchByJob = useMemo(() => new Map(bench.map((row) => [row.job_id, row])), [bench]);
  const benchRef = useRef<BenchRow[]>([]);
  useEffect(() => { benchRef.current = bench; }, [bench]);
  /** A change made on this device (offline): the board and its offline copy both follow. */
  const rememberBench = (update: (rows: BenchRow[]) => BenchRow[]) => {
    const next = update(benchRef.current);
    benchRef.current = next;
    setBench(next);
    void saveOfflineSnapshot("bench_runs", next);
  };
  /** Jobs whose Finish is queued on this device (only added to here; settled by confirmQueuedFinishes after a sync pass). */
  const queuedFinishes = useRef(new Set<string>());
  /** The waiting changes the board was last given. */
  const waitingHeld = useRef<OutboxEntry[]>([]);
  /** This device's queue, read from the device store (so a reload shows the same state); refolded on every change. Says whether one has left it since. */
  const refreshPending = useCallback(async () => {
    const scope = offlineScope();
    try {
      const entries = scope ? await pendingEntries(scope) : [];
      for (const entry of entries) if (entry.op.kind === "finish") queuedFinishes.current.add(entry.op.jobId);
      setPending(keepEqual(entries));
      const left = leftTheQueue(waitingHeld.current, entries);
      waitingHeld.current = entries;
      return left;
    } catch {
      return false; // the board works without it
    }
  }, []);
  /**
   * After a sync pass: a queued Finish that left the queue (not still waiting, not held as a conflict or refused) is asked of the server,
   * and the board takes the finisher the server recorded, so Reopen shows without a reload (the offline twin of the stamp in updateJobs).
   * A refused or failed replay stays in the queue or is held, so nothing changes for it; a read that fails keeps the jobs for the next pass.
   */
  const confirmQueuedFinishes = useCallback(async () => {
    const scope = offlineScope();
    const client = supabase;
    if (!scope || !client || !queuedFinishes.current.size) return;
    try {
      const [waiting, conflicts, refused] = await Promise.all([pendingEntries(scope), conflictEntries(scope), rejectedEntries(scope)]);
      const ids = finishesLeftQueue(queuedFinishes.current, [...waiting, ...conflicts, ...refused]);
      if (!ids.length) return;
      const { data, error } = await client.from("jobs").select("id, finished_at, finished_by").in("id", ids);
      if (error) return;
      changeJobs((current) => confirmedFinishers(current, (data ?? []) as { id: string; finished_at?: string | null; finished_by?: string | null }[]));
      for (const id of ids) queuedFinishes.current.delete(id);
    } catch {
      /* the board works without it; a reload reads the finisher */
    }
  }, [changeJobs]);
  // Live state: on load, once on a return to the tab, every 60 s while visible (plan R2.2, the pattern of /schedule); one read at a time.
  // An answer that says the same as before leaves what is held, so nothing is drawn or read again for it.
  // A call made while one runs is folded into one more read straight after (the people lists too, when any call asked for them).
  const liveBusy = useRef(false);
  const liveAgain = useRef<LiveAsk | null>(null);
  /** When the last live read that got every answer was asked for. */
  const liveReadAt = useRef(0);
  /** The run facts on the board, as text: a Map is new on every read, so the rows are compared instead. */
  const factsHeld = useRef("");
  const showRunFacts = useCallback((facts: Record<string, unknown>[]) => {
    const text = JSON.stringify(facts);
    if (text === factsHeld.current) return;
    factsHeld.current = text;
    setRunFacts(runFactsByJob(facts));
  }, []);
  // `unlessFresh`: a caller with no news of its own, answered by a read that is under way or less than a minute old (one that failed is no answer).
  const loadLive = useCallback(async (withPeopleFirst = true, unlessFresh = false) => {
    if (!supabase) return;
    if (liveBusy.current) {
      liveAgain.current = { withPeople: Boolean(liveAgain.current?.withPeople) || withPeopleFirst, unlessFresh: (liveAgain.current?.unlessFresh ?? true) && unlessFresh };
      return;
    }
    if (unlessFresh && Date.now() - liveReadAt.current < LIVE_EVERY_MS) return;
    liveBusy.current = true;
    let next: LiveAsk | null = { withPeople: withPeopleFirst, unlessFresh };
    const askedMeanwhile = (answered: boolean): LiveAsk | null => (answered && liveAgain.current?.unlessFresh ? null : liveAgain.current);
    try {
      while (next) {
        const { withPeople } = next, askedAt = Date.now(), saveCopy = offlineSaver();
        liveAgain.current = null;
        const client = supabase;
        // Run facts are read with the rest and applied in the same synchronous block (one render): the board never shows a machine
        // freed (Pause) while the job's last-run facts are still the old ones, which made Resume forget what it last ran on.
        const [runsRes, benchRes, pausedRes, whoRes, canRes, facts] = await Promise.all([
          client.rpc("machines_in_use"), client.rpc("bench_runs_state"), client.rpc("paused_machines"),
          withPeople ? loadCompanyPeople(client, { usernames: canReadUsernames(profile) }) : Promise.resolve(null), withPeople ? client.rpc("assignable_people") : Promise.resolve(null),
          loadRunFacts(),
        ]);
        if (!runsRes.error) {
          const rows = inUseRows(runsRes.data);
          setInUse(keepEqual(rows));
          void saveCopy("in_use", rows);
        } else if (isNetworkError(runsRes.error)) {
          void loadOfflineSnapshot<InUseRow[]>("in_use").then((cached) => { if (cached) setInUse(keepEqual(inUseRows(cached.data))); });
        }
        if (!benchRes.error) {
          const rows = benchRows(benchRes.data);
          setBench(keepEqual(rows));
          // Kept on the device, so an offline board still shows Paused and offers Pause.
          void saveCopy("bench_runs", rows);
        } else if (isNetworkError(benchRes.error)) {
          void loadOfflineSnapshot<BenchRow[]>("bench_runs").then((cached) => { if (cached) setBench(keepEqual(benchRows(cached.data))); });
        }
        if (!pausedRes.error) {
          const rows = pausedRows(pausedRes.data);
          setPaused(keepEqual(rows));
          void saveCopy("paused_machines", rows);
        } else if (isNetworkError(pausedRes.error)) {
          void loadOfflineSnapshot<PausedRow[]>("paused_machines").then((cached) => { if (cached) setPaused(keepEqual(pausedRows(cached.data))); });
        }
        if (whoRes) setPeople(keepEqual(whoRes));
        if (canRes && !canRes.error && Array.isArray(canRes.data)) setAssignable(keepEqual(canRes.data.filter((row: { user_id?: unknown; display_name?: unknown }) => typeof row.user_id === "string").map((row: { user_id: string; display_name?: unknown }) => ({ user_id: row.user_id, display_name: cleanName(row.display_name) ?? NAME_NOT_SET }))));
        if (facts) {
          showRunFacts(facts);
          void saveCopy("run_facts", facts);
        } else {
          void loadOfflineSnapshot<Record<string, unknown>[]>("run_facts").then((cached) => { if (cached) showRunFacts(cached.data); });
        }
        const answered: boolean = !runsRes.error && !benchRes.error && !pausedRes.error && Boolean(facts);
        liveReadAt.current = answered ? askedAt : 0;
        next = askedMeanwhile(answered);
      }
    } finally {
      liveBusy.current = false;
    }
  }, [profile, showRunFacts]);
  const askOnReturn = useRef(createReturnAsk());
  useEffect(() => {
    const visible = () => typeof document === "undefined" || document.visibilityState !== "hidden";
    const timer = window.setInterval(() => { if (visible()) void loadLive(false); }, LIVE_EVERY_MS);
    // Coming back fires "visibilitychange" and "focus" together: one of them reads (lib/access-recheck).
    const back = (event: ReturnEvent) => { if (visible() && askOnReturn.current(event)) { void loadLive(false); void refreshPending(); hoursOnReturn(); } };
    const onFocus = () => back("focus");
    const onVisible = () => back("visible");
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [hoursOnReturn, loadLive, refreshPending]);
  // After every sync pass: what left the queue is the server's now (re-read), what is still pending is folded again (R3.4). An idle pass has
  // nothing to re-read, unless another tab of this device sent what this board still showed as waiting.
  useEffect(() => {
    void refreshPending();
    return onSyncComplete((event) => {
      if (!event.quiet) boardChanged();
      const queue = refreshPending();
      void (event.idle ? queue.then((left) => loadLive(false, !left)) : loadLive(false));
      void confirmQueuedFinishes();
    });
  }, [boardChanged, loadLive, refreshPending, confirmQueuedFinishes]);
  const loadMachinesList = useCallback(async () => {
    const result = await loadActiveMachines();
    setMachinesLoadError(!result.ok);
    setMachinesLoaded(true);
    if (result.ok) setMachinesList(result.machines);
  }, []);
  // A related-job link was followed: that row is scrolled to and highlighted for a moment.
  const [highlightId, setHighlightId] = useState<string | null>(null);
  // Done jobs older than the company's archive setting (or archived by hand) move to Archived; nothing is deleted.
  const archive = useArchive("jobs");
  // A cancelled job is there too, until it is put back (lib/jobs/board-tab).
  const onItNow = useCallback((job: WorkshopJob) => Boolean(live.byJob.get(job.id)?.length || benchByJob.get(job.id)?.is_open), [benchByJob, live]);
  const cancelledOn = cancelledStillOn(jobs, onItNow);
  // Worked out once for every job: the tiles, the tabs' numbers and the list all ask it.
  const tabs = useMemo(() => new Map(jobs.map((job) => [job, boardTabOf(job, archive.manual.get(job.id), archive.months, cancelledOn.includes(job.id))])), [jobs, archive.manual, archive.months, cancelledOn]);
  const showOf = useCallback((job: WorkshopJob): Exclude<Show, "all"> => tabs.get(job) ?? boardTabOf(job, archive.manual.get(job.id), archive.months, cancelledOn.includes(job.id)), [tabs, archive.manual, archive.months, cancelledOn]);
  const [cancelRequest, setCancelRequest] = useState<CancelRequest | null>(null);
  // Average job time in hours or days, remembered on this device.
  const [timeUnit, setTimeUnit] = useState<"hours" | "days">("days");
  useEffect(() => { try { if (window.localStorage.getItem("job-time-unit") === "hours") setTimeUnit("hours"); } catch { /* not remembered */ } }, []);
  // Export PDF must work with no signal: once the board has loaded, online and idle, fetch its code (lib/pdf-warm.ts).
  useEffect(() => warmPdfExport(), []);
  // The dialogs that need a connection are fetched in a quiet moment, so the first tap opens at once.
  useEffect(() => warmWhenIdle(BOARD_ON_DEMAND), []);
  const chooseTimeUnit = (unit: "hours" | "days") => { setTimeUnit(unit); try { window.localStorage.setItem("job-time-unit", unit); } catch { /* not remembered */ } };
  const [sendJob, setSendJob] = useState<WorkshopJob | null>(null);
  // One request key per e-mail in an open send dialog, so a retry or double click can't send it twice.
  const sendKeys = useRef(new Map<string, string>());
  const openSend = (job: WorkshopJob) => {
    sendKeys.current.clear();
    setSendJob(job);
  };
  const [worksheetJob, setWorksheetJob] = useState<WorkshopJob | null>(null);
  const [deliveryNoteJob, setDeliveryNoteJob] = useState<WorkshopJob | null>(null);
  /** Unsaved worksheet edits (audit D5): closing asks first. Known at once, not at the next draw: a key pressed straight after typing must ask too. */
  const worksheetDirty = useRef(false);
  const setWorksheetDirty = useCallback((dirty: boolean) => { worksheetDirty.current = dirty; }, []);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const closeWorksheet = () => {
    if (worksheetDirty.current) setConfirmDiscard(true);
    else setWorksheetJob(null);
  };
  // Job Board view: one line per job by default (fits the screen), full table or cards on request (lib/view-mode). The List and the Table are wide tables with sticky columns, so up to 1024px they show as Cards.
  const [view, setView] = useViewMode("jobs", "list", { listNeedsWide: true });
  /** Phone width: the phone card list shows, and the wider card list does not (one card list in the page at a time); the machine picker is a sheet. */
  const phone = useIsPhone();
  // The Columns picker (admin and office): which of the shared columns Table, List and Cards show. Job No, Due and Actions always.
  const { isVisible: columnOn } = useColumnVisibility("jobs");
  const jobColumns = useMemo(() => shownJobColumns(columnOn), [columnOn]);
  const [expandedIds, setExpandedIds] = useState<string[]>([]);
  const { saving, run } = useSaving();
  const isViewer = activeRole === "viewer";

  const firstLive = useRef<Promise<void>>(Promise.resolve());
  useEffect(() => loadJobs({
    again: attempt > 0,
    // Independent reads start beside the jobs read instead of waiting for every page of it.
    alongside: (isActive) => {
      // The machines' names first: with them on this device a planned job can be started with no signal as soon as its plan is on the board.
      void loadMachinesList();
      void loadJobMachines().then((map) => { if (isActive() && map) setMachinesByJob(map); });
      // The drawing names are in the Word and PDF exports, so they are asked for with the jobs.
      void loadBoardJobFiles().then((map) => { if (isActive() && map) setFilesByJob(map); });
      firstLive.current = loadLive(true).catch(() => { /* the board works without the live view */ });
    },
    // The first rows with their Play buttons come before anything they can do without: inspections, reworks, parts and run hours.
    after: (isActive) => {
      void Promise.race([firstLive.current, new Promise((resolve) => window.setTimeout(resolve, LIVE_FIRST_MS))]).then(() => {
        if (!isActive()) return;
        setSecondary((n) => n + 1);
      });
    },
    offline: (isActive) => {
      void loadOfflineSnapshot<{ id: string; name: string }[]>("machines").then((cached) => { if (!isActive()) return; if (cached) setMachinesList(cached.data); else setMachinesLoadError(true); setMachinesLoaded(true); });
      void loadOfflineSnapshot<[string, JobMachineChip[]][]>("job_machines").then((cached) => { if (cached && isActive()) setMachinesByJob(new Map(cached.data)); });
      void loadOfflineSnapshot<BenchRow[]>("bench_runs").then((cached) => { if (cached && isActive()) setBench(benchRows(cached.data)); });
      void loadOfflineSnapshot<InUseRow[]>("in_use").then((cached) => { if (cached && isActive()) setInUse(inUseRows(cached.data)); });
      void loadOfflineSnapshot<PausedRow[]>("paused_machines").then((cached) => { if (cached && isActive()) setPaused(pausedRows(cached.data)); });
      void loadOfflineSnapshot<Record<string, unknown>[]>("run_facts").then((cached) => { if (cached && isActive()) showRunFacts(cached.data); });
      void refreshPending();
    },
  }), [attempt, loadJobs, loadLive, loadMachinesList, refreshPending, showRunFacts]);

  // 099: "Complete jobs not yet fully despatched or invoiced" (from the dashboard) asks the database which jobs those are.
  const [unbilledIds, setUnbilledIds] = useState<ReadonlySet<string> | undefined>(undefined);
  useEffect(() => {
    if (listFilter !== "complete-unbilled" || !supabase) return;
    let active = true;
    void unbilledJobsOf(supabase).then((rows) => { if (active) setUnbilledIds(new Set((rows ?? []).map((row) => String(row.job_id)))); });
    return () => { active = false; };
  }, [listFilter, attempt]);

  // 117: the jobs with an open Problem (the tag on their rows, and the "Problems reported" filter from the dashboard). Empty until the database has 117.
  const [problemIds, setProblemIds] = useState<ReadonlySet<string>>(new Set());
  const [problemsTruncated, setProblemsTruncated] = useState(false);
  const [problemsAttempt, setProblemsAttempt] = useState(0);
  useEffect(() => {
    if (!supabase) return;
    let active = true;
    void loadOpenProblems(supabase).then((answer) => {
      if (!active) return;
      setProblemIds(answer.available ? jobsWithProblems(answer.problems) : new Set());
      setProblemsTruncated(Boolean(answer.available && answer.truncated));
    });
    return () => { active = false; };
  }, [attempt, problemsAttempt]);

  const matching = useMemo(
    () => listFilter ? jobs.filter((job) => jobMatchesFilter(listFilter, job, toDateInput(new Date()), unbilledIds, problemIds)) : jobs.filter((job) => (show === "all" || show === showOf(job)) && (!statusTile || jobStatusOf(job) === statusTile) && (!reworkOnly || reworkTag(job) !== null)
      && (statusFilters.has("all") || (inDueScope(job) && [...statusFilters].some((status) => jobMatchesStatus(job, status)))) && (stageFilters.size === 0 || stageFilters.has(stageOf(job.stage) ?? ""))
      && (jobType === "all" || (jobType === "internal") === Boolean(job.is_internal))),
    [jobs, listFilter, unbilledIds, problemIds, show, showOf, statusTile, reworkOnly, stageFilters, statusFilters, jobType]
  );
  const visible = useMemo(() => inLookup(matching, pickedJobLookup(lookup), jobLookupOf), [matching, lookup]);

  // Related jobs, both ways: the job a job is for, and the jobs that name it.
  const jobById = useMemo(() => new Map(jobs.map((job) => [job.id, job])), [jobs]);
  const relatedFrom = useMemo(() => {
    const map = new Map<string, WorkshopJob[]>();
    for (const job of jobs) if (job.related_job_id) map.set(job.related_job_id, [...(map.get(job.related_job_id) ?? []), job]);
    return map;
  }, [jobs]);
  // The job already scrolled to: once is enough. A filter picked or a refresh in the next few seconds must not pull the page back (it took the open Filters box off the screen).
  const scrolledTo = useRef<string | null>(null);
  /** Show every job (no filter hides it), then scroll to the job and highlight it: there is no job page to open. */
  const goToJob = useCallback((id: string) => {
    jumpTo();
    scrolledTo.current = null;
    setHighlightId(id);
  }, [jumpTo]);
  // A link from elsewhere (the dashboard's Priority Jobs) names a job as /jobs?job=<id>: once the server's rows are in, show and highlight that job (once).
  const linkedJobDone = useRef(false);
  useEffect(() => {
    if (linkedJobDone.current || loading || refreshing || !jobs.length) return;
    linkedJobDone.current = true;
    const id = linkedJobId(window.location.search, jobs);
    if (id) goToJob(id);
  }, [loading, refreshing, jobs, goToJob]);
  useEffect(() => {
    if (!highlightId) return;
    const scroll = window.setTimeout(() => {
      if (scrolledTo.current === highlightId) return;
      const target = [...document.querySelectorAll<HTMLElement>(`[data-job-id="${highlightId}"]`)].find((el) => el.offsetParent !== null);
      if (!target) return;
      scrolledTo.current = highlightId;
      target.scrollIntoView({ block: "center", behavior: "smooth" });
    }, 50);
    const clear = window.setTimeout(() => setHighlightId(null), 4000);
    return () => { window.clearTimeout(scroll); window.clearTimeout(clear); };
  }, [highlightId, visible]);

  /** Throws on failure; local state changes only after the database accepted the update. */
  async function updateJobs(ids: string[], patch: Partial<WorkshopJob>) {
    // Noted even when it throws: some of several jobs may have been finished before the one that was refused.
    const outcome = await persistJobsStatusUpdate(supabase, ids, patch, jobs, (id) => {
      queuedFinishes.current.add(id);
    }).finally(boardChanged);
    if (outcome.kind === "queued") {
      changeJobs((current) => current.map((job) => (outcome.touchedIds.includes(job.id) ? { ...job, ...patch } : job)));
      if (outcome.finishAt) {
        setInUse((current) => current.filter((row) => !outcome.touchedIds.includes(row.job_id)));
        rememberBench((current) => outcome.touchedIds.reduce((rows, id) => benchAfter(rows, id, "finish", outcome.finishAt!), current));
      }
      return "queued" as const;
    }
    if (outcome.refreshLive) void loadLive();
    const stamp = patch.finished_at && profile?.id ? { finished_by: profile.id } : {};
    changeJobs((current) => current.map((job) => (outcome.changedIds.includes(job.id) ? { ...job, ...patch, ...stamp } : job)));
    void auditEvent({ action: "UPDATE", entityTable: "jobs", metadata: { ids: outcome.changedIds, patch } });
    return { updated: outcome.updated, missed: outcome.missed, reason: outcome.reason };
  }

  /**
   * Inspection (migration 034): a result, measured notes and an optional file are recorded first; only a pass, or an admin's
   * concession, releases the job to Done, and the database refuses any other way of setting it.
   */
  const [inspectJob, setInspectJob] = useState<WorkshopJob | null>(null);
  // Null: not read yet, or it could not be: the board then shows a dash, never "Not inspected".
  const [inspections, setInspections] = useState<BoardInspection[] | null>(null);
  const latestInspection = useMemo(() => latestByJob(inspections ?? []), [inspections]);
  // Failed inspections open a rework for the workshop (migration 037): the board shows it, the rework dialog works it.
  const [reworks, setReworks] = useState<ReworkRecord[]>([]);
  const [reworkJob, setReworkJob] = useState<WorkshopJob | null>(null);
  // The first of a job's reworks that isn't closed, and every job that ever had one.
  const reworkOf = useMemo(() => {
    const open = new Map<string, ReworkRecord>();
    for (const item of reworks) if (item.status !== "closed" && !open.has(item.job_id)) open.set(item.job_id, item);
    return { open, any: new Set(reworks.map((item) => item.job_id)) };
  }, [reworks]);
  // Parts logged against each unfinished job's quantity (migration 118): "12 of 50 parts" in the job's details. Shown only when the database
  // says it has 118 and has a count for the job (lib/job-parts, fail closed); a failed read shows nothing, never "0 of".
  const [parts, setParts] = useState<PartsTotals>(NO_PARTS);
  const partsJobKey = useMemo(() => jobs.filter((job) => (!job.finished_at || inRework(job)) && requiredParts(job.quantity_required) !== null).slice(0, 300).map((job) => job.id).join(","), [jobs]);
  useEffect(() => {
    if (!supabase || DEMO_MODE || !partsJobKey || !secondary) return;
    let active = true;
    void loadPartsDone(supabase, partsJobKey.split(",")).then((answer) => { if (active) setParts(answer); });
    return () => { active = false; };
  }, [partsJobKey, secondary]);
  // The board's details mention parts only once some are logged (a job nobody has counted on stays as it was); My jobs and Whole floor show "0 of M".
  const partsLine = (job: WorkshopJob) => ((parts.done.get(job.id) ?? 0) > 0 ? partsText(parts, job.id, job.quantity_required) : null);
  useEffect(() => {
    if (!supabase || DEMO_MODE || !secondary) return;
    let active = true;
    loadInspections().then((rows) => { if (active) setInspections(rows); }).catch(() => { /* the board works without the summary */ });
    loadReworks().then((rows) => { if (active) setReworks(rows); }).catch(() => { /* the board works without the rework details */ });
    return () => { active = false; };
  }, [secondary]);
  // 083: only people on the authorised inspectors list record an inspection, so the Inspected action is hidden from everyone else (the
  // same check the dialog makes; null = not known yet or offline, so it stays offered and the dialog and database still decide).
  const [canInspect, setCanInspect] = useState<boolean | null>(null);
  useEffect(() => {
    if (!supabase || DEMO_MODE || !activeRole || activeRole === "viewer") return;
    let active = true;
    loadCanInspect(activeRole === "admin").then((may) => { if (active) setCanInspect(may); }).catch(() => { /* not known: the action stays offered */ });
    return () => { active = false; };
  }, [activeRole, profile?.id]);
  const inspectOffered = inspectedActionOffered(canInspect);
  /** 081: the job's latest inspection failed with no disposition recorded (a fail made the older way): red until it is. */
  const failedUndecided = (job: WorkshopJob) => { const latest = latestInspection.get(job.id); return Boolean(latest && latest.result === "fail" && !latest.disposition); };
  /** Reopen (081): who may, with a reason; the server checks again (and refuses once it has gone out or been invoiced). */
  const [reopenFor, setReopenFor] = useState<WorkshopJob | null>(null);
  function onReopened(job: WorkshopJob, message?: string) {
    changeJobs((current) => current.map((item) => (item.id === job.id ? reopenedJob(item) : item)));
    setReopenFor(null);
    toast.success(message ?? `${job.job_no} reopened: back to ${JOB_STATUS_LABELS[jobStatusOf({ ...job, finished_at: "", inspected_at: "" })]}`);
  }
  /** An admin's early release (081), from the job's details: with a reason; the server checks again and records it. */
  const [releaseFor, setReleaseFor] = useState<WorkshopJob | null>(null);
  const reworkNote = (job: WorkshopJob) => {
    const open = reworkOf.open.get(job.id);
    return open ? `${REWORK_STATUS_LABELS[open.status]}: ${quantityText(open, job.quantity_required)}. ${open.reason}` : "";
  };
  function onInspected(job: WorkshopJob, done: RecordedInspection) {
    if (done.queued) {
      // Offline: kept on this device and sent when the connection is back. Nothing is released meanwhile.
      setInspectJob(null);
      toast.info(`${job.job_no}: inspection saved on this device, sync pending. The job isn't Complete until it syncs.`);
      return;
    }
    const released = done.release_decision === "released";
    changeJobs((current) => current.map((item) => (item.id === job.id
      ? { ...item, ...(released ? { inspected_at: done.inspected_at, inspected_by: profile?.full_name || profile?.email || "", stage: "complete", status: "on_track" as const } : { inspected_at: "", inspected_by: "", stage: "rework" }) }
      : item)));
    void loadInspections().then(setInspections).catch(() => { /* shown next time the board loads */ });
    void loadReworks().then(setReworks).catch(() => { /* shown next time the board loads */ });
    setInspectJob(null);
    toast.success(released ? `${job.job_no} inspected: Complete` : `${job.job_no} failed inspection: put back to Running, tagged Rework`);
  }

  function applyUpdate(ids: string[], patch: Partial<WorkshopJob>, message: string) {
    if (!ids.length) {
      toast.error("Select at least one job first.");
      return;
    }
    void run(() =>
      updateJobs(ids, patch)
        .then((result) => {
          if (result === "queued") toast.success(`${message} on this device. It will sync when you're back online.`);
          else if (result.missed) toast.warning(`${message}: ${result.updated} of ${result.updated + result.missed} jobs. ${result.missed} couldn't be updated (${result.reason}). Reload the board.`);
          else toast.success(message);
        })
        .catch((e) => { toast.error(e instanceof ValidationError ? e.message : friendlyError(e)); }),
    );
  }

  /** The board as it is now (jobsRef, above), for the checks below: a tap can arrive before the screen has redrawn. */
  const actionContext = useMemo(() => ({ viewer: isViewer }), [isViewer]);
  const finishedMessage = show === "active" ? "Job finished: Waiting for inspection" : "Job finished";

  /**
   * A Start moves the job on from Material (or Setup) to Machining, or to the stage chosen in the Start dialog (lib/job-actions
   * stageAfterStart). Only rows still at an earlier stage change (the update is filtered on the stage), so a job already further on, or
   * in rework, keeps its stage. Best effort: the Start itself is already recorded; a failure here is said, never thrown.
   */
  async function advanceStage(ids: string[], to: StartStage) {
    const { movedIds, error } = await advanceJobStageRequest(ids, to);
    if (error) {
      if (!isNetworkError(error)) toast.warning(`Started, but the stage couldn't be moved to ${formatStageLabel(to)}: ${friendlyError(error)}`);
      return;
    }
    if (movedIds.size) changeJobs((current) => current.map((job) => (movedIds.has(job.id) ? { ...job, stage: to } : job)));
  }

  // ----- Play / Pause (migration 049, plan 2.1, R2.2, R2.4, R3.1, R3.3, R3.4) --------------------------------------------------
  const canAct = canPauseRole(activeRole);
  const machineName = useCallback((id: string) => machinesList.find((m) => m.id === id)?.name ?? live.byMachine.get(id)?.machine_name ?? "the machine", [machinesList, live]);
  const machineUse = useMemo<MachineUse>(() => ({ inUse: live.byMachine, paused: new Map(paused.map((row) => [row.machine_id, row])) }), [live, paused]);
  // Reasons written while replaying (a Pause held because its Start was refused) name the machine.
  useEffect(() => {
    setReplayMachineNames(machineName);
    return () => setReplayMachineNames(null);
  }, [machineName]);
  // What each job's row says about its runs (lib/jobs/board-play), worked out once per job until something it is made of changes.
  const lastPlays = useRef(new Map<string, JobPlay>());
  const playOf = useMemo(
    () => playReader({ byJob: live.byJob, byMachine: live.byMachine, benchByJob, runFacts, pending, people, machineName, planned: machinesByJob, picks }, (id) => canAct && !outsourced.has(id), lastPlays.current),
    [live, benchByJob, runFacts, pending, people, machineName, machinesByJob, picks, canAct, outsourced],
  );
  const statusOf = (job: WorkshopJob) => (outsourced.replacesStatus(job.id) ? "" : playOf(job).status);
  const setPick = (job: WorkshopJob, pick: MachinePick) => setPicks((current) => new Map(current).set(job.id, pick));

  /**
   * Play: the ticked machines (or the bench, ticked deliberately). Nothing ticked: the picker opens. A machine another job holds: workshop
   * and office can't use it; an admin takes it over with a reason. A machine paused on another unfinished job: the warning first (soft:
   * "I've checked" always goes on, and is recorded against the run shown).
   */
  function play(job: WorkshopJob, chosen?: MachinePick) {
    if (!canAct) { toast.error("Only admin, office or workshop staff can start a job."); return; }
    if (saving || startingId) { toast.info("Wait for the last change to finish."); return; }
    const pick = chosen ?? playOf(job).pick;
    if (!pick.bench && !pick.machines.length) {
      setPickerFor(job.id);
      toast.info(`${job.job_no}: pick a machine, or No machine (bench), then press Play.`);
      return;
    }
    const taken = pick.machines.filter(heldByOther(live.byMachine, job.id));
    if (taken.length && activeRole !== "admin") {
      const row = live.byMachine.get(taken[0])!;
      toast.error(`${row.machine_name} is in use by ${row.operator_name ?? "someone"} on ${row.job_no}. Pick a free machine, or ask an admin to take it over.`);
      return;
    }
    const rows = pausedFor(paused, job.id, pick.machines.filter((id) => !taken.includes(id)));
    if (rows.length || taken.length) { setPrompt({ job, pick, rows, takeover: taken.map(machineName) }); return; }
    startRun(job, pick, [], false, null);
  }

  /** Puts the job's started_at on the board and its offline copy (an offline Start: the server stamps it when it syncs). */
  async function markStarted(job: WorkshopJob, at: string) {
    if (job.started_at) return;
    changeJobs((current) => current.map((item) => (item.id === job.id ? { ...item, started_at: at } : item)));
    const copy = await loadOfflineSnapshot<Record<string, unknown>[]>("jobs");
    if (copy) void saveOfflineSnapshot("jobs", copy.data.map((row) => (String(row.id) === job.id && !row.started_at ? { ...row, started_at: at } : row)));
  }

  /**
   * One Start through start_machine_run (049): the six 046 arguments, p_bench only for a deliberate bench Start, p_paused_ack only with a
   * confirmed check. Online there is no optimistic state: Play says "Starting..." until the server answers. A dropped connection queues the
   * Start (run_start) and the board folds it in. A server without 049 says it needs an update and queues nothing (R3.3).
   */
  function startRun(job: WorkshopJob, pick: MachinePick, ack: { machine_id: string; paused_run_id: string }[], override: boolean, reason: string | null) {
    if (!supabase) { toast.error("Supabase is not configured."); return; }
    const client = supabase;
    const stage = stages.get(job.id) ?? DEFAULT_START_STAGE;
    const op: RunStartOp = { kind: "run_start", v: 2, jobRef: job.id, jobNo: job.job_no, at: nowIso(), clientOpId: newClientOpId(), machines: pick.bench ? [] : pick.machines, bench: pick.bench, pausedAck: ack, stage };
    const where = pick.bench ? "on the bench" : `on ${pick.machines.map(machineName).sort((a, b) => a.localeCompare(b)).join(", ")}`;
    // A Pause or Start of this job still waits on the device: this one queues behind it, so the order is kept.
    const queueFirst = pending.some((entry) => (entry.op.kind === "run_start" || entry.op.kind === "run_pause") && entry.op.jobRef === job.id);
    setStartingId(job.id);
    void run(async () => {
      try {
        const queue = async () => {
          if (override) { toast.error("Taking a machine over needs a connection. Try again when you're back online."); return; }
          if (!(await queueOffline(op))) { toast.error("This device can't keep the Start offline. Reconnect and try again."); return; }
          await markStarted(job, op.at);
          await refreshPending();
          reportOffline(true);
          setPicks((current) => { const next = new Map(current); next.delete(job.id); return next; });
          toast.success(`${job.job_no} started ${where} on this device. It will sync when you're back online.`);
        };
        if (queueFirst) { await queue(); return; }
        const { data, error } = await client.rpc("start_machine_run", runStartArgs(op, override, override ? reason : null));
        if (error) {
          if (isNetworkError(error)) { await queue(); return; }
          if (isServerTooOld(error)) { toast.error(`${job.job_no} wasn't started: ${SERVER_UPGRADE_REASON.replace(/^Waiting: /, "").replace(/ Nothing was lost\.$/, "")} Nothing was queued.`); return; }
          if ((error as { code?: string }).code === "P0002") { toast.error("The job wasn't updated: removed, or you no longer have access. Reload the board."); return; }
          const refused = runRefusal(error);
          toast.error(refused ? refused.message : friendlyError(error));
          void loadLive(false);
          return;
        }
        const answer = data as RunStartAnswer | null;
        if (answer?.started_at) changeJobs((current) => current.map((item) => (item.id === job.id && !item.started_at ? { ...item, started_at: answer.started_at } : item)));
        setPicks((current) => { const next = new Map(current); next.delete(job.id); return next; });
        if (!requestedRunsPresent(op, answer)) toast.warning(missingRunsReason(op, answer, machineName));
        else {
          const took = (answer as { overrides?: { job_no?: string; machine?: string }[] } | null)?.overrides?.length ? " Takeover recorded." : "";
          toast.success(`${job.job_no} started ${where}.${took}`);
          if (answer?.paused_warnings?.length) toast.info(`Recorded: started over ${answer.paused_warnings.map((w) => `${w.machine ?? machineName(w.machine_id)} (paused on ${w.job_no})`).join(", ")}. Check with that operator.`);
          await advanceStage([job.id], stage);
        }
        await Promise.all([loadLive(false), loadJobMachines().then((map) => { if (map) setMachinesByJob(map); })]);
      } finally {
        setStartingId(null);
      }
    });
  }

  /** Pause: every machine the job holds is freed and its bench run ends; the job's time stops; it stays started. Offline, queued (run_pause). */
  function pauseJob(job: WorkshopJob) {
    if (!supabase) return;
    if (!canAct) { toast.error("Only admin, office or workshop staff can pause a job."); return; }
    if (saving || startingId) { toast.info("Wait for the last change to finish."); return; }
    const client = supabase;
    const op: RunPauseOp = { kind: "run_pause", v: 2, jobRef: job.id, jobNo: job.job_no, at: nowIso(), clientOpId: newClientOpId(), machines: null, afterStart: null };
    const names = playOf(job).view.machines.map(machineName);
    const queueFirst = pending.some((entry) => (entry.op.kind === "run_start" || entry.op.kind === "run_pause") && entry.op.jobRef === job.id);
    void run(async () => {
      const queue = async () => {
        if (!(await queueOffline(op))) { toast.error("This device can't keep the Pause offline. Reconnect and try again."); return; }
        await refreshPending();
        reportOffline(true);
        toast.success(`${job.job_no} paused on this device. It will sync when you're back online.`);
      };
      if (queueFirst) { await queue(); return; }
      const { error } = await client.rpc("pause_machine_run", { p_job: op.jobRef, p_machines: null, p_client_op_id: op.clientOpId, p_ended_at: op.at });
      if (error) {
        if (isNetworkError(error)) { await queue(); return; }
        const refused = runRefusal(error);
        toast.error(refused ? refused.message : friendlyError(error));
        void loadLive(false);
        return;
      }
      toast.success(names.length ? `${job.job_no} paused: ${names.join(", ")} freed.` : `${job.job_no} paused.`);
      await loadLive(false);
    });
  }
  /** Admin: free a machine whose run was forgotten, with a reason (asked in a dialog; recorded). */
  const [releaseRow, setReleaseRow] = useState<InUseRow | null>(null);
  const [releaseReason, setReleaseReason] = useState("");
  function releaseMachine(row: InUseRow, reason: string) {
    if (!supabase) return;
    const client = supabase;
    setReleaseRow(null);
    void run(async () => {
      const { error } = await client.rpc("release_machine", { p_machine: row.machine_id, p_reason: reason });
      if (error) { const refused = runRefusal(error); toast.error(refused ? refused.message : friendlyError(error)); return; }
      toast.success(`${row.machine_name} released (was ${row.job_no}).`);
      await loadLive();
    });
  }
  /** Assign a job to an operator (admin and office anyone; workshop themselves). */
  function assignJob(job: WorkshopJob, userId: string | null) {
    if (!supabase) return;
    const client = supabase;
    void run(async () => {
      const { error } = await client.rpc("assign_job", { p_job: job.id, p_user: userId });
      if (error) {
        const refused = runRefusal(error);
        toast.error(refused ? refused.message : friendlyError(error));
        return;
      }
      changeJobs((current) => current.map((item) => (item.id === job.id ? { ...item, assigned_to: userId ?? undefined } : item)));
      toast.success(userId ? `${job.job_no} assigned to ${personName(people, userId)}` : `${job.job_no} unassigned`);
    });
  }
  // A single job's Pause or Finish asks first ("Are you sure?"); nothing is sent or queued until Confirm. Bulk has its own confirm below.
  const [confirmOne, setConfirmOne] = useState<{ kind: "pause" | "finish"; id: string } | null>(null);
  const confirmOneJob = confirmOne ? jobs.find((item) => item.id === confirmOne.id) ?? null : null;
  function askPause(job: WorkshopJob) {
    if (!canAct) { toast.error("Only admin, office or workshop staff can pause a job."); return; }
    if (saving || startingId) { toast.info("Wait for the last change to finish."); return; }
    setConfirmOne({ kind: "pause", id: job.id });
  }
  function askFinish(id: string) {
    if (saving) return; // a change is in flight: a second tap does not open a second question
    const job = jobsRef.current.find((item) => item.id === id);
    if (!job) { toast.error("That job is no longer on the board. Reload the board."); return; }
    if (!finishPatch(job, nowIso())) { toast.info(`${job.job_no}: ${finishCheck(job, actionContext).reason.toLowerCase() || "can't be finished"}. Its finish time is unchanged.`); return; }
    setConfirmOne({ kind: "finish", id });
  }
  function confirmOneAction() {
    if (!confirmOne || saving) return;
    const { kind, id } = confirmOne;
    setConfirmOne(null);
    const job = jobsRef.current.find((item) => item.id === id);
    if (!job) { toast.error("That job is no longer on the board. Reload the board."); return; }
    if (kind === "pause") pauseJob(job); else finishOne(id);
  }
  function finishOne(id: string) {
    const job = jobsRef.current.find((item) => item.id === id);
    if (!job) { toast.error("That job is no longer on the board. Reload the board."); return; }
    const patch = finishPatch(job, nowIso());
    if (!patch) { toast.info(`${job.job_no}: ${finishCheck(job, actionContext).reason.toLowerCase() || "can't be finished"}. Its finish time is unchanged.`); return; }
    applyUpdate([id], patch, finishedMessage);
  }

  // Bulk Finish only (bulk Start was removed: a start is recorded per job, with Play and its machine pick): asks first, naming the jobs it will really change (lib/job-actions.planBulk).
  const [bulkKind, setBulkKind] = useState<BulkKind | null>(null);
  // A selected job that a filter, tab or stage change now hides is dropped, so Start / Finish / print / export act on visible jobs only.
  const { selectedIds, setSelectedIds, visibleIds, settleDates } = useListedTicks(visible, lookup);
  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const selectedJobs = useMemo(() => jobs.filter((job) => selectedSet.has(job.id)), [jobs, selectedSet]);
  const finishBlocked = bulkDisabledReason("finish", selectedJobs, actionContext);
  // CSV / Excel / Word / PDF: the selected jobs if any, otherwise every job in the current filter. CSV / Excel use the import column spec, not the display columns.
  const exportScope = exportScopeRows(selectedJobs, visible);
  const scopeTitle = exportScopeTitle("job", selectedJobs.length, visible.length);
  const bulkPlan = bulkKind ? planBulk(bulkKind, selectedJobs, "", actionContext) : null;
  const allFilteredSelected = visible.length > 0 && visible.every((job) => selectedSet.has(job.id));

  function confirmBulk() {
    if (!bulkKind) return;
    const kind = bulkKind;
    setBulkKind(null);
    const plan = planBulk(kind, jobsRef.current.filter((job) => selectedSet.has(job.id)), nowIso(), actionContext);
    if (!plan.targets.length) { toast.error("None of the selected jobs can be finished."); return; }
    const total = plan.targets.length;
    const message = `${total} job(s) finished${show === "active" ? ": Waiting for inspection" : ""}`;
    void run(async () => {
      let updated = 0;
      let missed = 0;
      const reasons: string[] = [];
      let queued = false;
      let failure: unknown = null;
      let failedJobs = 0;
      for (const group of groupByPatch(plan.targets)) {
        try {
          const result = await updateJobs(group.ids, group.patch);
          if (result === "queued") queued = true;
          else { updated += result.updated; missed += result.missed; if (result.reason) reasons.push(result.reason); }
        } catch (e) {
          failure ??= e;
          failedJobs += group.ids.length;
        }
      }
      if (failure) {
        const reason = failure instanceof ValidationError ? failure.message : friendlyError(failure);
        toast.error(updated || queued ? `${failedJobs} of ${total} jobs weren't updated. ${reason}` : reason);
      } else if (queued) toast.success(`${message} on this device. It will sync when you're back online.`);
      else if (missed) toast.warning(`${message}: ${updated} of ${updated + missed} jobs. ${missed} couldn't be updated (${reasons.join("; ")}). Reload the board.`);
      else toast.success(message);
    });
  }

  function printWorkshopPack() {
    if (!selectedIds.length) {
      toast.error(`No jobs selected. Tick the jobs to print${visible.length ? ` (or use "Select all ${visible.length} filtered")` : ""}, then press Print Workshop Pack again.`);
      return;
    }
    const selected = jobs.filter((job) => selectedIds.includes(job.id));
    // The pack prints one worksheet sheet (the single worksheet's form) with every selected job on it.
    const opened = window.open(`/jobs/print?ids=${selected.map((job) => encodeURIComponent(job.id)).join(",")}`, "_blank");
    if (!opened) {
      toast.error("Your browser blocked the workshop pack window. Allow pop-ups for this site, then press Print Workshop Pack again.");
      return;
    }
    void auditEvent({ action: "PRINT_PACK", entityTable: "jobs", metadata: { title: "Workshop Job Pack", section_count: selected.length } });
    toast.success(`Workshop pack for ${selected.length} job${selected.length === 1 ? "" : "s"} opened in a new tab.`);
  }

  function selectedJobRows() {
    return buildJobExportRows(exportScope, { filesByJob, isPaused: (job) => playOf(job).paused, failedUndecided, problemIds });
  }

  async function sendToWorkshop(job: WorkshopJob, formData: FormData) {
    const email = String(formData.get("email") || "").trim();
    if (!email) {
      toast.error("Enter the workshop email address.");
      return;
    }
    const keyFor = `${job.id}|${email.toLowerCase()}`;
    const idempotencyKey = sendKeys.current.get(keyFor) ?? crypto.randomUUID();
    sendKeys.current.set(keyFor, idempotencyKey);
    await run(async () => {
      try {
        const result = await sendJobToWorkshopRequest({
          job_id: job.id,
          recipient_email: email,
          subject: String(formData.get("subject")),
          body: String(formData.get("body")),
          idempotency_key: idempotencyKey,
        });
        if (result.kind === "unknown") {
          toast.warning(result.message, { duration: 12000 });
          setSendJob(null);
          return;
        }
        if (result.kind === "failed") return void toast.error(result.message ?? "Couldn't send the job email. Try again.");
        void auditEvent({ action: "SEND_TO_WORKSHOP", entityTable: "jobs", entityId: job.id, metadata: { recipient: email, status: result.kind } });
        if (result.kind === "sent") toast.success("Email sent");
        else if (result.kind === "drafted") toast.success("Saved as draft \u2014 email isn't set up yet");
        else toast.success("Request accepted");
        setSendJob(null);
      } catch (error) {
        toast.error(friendlyError(error, "Couldn't send the job email. Try again."));
      }
    });
  }

  // Touch sizes (coarse pointer): the workshop works with gloves, so Start / Finish are at least 64px high and every
  // other control at least 48px; everyone else keeps the standard 44px that Button gives on a coarse pointer.
  // A job's row, card and the selection bar go further: every control in them is at least 48px tall on any pointer (taller rows,
  // easy to scan and to tap on a tablet), so primaryTouch, boxTouch and rowTouch carry min-h-12 too.
  const workshop = activeRole === "workshop";
  const { primaryTouch, boxTouch, rowTouch } = rowTouches(activeRole);
  const secondaryTouch = workshop ? "pointer-coarse:h-12 pointer-coarse:min-w-12" : "";

  /** The board grouped by machine when asked: a job under each machine it is planned for or running on; "No machine" for the rest. */
  const sections = useMemo(() => buildJobBoardSections(groupBy, visible, (job) => [
    ...(machinesByJob.get(job.id) ?? []).map((chip) => ({ machine_id: chip.machine_id, name: chip.name })),
    ...(live.byJob.get(job.id) ?? []).map((row) => ({ machine_id: row.machine_id, name: row.machine_name })),
  ]), [groupBy, visible, machinesByJob, live]);
  // Tick boxes: one job, or with Shift every row from the last one clicked, in the order on screen, whether or not every row is drawn yet.
  const ticks = useBoardSelection(sections, selectedIds, setSelectedIds);
  const tickAllShown = (ticked: boolean) => { setSelectedIds(ticked ? visible.map((job) => job.id) : selectedIds.filter((id) => !visibleIds.has(id))); ticks.resetAnchor(); };
  // The rows on the screen: the first page of them, more on "Show more", and always the job a link jumps to (lib/jobs/use-drawn-rows).
  const picked = pickedJobLookup(lookup);
  const viewKey = JSON.stringify([listFilter, show, statusTile, reworkOnly, jobType, [...statusFilters], [...stageFilters], groupBy, picked, view]);
  const rows = useDrawnRows(sections, { viewKey, jumpId: highlightId, owner, phone, tapped, checking: refreshing, held: Boolean(worksheetJob ?? machineJob) });
  const sectionTotals = useMemo(() => new Map(sections.map((section) => [section.key, section.jobs.length])), [sections]);
  const groupHeading = ({ key, title }: { key: string; title: string }) => <BoardHeading data-testid="machine-group">{title} {part ? null : <span className="font-normal text-muted-foreground">({sectionTotals.get(key)})</span>}</BoardHeading>;

  const machinesByName = useMemo(() => [...machinesList].sort((a, b) => a.name.localeCompare(b.name)), [machinesList]);
  const pausedByJob = useMemo(() => { const map = new Map<string, PausedRow>(); for (const row of paused) if (!map.has(row.job_id)) map.set(row.job_id, row); return map; }, [paused]);
  const act = useLatestHandlers<RowHandlers>({
    play, pause: askPause, finish: askFinish, tick: ticks.onTick,
    toggleDetails: (id) => setExpandedIds((current) => (current.includes(id) ? current.filter((item) => item !== id) : [...current, id])),
    openPicker: setPickerFor, pickMachines: setPick, pickStage: (id, stage) => setStages((current) => new Map(current).set(id, stage)),
    assign: assignJob, releaseMachine: (row) => { setReleaseReason(""); setReleaseRow(row); }, releaseEarly: setReleaseFor, cancel: setCancelRequest, goToJob,
    inspect: setInspectJob, reopen: setReopenFor, rework: setReworkJob, worksheet: setWorksheetJob, machines: setMachineJob, deliveryNote: setDeliveryNoteJob, send: openSend,
  });
  // Machines are added on the Machine Schedule (admin or office), unless that page is hidden from this person or the company.
  const canAddMachine = (activeRole === "admin" || activeRole === "office") && canOpenDestination("/schedule", { activeRole, hiddenSections, hiddenNav: orgSettings.hiddenNav });
  const me = profile?.id;
  // With no database (the demo board) there is nothing more to read, so "None" and "Not inspected" are what there is.
  const filesRead = filesByJob !== null || !supabase;
  const inspectionsRead = inspections !== null || !supabase || DEMO_MODE;
  const { canManage: canManageArchive, setState: setArchive } = archive;
  const board = useMemo<RowBoard>(() => ({
    jobColumns, activeRole, me, canAddMachine, canManageArchive, setArchive, inspectOffered, people, assignable, machinesByName, machinesLoaded, machinesLoadError,
    isPhone: phone, filesRead, inspectionsRead, act,
  }), [jobColumns, activeRole, me, canAddMachine, canManageArchive, setArchive, inspectOffered, people, assignable, machinesByName, machinesLoaded, machinesLoadError, phone, filesRead, inspectionsRead, act]);
  /** One row's own facts. A row is drawn again only when one of them changes, so each is a kept object or a plain value. */
  const rowOf = (job: WorkshopJob, sectionKey: string): JobRowProps => {
    const running = live.byJob.get(job.id);
    const benchRow = benchByJob.get(job.id);
    return {
      job, sectionKey, board, play: playOf(job), status: statusOf(job), waiting: runViewLabel(playOf(job).view, machineName), running, benchRow, pausedRow: pausedByJob.get(job.id), timers: runTimers(running, benchRow, { bookings, plan: runPlan }, now),
      chips: machinesByJob.get(job.id), files: filesByJob?.get(job.id), relatedTo: job.related_job_id ? jobById.get(job.related_job_id) : undefined, relatedFrom: relatedFrom.get(job.id),
      latestInspection: latestInspection.get(job.id), hasRework: inRework(job) || reworkOf.any.has(job.id), reworkNote: reworkNote(job), partsLine: partsLine(job), cancelNote: cancelNote(job, onItNow(job)),
      tab: showOf(job), manualArchive: archive.manual.get(job.id), stage: stages.get(job.id) ?? DEFAULT_START_STAGE, starting: startingId === job.id, pickerOpen: pickerFor === job.id,
      selected: selectedSet.has(job.id), highlighted: highlightId === job.id,
    };
  };

  // The headline counts. Open = Not started + Running + Waiting for inspection (Complete is not open; an unfinished job is never
  // archived). Complete counts the Complete jobs not archived, as the Complete tab does. The due-date chips count Not started and
  // Running jobs only (the jobs a due-date light is shown on), and say so.
  const countUp = useCallback((jobs: WorkshopJob[]) => {
    const statusCount = (status: JobStatusKey) => jobs.filter((job) => jobStatusOf(job) === status && showOf(job) !== "archived" && !isCancelledJob(job)).length;
    const openCount = jobs.filter((job) => countsAsOpen(job, showOf(job))).length;
    const dueScopeJobs = jobs.filter((job) => inDueScope(job));
    const dueCount = (status: string) => dueScopeJobs.filter((job) => jobMatchesStatus(job, status)).length;
    return {
      open: openCount, status: new Map(JOB_STATUS_KEYS.map((status) => [status, statusCount(status)])), due: new Map(DUE_CHIPS.map((chip) => [chip.value as string, dueCount(chip.value)])),
      rework: jobs.filter((job) => reworkTag(job) !== null).length, internal: jobs.filter((job) => job.is_internal).length,
      done: jobs.filter((job) => showOf(job) === "done").length, archived: jobs.filter((job) => showOf(job) === "archived").length, avgDays: averageJobDays(jobs),
    };
  }, [showOf]);
  // Nothing is counted from a part of the jobs: every number is a dash until the rest is in.
  const counts = useMemo(() => countUp(part ? NO_JOBS : jobs), [countUp, jobs, part]);
  /** A status tile: only that status, on its tab (Open, or Complete). The Open jobs tile and the Show tabs go back to every status. */
  const pickStatus = (status: JobStatusKey) => {
    // Rework is a tag on Running jobs: kept only with the Running tile.
    changeView({ statusTile: status, show: status === "complete" ? "done" : "active", reworkOnly: reworkOnly && status === "running" });
  };
  /** The Rework chip: only the Running jobs tagged Rework (on the Open tab when Complete or Archived was showing). */
  const toggleRework = () => {
    if (reworkOnly) { changeView({ reworkOnly: false }); return; }
    changeView({ reworkOnly: true, statusTile: statusTile === "running" ? statusTile : null, show: show === "done" || show === "archived" ? "active" : show });
  };
  const uncounted = loading || part || Boolean(loadError);
  const stat = (n: number) => (uncounted ? "\u2014" : String(n));
  const tileCompact = "max-xl:px-4 max-xl:py-3";
  const tileValueCompact = "max-xl:mt-2 max-xl:text-2xl";

  const typeAndGroup = (
    <>
      <BoardFilterRow label="Type" groupLabel="Job type">
          {([["all", "All"], ["customer", "Customer"], ["internal", `Internal (${stat(counts.internal)})`]] as const).map(([value, text]) => (
            <Button key={value} size="sm" variant={jobType === value ? "default" : "outline"} aria-pressed={jobType === value} className={cn(jobType === value ? "bg-brand text-brand-ink" : "", secondaryTouch)} onClick={() => changeView({ jobType: value })}>{text}</Button>
          ))}
      </BoardFilterRow>
      <BoardFilterRow label="Group" groupLabel="Group by">
          {([["none", "None"], ["machine", "Machine"]] as const).map(([value, text]) => (
            <Button key={value} size="sm" variant={groupBy === value ? "default" : "outline"} aria-pressed={groupBy === value} className={cn(groupBy === value ? "bg-brand text-brand-ink" : "", secondaryTouch)} onClick={() => changeView({ groupBy: value })}>{text}</Button>
          ))}
      </BoardFilterRow>
    </>
  );
  const tagAndStage = (
    <>
      {/* What the tag means is written beside the chip (note), not left to a hover title. */}
      <BoardFilterRow label="Tag" note="Running jobs put back after a failed inspection (or for replacements)">
        <button type="button" aria-pressed={reworkOnly} onClick={toggleRework}
          className={cn("inline-flex h-8 items-center gap-1.5 rounded-none border px-3.5 text-[0.82rem] transition pointer-coarse:min-h-11", reworkOnly ? "border-ink bg-ink text-white" : "border-line bg-surface text-ink/70 hover:border-ink/25 hover:text-ink")}>
          <span aria-hidden className={cn("size-2 rounded-none", COLOUR_CLASSES.purple.dot)} />{`Rework (${stat(counts.rework)})`}
        </button>
      </BoardFilterRow>
      <FilterBar variant="board" label="Stage" activeValues={[...stageFilters]} defaultActive={[]} options={JOB_STAGES.map((stage) => ({ label: STAGE_LABELS[stage], value: stage }))} onChange={(next) => changeView({ stageFilters: next })} />
    </>
  );

  const View = redesign ? JobsRedesign : LegacyJobsView;
  const actions = (
    <div className="flex flex-wrap items-center gap-2">
          <ColumnToggle tableKey="jobs" />
          <ViewSwitcher value={view} onChange={setView} hideListBelowDesk buttonClassName={workshop ? "pointer-coarse:min-h-12 pointer-coarse:min-w-12" : ""} />
          {isViewer ? null : <Button className={cn("min-h-11 bg-brand text-brand-ink", secondaryTouch)} onClick={() => setNewJobOpen(true)}><Plus className="size-4" /> New job</Button>}
        </div>
  );
  const legacyHeader = (
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="page-title">Job Board</h1>
          <p className="mt-2 text-sm text-slate-500">Jobs are the work in the workshop. Follow each one from start to finish.</p>
        </div>
        {actions}
      </div>
  );

  return (
    <ProblemJobsContext.Provider value={problemIds}>
    <OutsourcedProvider value={outsourced}>
    <View actions={actions} legacyHeader={legacyHeader}>

      <BoardUpdatingNote refreshing={refreshing} />
      {loadError ? (
        <Card><CardContent className="flex flex-wrap items-center justify-between gap-3 p-5"><p className="text-sm text-red-700">{loadError}</p><Button variant="outline" onClick={() => setAttempt((n) => n + 1)}>Retry</Button></CardContent></Card>
      ) : null}
      <OpenProblemsTruncatedNotice visible={problemsTruncated} onRetry={() => setProblemsAttempt((n) => n + 1)} />
      <BoardWorkArea refreshing={refreshing} className="empty:hidden"><OutsourcedPanel part={part} /></BoardWorkArea>

      {/* Below desktop width (tablets) the tiles are shorter and three to a row, so the list starts higher up the screen. */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6 xl:gap-4">
        <StatTile label="Open jobs" value={stat(counts.open)} tone="neutral" className={tileCompact} valueClassName={tileValueCompact} labelClassName={BOARD_KPI_LABEL} sub="Not started, running or waiting" hint="Not started + Running + Waiting for inspection. Complete jobs are not counted." active={show === "active" && !statusTile} onClick={() => changeView({ statusTile: null, show: "active" })} />
        {([
          ["not_started", "neutral", "No work yet", "Open: no work started yet"],
          // Each sub says on screen what the tile's hover hint says (rework included, not archived), so the hint adds nothing hidden.
          ["running", "info", "In progress, rework included", "Open: started, not finished (rework included)"],
          ["waiting_for_inspection", "warn", "Finished, not passed", "Open: finished, not yet passed"],
          ["complete", "good", "Passed, not archived", "Passed inspection; not archived"],
        ] as const).map(([status, tone, sub, hint]) => (
          <StatTile key={status} label={JOB_STATUS_LABELS[status]} value={stat(counts.status.get(status) ?? 0)} tone={tone} className={tileCompact} valueClassName={tileValueCompact} labelClassName={BOARD_KPI_LABEL} sub={sub} hint={hint} active={statusTile === status} onClick={() => pickStatus(status)} />
        ))}
        <StatTile
          className={tileCompact}
          valueClassName={tileValueCompact}
          labelClassName={BOARD_KPI_LABEL}
          label="Average job time"
          value={part ? "\u2014" : formatAverageJobTime(counts.avgDays, timeUnit)}
          sub={<span className="flex flex-wrap items-center gap-1">Start to finish.{" "}
            {(["hours", "days"] as const).map((unit) => (
              <button key={unit} type="button" aria-pressed={timeUnit === unit} onClick={() => chooseTimeUnit(unit)} className={`rounded-none px-1.5 py-0.5 text-xs font-semibold ${workshop ? "pointer-coarse:min-h-12 pointer-coarse:min-w-12" : "pointer-coarse:min-h-11 pointer-coarse:min-w-11"} ${timeUnit === unit ? "bg-brand text-brand-ink" : "border border-slate-300 text-slate-600 dark:text-slate-300"}`}>{unit === "hours" ? "Hours" : "Days"}</button>
            ))}</span>}
        />
      </div>

      {/* Every filter row has the same fixed label column (components/board-heading), so the labels line up at every width. */}
      <div className="space-y-3">
      <BoardFilterRow label="Show">
          {([["active", `Open (${stat(counts.open)})`], ["done", `Complete (${stat(counts.done)})`], ["archived", `Archived (${stat(counts.archived)})`], ["all", "All"]] as const).map(([value, text]) => (
            <Button key={value} size="sm" variant={show === value ? "default" : "outline"} aria-pressed={show === value} className={cn(show === value ? "bg-brand text-brand-ink" : "", secondaryTouch)} onClick={() => changeView({ statusTile: null, show: value })}>{text}</Button>
          ))}
      </BoardFilterRow>
      {!redesign && typeAndGroup}
      {listFilter ? <ListFilterNotice label={JOB_FILTER_LABELS[listFilter] ?? listFilter} onClear={clearListFilter} /> : null}
      <FilterBar variant="board" label="Due" groupLabel="Due (Not started and Running jobs)" note="Not started and Running jobs only" activeValues={[...statusFilters]} options={[{ label: "All", value: "all" }, ...DUE_CHIPS.map((chip) => ({ label: `${chip.label} (${stat(counts.due.get(chip.value) ?? 0)})`, value: chip.value }))]} onChange={(next) => changeView({ statusFilters: next })} />
      {redesign ? (
        <JobsSecondaryFilters count={Number(jobType !== "all") + Number(groupBy !== "none") + Number(reworkOnly) + stageFilters.size}>
          {typeAndGroup}
          {tagAndStage}
        </JobsSecondaryFilters>
      ) : tagAndStage}
      <JobLookup jobs={part ? NO_JOBS : jobs} matching={part ? NO_JOBS : matching} shown={visible.length} ready={!uncounted && jobs.length > 0} value={lookup} onChange={(next) => changeView({ lookup: next })} onDateLeft={settleDates} onShowAll={() => { clearListFilter(); changeView(EVERY_JOB); }} />
      </div>

      <BoardWorkArea refreshing={refreshing} className={redesign ? "space-y-4" : "space-y-6"}>
      {/* With a job ticked, the selection bar sticks just below the app's top bar (components/topbar: sticky top-0, h-16) while the
          board scrolls, in the brand navy with light text. Its padding is there unticked too, so ticking a job moves nothing.
          On a phone (below sm) the toolbar is three columns, ticked or not, so the bar is two rows of 48px controls (a third while a
          ticked job can be archived or restored) instead of four wrapped lines: the same buttons in the same order, their words wrapping inside them. */}
      <div data-testid="selection-bar" data-selected={selectedIds.length ? "true" : undefined} className={cn("-mx-2 p-2", SELECTION_BAR_PHONE, selectedIds.length ? "sticky top-16 z-20 bg-brand text-brand-ink [&_[role=status]]:text-brand-ink" : "")}>
      <ListToolbar
        visibleCount={part ? 0 : visible.length}
        selectedCount={selectedIds.length}
        disableEmptyButtons
        buttonClassName={rowTouch}
        statusText={part ? <span data-testid="selection-summary">Loading every job…</span> : <span data-testid="selection-summary"><strong className={cn("font-semibold", selectedIds.length ? "" : "text-ink")}>{selectedIds.length} selected</strong>{` of ${visible.length} filtered job${visible.length === 1 ? "" : "s"}.`}</span>}
        onSelectAll={() => tickAllShown(true)}
        onClear={() => { setSelectedIds([]); ticks.resetAnchor(); }}
        onPrint={printWorkshopPack}
        printLabel="Print Workshop Pack"
        exports={[
          { label: "CSV", title: scopeTitle, onSelect: () => void exportSpreadsheet("csv", "Jobs", JOB_COLUMNS, exportScope, "jobs") },
          { label: "Excel", title: scopeTitle, onSelect: () => void exportSpreadsheet("xlsx", "Jobs", JOB_COLUMNS, exportScope, "jobs") },
          { label: "Word", title: scopeTitle, onSelect: () => void exportRows("word", EXPORT_TITLES.jobs, selectedJobRows(), "jobs") },
          { label: "PDF", title: scopeTitle, onSelect: () => void exportRows("pdf", EXPORT_TITLES.jobs, selectedJobRows(), "jobs") },
        ]}
        actions={isViewer ? null : (
          <>
            <Button disabled={saving || !selectedIds.length || Boolean(finishBlocked)} className={cn(primaryTouch, workshop ? "pointer-coarse:min-h-16" : "")} title={selectedIds.length ? finishBlocked ?? undefined : "Select at least one job first"} variant="finish" onClick={() => setBulkKind("finish")}>{`Finish Selected (${selectedIds.length})`}</Button>
            {/* A disabled button shows no title on a tap: why Finish Selected can't be used is written beside it. */}
            {selectedIds.length && finishBlocked ? <span data-testid="finish-blocked" className="text-sm">{`${finishBlocked}.`}</span> : null}
            <ArchiveSelectedJobs jobs={visible.filter((job) => selectedSet.has(job.id))} archive={archive} isArchived={(job) => showOf(job) === "archived"} disabled={saving || refreshing || loading} buttonClassName={rowTouch}
              onConfirmed={(ids) => setSelectedIds((current) => current.filter((id) => !ids.includes(id)))} />
          </>
        )}
      />
      </div>
      <div className="flex empty:hidden"><BatchTraceabilityButton /></div>
      <p className="text-sm text-slate-600 dark:text-slate-300">
        Print, export and Finish apply to the selected jobs only.
        {/* The Export menu's scope, on screen as well as in its items' hover titles. */}
        {part ? null : ` ${scopeTitle}.`}
      </p>

      {!loading && !loadError && !jobs.length ? (
        <Card><CardContent className="p-8 text-center text-sm text-slate-500" data-testid="empty-hint">{jobsEmptyHint(activeRole)}</CardContent></Card>
      ) : null}

      <BoardNow saving={saving} machineUse={machineUse}>
      {view === "table" ? (
      <Card className="hidden md:block">
        <CardContent className="p-0">
          <Table className="table-fixed board-sticky">
            <TableHeader className={BOARD_TABLE_HEADINGS}>
              <TableRow>
                <TableHead className="w-10 pointer-coarse:w-14"><SelectBox boxClassName={boxTouch} aria-label={`Select all ${visible.length} filtered jobs`} checked={allFilteredSelected} onChange={(event) => tickAllShown(event.target.checked)} /></TableHead>
                {jobColumns.map((column) => <TableHead key={column.key} className={column.width}>{column.label}</TableHead>)}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.drawn.flatMap((section) => [
                ...(section.title ? [<TableRow key={`group-${section.key}`} data-group-row="" className="bg-slate-100/80 dark:bg-white/5"><TableCell colSpan={jobColumns.length + 1}>{groupHeading(section)}</TableCell></TableRow>] : []),
                ...section.jobs.map((job) => <JobTableRow key={boardRowKey(section.key, job.id)} {...rowOf(job, section.key)} />),
              ])}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
      ) : null}

      {view === "list" ? (
        <Card className="hidden md:block">
          <CardContent className="p-0">
            {/* Compact rows; the same columns as the Table (the card scrolls sideways when they do not fit); progress, release and archive on expand. */}
            <Table className="table-fixed board-sticky-list" aria-label="Jobs">
              <TableHeader className={BOARD_TABLE_HEADINGS}>
                <TableRow>
                  <TableHead className="w-9 pointer-coarse:w-14"><SelectBox boxClassName={boxTouch} aria-label={`Select all ${visible.length} filtered jobs`} checked={allFilteredSelected} onChange={(event) => tickAllShown(event.target.checked)} /></TableHead>
                  <TableHead className="w-8 pointer-coarse:w-14"><span className="sr-only">Details</span></TableHead>
                  {/* The same fields in the same order as the Table and the Cards (columns parity), from the one shared list. */}
                  {jobColumns.map((column) => column.key === "actions"
                    ? <TableHead key={column.key} className={isViewer ? "w-40" : "w-[22rem]"}><span className="sr-only">Actions</span></TableHead>
                    : <TableHead key={column.key} className={column.listWidth}>{column.label}</TableHead>)}
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.drawn.flatMap((section) => [
                  ...(section.title ? [<TableRow key={`group-${section.key}`} data-group-row="" className="bg-slate-100/80 dark:bg-white/5"><TableCell colSpan={jobColumns.length + 2}>{groupHeading(section)}</TableCell></TableRow>] : []),
                  ...section.jobs.map((job) => <JobListRow key={boardRowKey(section.key, job.id)} {...rowOf(job, section.key)} expanded={expandedIds.includes(job.id)} />),
                ])}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      ) : null}

      {view === "cards" && !phone ? (
        <div className="hidden space-y-4 md:block">
          {rows.drawn.map((section) => (
            <div key={section.key} className="space-y-2">
              {section.title ? <h2 className="px-1">{groupHeading(section)}</h2> : null}
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">{section.jobs.map((job) => <JobCardRow key={job.id} {...rowOf(job, section.key)} />)}</div>
            </div>
          ))}
        </div>
      ) : null}

      {/* One card list at a time: this one on a phone, the one above from 768px, so a job's card is in the page once. After a jump to a job every card is measured (`jumped`). */}
      {phone ? (
        <div className="space-y-3 md:hidden">
          {rows.drawn.map((section) => (
            <div key={section.key} className="space-y-3" data-rows-offscreen={jumped ? undefined : ""} style={{ "--row-offscreen": "63rem" } as CSSProperties}>
              {section.title ? <h2 className="px-1">{groupHeading(section)}</h2> : null}
              {section.jobs.map((job) => <JobCardRow key={job.id} {...rowOf(job, section.key)} sheet />)}
            </div>
          ))}
        </div>
      ) : null}
      {/* Under the table's headings, where the rows will be: neither what is above nor the headings move when they arrive. */}
      {(redesign && loading) || (part && !visible.length) ? <LoadingState label="Loading jobs" /> : null}
      </BoardNow>
      {part ? null : <JobsPaginationBar shownCount={rows.shown} totalCount={rows.total} noun={groupBy === "machine" ? "rows" : "jobs"} pageSize={JOBS_PAGE_SIZE} onShowMore={rows.showMore} onShowAll={rows.showAll} />}
      </BoardWorkArea>

      {/* New job is the one dialog opened from outside the parts that wait for the jobs, so it is drawn when it is asked for. */}
      <AfterFirstDraw wait={(loading || refreshing) && !newJobOpen}>
      <FinishConfirm
        jobIds={confirmOne?.kind === "finish" ? [confirmOne.id] : []}
        open={Boolean(confirmOne && confirmOneJob)}
        title={confirmOne && confirmOneJob ? `${confirmOne.kind === "pause" ? "Pause" : "Finish"} ${confirmOneJob.job_no}?` : "Confirm"}
        description={confirmOne ? `Are you sure you want to ${confirmOne.kind === "pause" ? "pause" : "finish"} this job?` : ""}
        confirmLabel={confirmOne?.kind === "pause" ? "Pause job" : "Finish job"}
        busy={saving}
        onCancel={() => setConfirmOne(null)}
        onConfirm={confirmOneAction}
      />

      <BulkFinishConfirmDialog
        bulkKind={bulkKind}
        bulkPlan={bulkPlan}
        selectedCount={selectedIds.length}
        visibleIds={visibleIds}
        saving={saving}
        onCancel={() => setBulkKind(null)}
        onConfirm={confirmBulk}
      />

      <JobDeliveryNoteDialog job={deliveryNoteJob} onClose={() => setDeliveryNoteJob(null)} />
      <Dialog open={Boolean(worksheetJob)} onOpenChange={(open) => !open && closeWorksheet()}>
        {/* The Close X now comes first in the sticky header, so opening would focus it: start on the first field instead, or on the
            dialog itself while the form is still loading. */}
        <DialogContent className="max-w-4xl" hideClose onOpenAutoFocus={(event) => {
          event.preventDefault();
          const content = event.currentTarget as HTMLElement | null;
          const first = content?.querySelector<HTMLElement>("input:not([type=hidden]):not([disabled]), select:not([disabled]), textarea:not([disabled])");
          (first ?? content)?.focus();
        }}>
          <DialogHeader stickyClose><DialogTitle>Worksheet - {worksheetJob?.job_no}</DialogTitle></DialogHeader>
          <DialogDescription className="-mt-6">Single part worksheet. Fill in the shop-floor fields and save.</DialogDescription>
          {worksheetJob ? <JobOpeningProvider jobId={worksheetJob.id}>
          <BoughtInProfit kind="job" id={worksheetJob.id} />
          <JobMarginCard jobId={worksheetJob.id} />
          {!worksheetJob.finished_at ? <WorksheetBenchNote state={jobBench(worksheetJob, { benchByJob, byJob: live.byJob })} /> : null}
          <JobWorksheetForm key={worksheetJob.id} job={worksheetJobOf(worksheetJob)} onDirtyChange={setWorksheetDirty} onSaved={(ws, row) => changeJobs((current) => current.map((item) => (item.id === worksheetJob.id ? (row ? rowToJob(row) : { ...item, description: ws.description }) : item)))}>
            <JobDrawingRevision key={`drawing-${worksheetJob.id}`} jobId={worksheetJob.id} role={activeRole} />
            <JobProblemsPanel key={`problems-${worksheetJob.id}`} jobId={worksheetJob.id} jobNo={worksheetJob.job_no} onChanged={() => setProblemsAttempt((n) => n + 1)} />
            <JobPhotos key={`photos-${worksheetJob.id}`} jobId={worksheetJob.id} jobNo={worksheetJob.job_no} />
            <ActivityPanel table="jobs" recordId={worksheetJob.id} className="mt-4" />
          </JobWorksheetForm>
          </JobOpeningProvider> : null}
        </DialogContent>
      </Dialog>

      <DiscardWorksheetDialog
        open={confirmDiscard}
        onOpenChange={setConfirmDiscard}
        onDiscard={() => { setConfirmDiscard(false); setWorksheetDirty(false); setWorksheetJob(null); }}
      />

      <NewJobDialog
        open={newJobOpen}
        role={activeRole}
        jobs={jobs.map((job) => ({ id: job.id, job_no: job.job_no, description: job.description }))}
        jobsLoading={loading || refreshing}
        onClose={() => setNewJobOpen(false)}
        onCreated={(created) => {
          setNewJobOpen(false);
          toast.success(`${created.job_no} created`);
          setAttempt((n) => n + 1);
          goToJob(created.job_id);
        }}
      />

      <PausedMachineDialog
        key={prompt ? `${prompt.job.id}-${prompt.rows.map((r) => r.paused_run_id).join(",")}` : "none"}
        open={Boolean(prompt)}
        title={prompt ? (prompt.rows.length ? `Check before using ${prompt.rows.map((r) => machineName(r.machine_id)).join(", ")}` : `Take over for ${prompt.job.job_no}?`) : ""}
        rows={prompt?.rows ?? []}
        machineName={machineName}
        takeover={prompt?.takeover}
        busy={saving}
        onCancel={() => setPrompt(null)}
        onConfirm={(reason) => {
          if (!prompt) return;
          const { job, pick, rows, takeover } = prompt;
          setPrompt(null);
          startRun(job, pick, pausedAckPayload(rows), takeover.length > 0, reason);
        }}
      />

      <ReleaseMachineDialog
        row={releaseRow}
        reason={releaseReason}
        saving={saving}
        onReasonChange={setReleaseReason}
        onCancel={() => setReleaseRow(null)}
        onConfirm={() => releaseRow && releaseMachine(releaseRow, releaseReason.trim())}
      />

      <JobMachinesDialog job={machineJob ? { id: machineJob.id, job_no: machineJob.job_no } : null} role={activeRole} onClose={() => setMachineJob(null)} onSaved={() => { void loadJobMachines().then((map) => { if (map) setMachinesByJob(map); }); refreshRunHours(); }} />

      <ReworkDialog job={reworkJob} role={activeRole} onClose={() => setReworkJob(null)} onChanged={() => setAttempt((n) => n + 1)} />

      <ReopenJobDialog job={reopenFor} onClose={() => setReopenFor(null)} onReopened={(job, message) => onReopened(job as WorkshopJob, message)} onWaiting={(_job, message) => { setReopenFor(null); toast.info(message); }} />
      <CancelOrderDialog request={cancelRequest} orgId={profile?.organization_id} onClose={() => setCancelRequest(null)} onChanged={() => { setAttempt((n) => n + 1); void loadLive(false); }} />
      <ReleaseEarlyDialog job={releaseFor} onClose={() => setReleaseFor(null)} onReleased={(message) => { boardChanged(); setReleaseFor(null); toast.success(message); }} />
      <InspectionDialog job={inspectJob} isAdmin={activeRole === "admin"} onClose={() => setInspectJob(null)} onRecorded={(done) => inspectJob && onInspected(inspectJob, done)} />

      <SendJobToWorkshopDialog
        job={sendJob}
        defaultEmail={profile?.workshop_email ?? ""}
        saving={saving}
        onClose={() => setSendJob(null)}
        onSubmit={sendToWorkshop}
      />
      </AfterFirstDraw>
    </View>
    </OutsourcedProvider>
    </ProblemJobsContext.Provider>
  );
}


function LegacyJobsView({ legacyHeader, children }: JobsViewProps) {
  return <div className="space-y-6">{legacyHeader}{children}</div>;
}
