"use client";

/**
 * BOUNDARY (module 2, Job Board): the running time on a job's row ("running for 1:20, 0:40 left").
 * Inputs: the open runs, and whether the first screen is drawn (`ready`). Outputs: the booked and planned hours they work against, `refresh`,
 * `onReturn` for a person coming back to the tab, and `runTimers`, the words for one job.
 * Must not change:
 * - the hours are kept with the runs they were read for: when the runs change (a Resume is a new run on the same booking) the old hours are not
 *   used until the new read arrives, so "left" never overstates; the board shows the elapsed time alone in between;
 * - they are read when the runs change, after a job's machines are saved, when the person comes back to the tab, and every RUN_HOURS_EVERY_MS
 *   while the board is on the screen (an estimate changed on the schedule), not with every refresh of the board. A return within RETURN_GAP_MS
 *   of the last read is read once that gap is over, so flicking between tabs doesn't ask each time;
 * - a failed read keeps what was shown and is tried again after RUN_HOURS_RETRY_MS.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { runClock, runTimerText } from "@/lib/machine-schedule";
import type { BenchRow, InUseRow } from "@/lib/machine-runs";
import { type RunBooking, loadRunBookings } from "@/lib/run-bookings";
import { type RunPlan, loadRunPlan, planBooking, runPlanKey } from "@/lib/run-plan";

export const RUN_HOURS_EVERY_MS = 5 * 60_000;
export const RUN_HOURS_RETRY_MS = 60_000;
export const RETURN_GAP_MS = 10_000;

export type RunHours = { bookings: Map<string, RunBooking> | null; plan: Map<string, RunPlan> | null };

export function useRunHours(inUse: InUseRow[], ready: boolean): RunHours & { refresh: () => void; onReturn: () => void } {
  const runSig = useMemo(() => inUse.map((row) => row.run_id).sort().join(","), [inUse]);
  const [reads, setReads] = useState(0);
  const refresh = useCallback(() => setReads((n) => n + 1), []);
  const askedAt = useRef(0);
  /** One read to come (a retry, or a return too soon after the last read); any read takes its place. On a hidden tab the return reads instead. */
  const soon = useRef<number | undefined>(undefined);
  const refreshIn = useCallback((ms: number) => {
    window.clearTimeout(soon.current);
    soon.current = window.setTimeout(() => { if (document.visibilityState !== "hidden") refresh(); }, ms);
  }, [refresh]);
  const onReturn = useCallback(() => {
    const wait = askedAt.current + RETURN_GAP_MS - Date.now();
    if (wait > 0) refreshIn(Math.min(wait, RETURN_GAP_MS)); // never longer, whatever the device's clock did
    else refresh();
  }, [refresh, refreshIn]);
  useEffect(() => {
    if (!ready) return;
    const timer = window.setInterval(() => { if (document.visibilityState !== "hidden") refresh(); }, RUN_HOURS_EVERY_MS);
    return () => window.clearInterval(timer);
  }, [ready, refresh]);

  const [bookings, setBookings] = useState<{ sig: string; map: Map<string, RunBooking> }>({ sig: "", map: new Map() });
  const [plan, setPlan] = useState<{ sig: string; map: Map<string, RunPlan> }>({ sig: "", map: new Map() });
  useEffect(() => {
    if (!ready) return;
    let active = true;
    askedAt.current = Date.now();
    const failed = () => { if (active) refreshIn(RUN_HOURS_RETRY_MS); };
    void loadRunBookings(inUse.map((row) => row.booking_id).filter((id): id is string => Boolean(id))).then((map) => { if (!map) failed(); else if (active) setBookings({ sig: runSig, map }); }, failed);
    // A run with no booking takes its hours from the job's plan row for that machine (lib/run-plan).
    void loadRunPlan(inUse.filter((row) => !row.booking_id).map((row) => row.job_id)).then((map) => { if (!map) failed(); else if (active) setPlan({ sig: runSig, map }); }, failed);
    return () => { active = false; window.clearTimeout(soon.current); };
  }, [inUse, runSig, reads, ready, refreshIn]);

  return { bookings: bookings.sig === runSig ? bookings.map : null, plan: plan.sig === runSig ? plan.map : null, refresh, onReturn };
}

/** One line for each machine the job runs on, else one for its open bench run; "" when nothing runs. A line of text, so a row is only drawn again when it changes. */
export function runTimers(rows: InUseRow[] | undefined, bench: BenchRow | undefined, hours: RunHours, now: Date): string {
  if (rows?.length) {
    return rows.map((row) => {
      const clock = runClock(row.started_at, row.booking_id ? hours.bookings?.get(row.booking_id) : planBooking(hours.plan?.get(runPlanKey(row.job_id, row.machine_id))), now);
      return clock ? `${row.machine_name}: ${runTimerText(clock)}` : "";
    }).filter(Boolean).join("\n");
  }
  const clock = bench?.is_open ? runClock(bench.started_at, null, now) : null;
  return clock ? `Bench: ${runTimerText(clock)}` : "";
}
