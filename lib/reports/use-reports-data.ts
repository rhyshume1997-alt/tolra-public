"use client";

/**
 * BOUNDARY (Reports): the period, Retry and the read behind the report cards, for both layouts.
 * Inputs: the person's hidden sections. Outputs: the cards read so far (one still being read is missing), `calculatedAt` once every card
 * is in, the period and its setter, `retry`.
 * Must not change: a period, a Retry or a change of hidden sections starts from no cards, and an answer from before it is never shown.
 */
import { useEffect, useState } from "react";
import { loadReports, type ReportCards } from "@/lib/reports/load-reports";
import { supabase } from "@/lib/supabase";

export const REPORT_PERIODS = [3, 6, 12] as const;

export function useReportsData(hiddenSections: readonly string[]) {
  const [attempt, setAttempt] = useState(0);
  const retry = () => setAttempt((n) => n + 1);
  const [months, setMonths] = useState<number>(12);
  const [data, setData] = useState<Partial<ReportCards> & { calculatedAt?: string }>({});
  const hiddenKey = hiddenSections.join(",");

  useEffect(() => {
    if (!supabase) return;
    let cancelled = false;
    const add = (next: Partial<ReportCards> & { calculatedAt?: string }) => { if (!cancelled) setData((sofar) => ({ ...sofar, ...next })); };
    setData({});
    void loadReports(supabase, { months, hiddenSections: hiddenKey ? hiddenKey.split(",") : [], onCard: add }).then(({ calculatedAt }) => add({ calculatedAt }));
    return () => { cancelled = true; };
  }, [months, hiddenKey, attempt]);

  return { data, months, setMonths, retry };
}
