"use client";

/**
 * BOUNDARY (Module 3 — Quotes; Track D, plan PR 7 + Track E's p197): after a person accepts a quote (Confirm Accepted → accept_quote)
 * and that made a job, copy the quote's costing hours (setup + cycle × qty, Track E's copyCostingHoursToJob) into the job's worksheet hours.
 * Inputs: the accept_quote answer and the company switch `book-from-costing:on` (off by default). Output: what was copied, never an error.
 * Must not change: acceptance itself. With the switch off, no job, a quote already accepted, no p197 columns, no costing hours on the
 * lines, or any failure, nothing is written and acceptance is exactly as before. Track E's helper only fills a job whose hours are both
 * empty, so a person's own figures are never overwritten. It is never called before the person's click.
 */
import { useCallback } from "react";

import type { AcceptQuoteResult } from "@/lib/accept-quote";
import { BOOK_FROM_COSTING_ON_MARKER } from "@/lib/costing/book-from-costing-switch";
import { copyCostingHoursToJob } from "@/lib/costing/booking-hours";
import { supabase } from "@/lib/supabase";
import { useCompanyUiSwitch } from "@/lib/use-company-ui-switch";

type JobHoursClient = Parameters<typeof copyCostingHoursToJob>[0];
export type JobHoursCopied = Awaited<ReturnType<typeof copyCostingHoursToJob>>;

/** The guarded call (exported for tests). Only a job this acceptance just made, and only with the switch on. */
export async function copyJobHoursAfterAcceptance(
  client: JobHoursClient | null,
  result: Pick<AcceptQuoteResult, "accepted" | "quote_id" | "job_id"> | null | undefined,
  switchOn: boolean,
): Promise<JobHoursCopied> {
  const none = { copied: false, setup: 0, run: 0 };
  if (!switchOn || !client || !result?.accepted || !result.quote_id || !result.job_id) return none;
  try {
    return await copyCostingHoursToJob(client, { quoteId: result.quote_id, jobId: result.job_id });
  } catch {
    return none;
  }
}

/** For the quotes page: `void jobHours(result)` right after accept_quote answers. */
export function useJobHours() {
  const on = useCompanyUiSwitch(BOOK_FROM_COSTING_ON_MARKER);
  return useCallback((result: AcceptQuoteResult | null | undefined) => copyJobHoursAfterAcceptance(supabase, result, on), [on]);
}
