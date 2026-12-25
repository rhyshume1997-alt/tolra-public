"use client";

/**
 * BOUNDARY (module 2, Machine Schedule): the plan figures for the open runs that have no booking, and when they are read again.
 * Inputs: those runs, and how many times the person has come back to the page. Outputs: the plan hours per job and machine (lib/run-plan), or
 * null while they are not known.
 * Must not change: figures are kept with the runs they were read for, so a new run never shows an old run's figures; a failed read shows
 * elapsed time only. They are read when the runs change, when the person comes back, and every PLAN_REREAD_MS while the page is visible; a
 * failed read is tried again after PLAN_RETRY_MS.
 */
import { useEffect, useMemo, useState } from "react";

import { type RunPlan, loadRunPlan } from "@/lib/run-plan";

export const PLAN_REREAD_MS = 5 * 60_000;
export const PLAN_RETRY_MS = 60_000;

export function useRunPlan(runs: { run_id: string; job_id: string }[], returns: number): Map<string, RunPlan> | null {
  // The runs as text: the same runs read again are the same value, so nothing is asked for twice.
  const sig = useMemo(() => JSON.stringify(runs.map((r) => [r.run_id, r.job_id])), [runs]);
  const [read, setRead] = useState<{ sig: string; map: Map<string, RunPlan> } | null>(null);
  useEffect(() => {
    const jobIds = (JSON.parse(sig) as [string, string][]).map(([, jobId]) => jobId);
    if (!jobIds.length) return;
    let latest = 0;
    let retry: number | undefined;
    const askIfVisible = () => { if (document.visibilityState !== "hidden") ask(); };
    const ask = () => {
      const mine = ++latest;
      window.clearTimeout(retry);
      const failed = () => { if (mine === latest) retry = window.setTimeout(askIfVisible, PLAN_RETRY_MS); };
      void loadRunPlan(jobIds).then((map) => { if (!map) failed(); else if (mine === latest) setRead({ sig, map }); }, failed);
    };
    ask();
    const timer = window.setInterval(askIfVisible, PLAN_REREAD_MS);
    return () => { latest += 1; window.clearTimeout(retry); window.clearInterval(timer); };
  }, [sig, returns]);
  return read?.sig === sig ? read.map : null;
}
