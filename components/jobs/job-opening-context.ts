/**
 * BOUNDARY (module 2, Jobs): how a panel finds the opened job it is part of (JobOpeningProvider, components/jobs/job-opening). Kept apart from
 * the reads themselves, so a panel that is also used on other pages brings none of their code there.
 * Input: the job the panel is about. Output: that job's shared reads, or null. Must not change: a panel anywhere else, or about another job, is
 * given null and reads for itself.
 */
import { createContext, useContext } from "react";

import type { JobOpening } from "@/lib/jobs/job-opening";

export const JobOpeningContext = createContext<JobOpening | null>(null);

export function useJobOpening(jobId: string | null | undefined): JobOpening | null {
  const opening = useContext(JobOpeningContext);
  return opening && opening.jobId === jobId ? opening : null;
}
