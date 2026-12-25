"use client";

/**
 * BOUNDARY (Module 2 — Jobs): the admin-only "Live job margin" card on a job's worksheet dialog. READ-ONLY: it never writes.
 * Inputs: the job id; the person's role and hidden sections come from useUser. Output: a small collapsible summary (revenue and its
 * basis, direct supplier PO spend with open vs received, rework material, gross margin after those costs, actual hours).
 * Renders nothing and reads nothing for office, workshop, viewer, demo mode, an unconfigured Supabase or a database without 124.
 * A failed read shows an error with Retry; a capped list shows "may be incomplete". Never shows £0 for a value it could not read.
 * Must not change: read-only, admin-only; the figures' rules live in lib/jobs/job-margin.ts.
 */
import { useCallback, useEffect, useState } from "react";

import { useJobOpening } from "@/components/jobs/job-opening-context";
import { fmtDate } from "@/lib/dates";
import { databaseHas124 } from "@/lib/db-features";
import { DEMO_MODE } from "@/lib/demo";
import { MAX_LIST_ROWS } from "@/lib/fetch-all";
import { type JobMargin, NOT_LINKED_TEXT } from "@/lib/jobs/job-margin";
import { canSeeJobMargin, loadJobMargin } from "@/lib/jobs/load-job-margin";
import { plannedVsActualEnabled } from "@/lib/jobs/planned-vs-actual-switch";
import { useOrgSettings } from "@/lib/org-settings";
import { fromPence, gbp } from "@/lib/money";
import { isSupabaseConfigured, supabase } from "@/lib/supabase";
import { useUser } from "@/lib/use-user";

export const MARGIN_INCOMPLETE_TEXT = `These figures may be incomplete: a list reached the ${MAX_LIST_ROWS.toLocaleString("en-GB")}-record read limit.`;
export const MARGIN_ERROR_TEXT = "Job margin can't be read right now.";
const money = (pence: number | null | undefined) => (pence === null || pence === undefined ? "Unavailable" : gbp(fromPence(pence)));

export function JobMarginCard({ jobId }: { jobId: string }) {
  const { activeRole, hiddenSections } = useUser();
  const { hiddenNav } = useOrgSettings();
  const pvaOn = plannedVsActualEnabled(hiddenNav);
  const show = canSeeJobMargin(activeRole) && !DEMO_MODE && isSupabaseConfigured && !jobId.startsWith("demo");
  const [has124, setHas124] = useState<boolean | null>(null);
  const [data, setData] = useState<JobMargin | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const opening = useJobOpening(jobId);
  const hiddenKey = (hiddenSections ?? []).join(",");

  useEffect(() => {
    if (!show) return;
    let active = true;
    void databaseHas124().then((present) => { if (active) setHas124(present); });
    return () => { active = false; };
  }, [show]);

  useEffect(() => {
    if (!show || !has124 || !supabase) return;
    let active = true;
    setData(null);
    setFailed(false);
    loadJobMargin(supabase, { jobId, role: activeRole, hiddenSections: hiddenKey ? hiddenKey.split(",") : [], plannedVsActual: pvaOn }, undefined, opening)
      .then((result) => { if (active) setData(result); })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [show, has124, jobId, activeRole, hiddenKey, pvaOn, attempt, opening]);

  const retry = useCallback(() => { opening?.forget(); setAttempt((n) => n + 1); }, [opening]);

  if (!show || has124 === false) return null;
  // Not known yet, and while it is worked out: the card's own height, so the worksheet under it doesn't move.
  if (has124 === null) return <div aria-hidden className="h-[2.375rem] rounded-lg border border-slate-200 bg-slate-50" />;
  if (failed) {
    return (
      <p className="text-xs text-muted-foreground" data-testid="job-margin" data-state="error">
        {MARGIN_ERROR_TEXT} <button type="button" className="font-medium underline" onClick={retry}>Retry</button>
      </p>
    );
  }
  if (!data) return <p className="flex min-h-[2.375rem] items-center text-xs text-muted-foreground" data-testid="job-margin" data-state="loading">Working out job margin…</p>;
  return <JobMarginSummary data={data} />;
}

/** The figures themselves (no reads): exported so the rendering can be unit tested. */
export function JobMarginSummary({ data }: { data: JobMargin }) {
  const { revenue, spend } = data;
  const loss = data.marginPence !== null && data.marginPence < 0;
  const revenueText = revenue.basis === "not_linked" ? NOT_LINKED_TEXT : money(revenue.pence);
  return (
    <details className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-2 text-sm" data-testid="job-margin" data-state="ready">
      <summary className="cursor-pointer select-none">
        <span className="font-semibold">Job margin (admin)</span>{" "}
        <span data-testid="job-margin-headline" className={loss ? "font-semibold text-red-700 dark:text-red-300" : "text-slate-700"}>
          {data.marginPence === null ? "Margin unavailable" : `${money(data.marginPence)}${data.marginPct === null ? "" : ` (${data.marginPct.toFixed(1)}%)`}`}
        </span>
        {spend && spend.openCount ? <span className="ml-2 text-xs text-amber-800" data-testid="job-margin-open-pos">{spend.openCount} PO{spend.openCount === 1 ? "" : "s"} awaiting delivery</span> : null}
      </summary>
      {data.truncated ? <p className="mt-1 text-xs font-semibold text-red-700" data-testid="job-margin-incomplete">{MARGIN_INCOMPLETE_TEXT}</p> : null}
      <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs">
        <dt>Revenue</dt>
        <dd data-testid="job-margin-revenue" data-basis={revenue.basis}>{revenueText} <span className="text-slate-500">{revenue.basis === "not_linked" ? revenue.reason : revenue.pence === null ? revenue.reason : `${revenue.label}, ex VAT`}</span></dd>
        <dt>Supplier POs</dt>
        <dd data-testid="job-margin-spend">{spend && !spend.count && spend.pence === 0 ? "None linked (£0.00)" : spend ? `${money(spend.pence)} ex VAT · ${spend.count} order${spend.count === 1 ? "" : "s"} (${spend.receivedCount} received, ${spend.openCount} open)` : "Unavailable: purchase orders are not available to you"}</dd>
        <dt>Rework material</dt>
        <dd data-testid="job-margin-rework">{money(data.reworkPence)}</dd>
        <dt>Gross margin</dt>
        <dd className="font-semibold">{data.marginPence === null ? "Unavailable" : money(data.marginPence)} <span className="font-normal text-slate-500">revenue less supplier POs and rework material; labour and machine time not costed</span></dd>
        <dt>Actual hours</dt>
        <dd data-testid="job-margin-hours">{data.hours ? `${data.hours.machine.toFixed(2)} h machine${data.hours.bench ? ` · ${data.hours.bench.toFixed(2)} h bench` : ""} · ${data.hours.labour.toFixed(2)} h labour` : "Unavailable"}</dd>
      </dl>
      {spend && spend.open.length ? (
        <ul className="mt-2 space-y-0.5 text-xs" data-testid="job-margin-open-list">
          {spend.open.map((po) => (
            <li key={po.id}>{po.ref}{po.supplier ? ` · ${po.supplier}` : ""} · {po.status.replace("_", " ")}{po.expectedDelivery ? ` · due ${fmtDate(po.expectedDelivery)}` : ""} · {money(po.pence)}</li>
          ))}
        </ul>
      ) : null}
    </details>
  );
}
