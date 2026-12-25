"use client";

/**
 * BOUNDARY (module 2, Jobs): one opened job, around the panels inside it (lib/jobs/job-opening has the rules of what they share).
 * Inputs: the job's id and the panels. Output: the panels, unchanged; each finds the shared reads with useJobOpening (job-opening-context).
 * Must not change: each opening starts with nothing read, and nothing is shared in demo mode.
 */
import { type ReactNode, useMemo } from "react";

import { JobOpeningContext } from "@/components/jobs/job-opening-context";
import { DEMO_MODE } from "@/lib/demo";
import { jobOpening } from "@/lib/jobs/job-opening";
import { supabase } from "@/lib/supabase";

export function JobOpeningProvider({ jobId, children }: { jobId: string; children: ReactNode }) {
  const opening = useMemo(() => (supabase && !DEMO_MODE && !jobId.startsWith("demo") ? jobOpening(supabase, jobId) : null), [jobId]);
  return <JobOpeningContext.Provider value={opening}>{children}</JobOpeningContext.Provider>;
}
