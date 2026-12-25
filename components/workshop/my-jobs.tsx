"use client";

/**
 * The workshop dashboard's "My jobs" (shop-floor tablet): one card per job assigned to the operator, with one big main action and a big
 * Pause tap. Every action only opens the job on the Job Board (/jobs?job=<id>, which shows and highlights it), where the board's own
 * buttons do the work, so the offline path (outbox, machine pick, paused-machine prompt) is the board's, unchanged. Without access to
 * the Job Board the cards show the same details and no Job Board actions. Open drawing and Problem (migration 117) sit under the details
 * (components/workshop/my-job-extras); they do not start, pause or finish anything. Each card also shows the parts logged ("12 of 50 parts")
 * with a "+1 part" button once the database has migration 118 (components/workshop/my-job-parts); that writes the count itself and needs a connection.
 */
import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, Eye, PauseCircle, Play, Wrench } from "lucide-react";

import { StatusBadge } from "@/components/status-badge";
import { MyJobExtras } from "@/components/workshop/my-job-extras";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { MyJobParts } from "@/components/workshop/my-job-parts";
import { OpenProblemsTruncatedNotice } from "@/components/job-problems";
import { ReadyLink } from "@/components/ui/ready-link";
import { fmtDate } from "@/lib/dates";
import { JOB_STATUS_BADGE, JOB_STATUS_LABELS, reworkTag, stageLabel, stageOf } from "@/lib/job-flow";
import { jobHref } from "@/lib/job-link";
import { loadOpenProblems, problemsFor, type OpenProblem, type OpenProblems } from "@/lib/job-problems";
import { NO_PARTS, loadPartsDone, type PartsTotals } from "@/lib/job-parts";
import { CANCELLED_STILL_RUNNING, DUE_CHIPS } from "@/lib/job-status";
import { myJobAction, myJobOffersPause, type MyJob, type MyJobAction } from "@/lib/my-jobs";
import { COLOUR_CLASSES } from "@/lib/status-colours";
import { supabase } from "@/lib/supabase";
import { useMaybeUser } from "@/lib/use-user";
import { cn } from "@/lib/utils";

const DUE_WORD = Object.fromEntries(DUE_CHIPS.map((chip) => [chip.value, chip.label])) as Record<MyJob["dueLight"], string>;
const ACTION_ICON: Record<MyJobAction["kind"], React.ElementType> = { start: Play, finish: CheckCircle2, rework: Wrench, view: Eye };

export function MyJobs({ jobs, role, canOpenJobs, initialProblems, initialParts }: { jobs: MyJob[]; role: string | null | undefined; canOpenJobs: boolean; initialProblems?: OpenProblems; initialParts?: PartsTotals }) {
  // Open problems on these jobs (migration 117). Until the database says it has them, nothing about Problems shows (fail closed).
  const [state, setState] = useState<OpenProblems>(initialProblems ?? { available: null, problems: [] });
  const readOnly = useMaybeUser()?.session?.read_only ?? false;
  const ids = jobs.map((job) => job.id).join(",");
  const reload = useCallback(async () => {
    if (!supabase || !ids) return;
    setState(await loadOpenProblems(supabase, ids.split(",")));
  }, [ids]);
  useEffect(() => { void reload(); }, [reload]);
  // Parts done on each job (migration 118): read once for the cards shown, and again after an entry. Until the database answers that it has
  // 118 the cards show no count and no parts button (lib/job-parts, fail closed). `initialParts`: what a test starts from (no read is made).
  const [parts, setParts] = useState<PartsTotals>(initialParts ?? NO_PARTS);
  const reloadParts = useCallback(async () => {
    if (!supabase || !ids) return;
    setParts(await loadPartsDone(supabase, ids.split(",")));
  }, [ids]);
  useEffect(() => {
    if (initialParts) return;
    void reloadParts();
  }, [initialParts, reloadParts]);
  return (
    <Card data-testid="my-jobs">
      <CardHeader className="flex flex-wrap items-baseline justify-between gap-2">
        <CardTitle>My jobs</CardTitle>
        <p className="text-sm text-muted-foreground">{jobs.length} job{jobs.length === 1 ? "" : "s"}</p>
      </CardHeader>
      <CardContent className="space-y-4">
        <OpenProblemsTruncatedNotice visible={Boolean(state.truncated)} onRetry={() => void reload()} />
        {jobs.map((job) => <MyJobCard key={job.id} job={job} role={role} canOpenJobs={canOpenJobs} available={state.available} problems={problemsFor(state.problems, job.id)} readOnly={readOnly} onReported={() => void reload()} parts={parts} onLogged={() => void reloadParts()} />)}
      </CardContent>
    </Card>
  );
}

