"use client";

/**
 * BOUNDARY (module 4, Invoices): the line under a draft made for a job: "Draft, awaiting inspection" or "Ready to issue" (lib/job-flow).
 * Inputs: the company, how many times the list has been read (0: not yet), and the invoices drawn. Output: the line for one invoice, or null.
 * Must not change: display only, and the list never waits for it. The jobs are asked for again each time the list is read. Until a job's answer
 * is in, and when it couldn't be read, the line says so: such a draft never reads "Ready to issue", nor as a draft without a job.
 */
import { useCallback } from "react";

import { type FlowJob, jobDraftStage } from "@/lib/job-flow";
import { type LabelAnswer, useDrawnLabels } from "@/lib/purchase-orders/use-drawn-labels";
import { supabase } from "@/lib/supabase";

type DraftOf = { rawStatus: string; jobId?: string };

const isJobDraft = (invoice: DraftOf): invoice is DraftOf & { jobId: string } => invoice.rawStatus === "draft" && Boolean(invoice.jobId);

async function readJobs(ids: string[]): Promise<LabelAnswer<FlowJob>> {
  const { data, error } = await supabase!.from("jobs").select("id, finished_at, inspected_at, stage").in("id", ids);
  if (error) throw error;
  return { found: new Map(((data ?? []) as Array<FlowJob & { id: string }>).map((job) => [String(job.id), job])) };
}

export function useDraftJobStage(company: string | null, version: number, drawn: readonly DraftOf[]): (invoice: DraftOf) => string | null {
  const ids = supabase ? drawn.filter(isJobDraft).map((invoice) => invoice.jobId) : [];
  const jobs = useDrawnLabels<FlowJob>({ company, version, ids, read: readJobs });
  return useCallback((invoice: DraftOf) => {
    if (!isJobDraft(invoice)) return null;
    const job = jobs.of(invoice.jobId);
    if (job.state === "loading") return "Checking its job…";
    if (job.state === "failed") return "Couldn't check its job";
    return jobDraftStage({ status: invoice.rawStatus, job_id: invoice.jobId }, job.state === "found" ? job.value : null);
  }, [jobs]);
}
