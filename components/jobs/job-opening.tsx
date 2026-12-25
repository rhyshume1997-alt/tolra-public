"use client";

/**
 * BOUNDARY (module 2, Jobs): one opened job, around the panels inside it (lib/jobs/job-opening has the rules of what they share).
 * Inputs: the job's id and the panels. Output: the panels, unchanged; each finds the shared reads with useJobOpening (job-opening-context).
 * Must not change: an opening starts with nothing read but what its own press began (lib/jobs/job-press.ts), and nothing is shared in demo mode.
 */
import { type ReactNode, useMemo } from "react";

import { JobOpeningContext } from "@/components/jobs/job-opening-context";
import { openedJob } from "@/lib/jobs/job-press";

export function JobOpeningProvider({ jobId, children }: { jobId: string; children: ReactNode }) {
  const opening = useMemo(() => openedJob(jobId), [jobId]);
  return <JobOpeningContext.Provider value={opening}>{children}</JobOpeningContext.Provider>;
}