function MyJobCard({ job, role, canOpenJobs, available, problems, readOnly, onReported, parts, onLogged }: { job: MyJob; role: string | null | undefined; canOpenJobs: boolean; available: boolean | null; problems: OpenProblem[]; readOnly: boolean; onReported: () => void; parts: PartsTotals; onLogged: () => void }) {
  const action = myJobAction(job, role);
  const Icon = ACTION_ICON[action.kind];
  const tag = reworkTag(job);
  const what = [job.customer, job.description, job.quantity != null ? `qty ${job.quantity}` : ""].filter(Boolean).join(" · ");
  const href = jobHref(job);
  return (
    <article data-testid="my-job" data-job-id={job.id} data-problem={problems.length ? "open" : undefined} aria-label={job.jobNo} className={cn("min-w-0 space-y-4 rounded-lg border bg-surface p-4", problems.length ? `border-2 ${COLOUR_CLASSES.red.edge}` : "border-line")}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <p className="min-w-0 font-mono text-2xl font-semibold break-all text-ink">{job.jobNo}</p>
        {/* Status, rework and due light: each a badge with its word, never colour alone. */}
        <span className="inline-flex flex-wrap items-center gap-1 text-xs font-semibold">
          {job.cancelled ? <StatusBadge status="cancelled" label={CANCELLED_STILL_RUNNING} className="h-auto whitespace-normal text-left" /> : <StatusBadge status={JOB_STATUS_BADGE[job.status]} label={JOB_STATUS_LABELS[job.status]} />}
          {tag ? <StatusBadge status={tag.status} label={tag.label} /> : null}
          {problems.length ? <StatusBadge data-testid="my-job-problem-tag" status="problem" label="Problem" /> : null}
          {job.cancelled ? null : <StatusBadge data-testid="my-job-due" status={job.dueLight} label={DUE_WORD[job.dueLight]} />}
        </span>
      </div>
      {what ? <p className="text-base break-words text-ink">{what}</p> : null}
      <dl className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
        {stageOf(job.stage) ? <div><dt className="inline text-muted-foreground">Stage </dt><dd className="inline font-semibold text-ink">{stageLabel(job.stage)}</dd></div> : null}
        <div><dt className="inline text-muted-foreground">Due </dt><dd className="inline font-semibold text-ink">{job.due ? fmtDate(job.due) : DUE_WORD.no_due_date}</dd></div>
      </dl>
      {job.notes ? (
        <div data-testid="my-job-notes" className="border-l-4 border-brand bg-brand-soft px-4 py-3 text-ink">
          <p className="text-sm font-semibold">Specification</p>
          <p className="mt-1 text-base font-medium whitespace-pre-line break-words">{job.notes}</p>
        </div>
      ) : null}
      <MyJobExtras jobId={job.id} jobNo={job.jobNo} role={role} available={available} problems={problems} readOnly={readOnly} onReported={onReported} />
      <MyJobParts jobId={job.id} jobNo={job.jobNo} quantity={job.quantity} role={role} parts={parts} onLogged={onLogged} />
      {canOpenJobs ? (
        <div className="space-y-3">
          <Button asChild className="h-auto min-h-14 w-full whitespace-normal px-4 py-3 text-lg font-semibold pointer-coarse:h-auto pointer-coarse:min-h-14">
            <ReadyLink href={href} data-testid="my-job-action" data-kind={action.kind} aria-label={`${action.label}: ${job.jobNo}`}><Icon className="size-5" />{action.label}</ReadyLink>
          </Button>
          {myJobOffersPause(job, role) ? (
            <Button asChild variant="outline" className="h-auto min-h-12 w-full whitespace-normal px-4 py-2 text-base font-semibold pointer-coarse:h-auto pointer-coarse:min-h-12 sm:w-auto">
              <ReadyLink href={href} data-testid="my-job-pause" aria-label={`Pause or resume ${job.jobNo} on the Job Board`}><PauseCircle className="size-5" />Pause or resume</ReadyLink>
            </Button>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}
