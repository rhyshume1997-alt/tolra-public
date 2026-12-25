"use client";

/**
 * BOUNDARY (module 2, Machine Schedule): the machines, bookings and jobs on the page, how they are read, and what may be done with them.
 * Inputs: the signed-in company and person (lib/use-user); per load, what the page does once fresh rows are in (its live reads).
 * Outputs: the rows; `loading` (nothing to show yet); `updating` (the rows are the ones kept from the last visit); `demo`; `error`; `loadRows`
 * (opening the page, Retry, after a removal); `readRows` (coming back to the page; with "check", the refresh every 60 seconds); and how the page puts
 * its own saved change on screen.
 * Must not change:
 * - kept rows are only ever shown. `updating` ends in one place, which takes them off the screen if nothing has replaced them, so they are never
 *   usable whatever ended it: fresh rows, the offline copy or an error;
 * - they only open the page. A Retry, a refresh or a change never brings them back;
 * - this device's offline copy (lib/offline) is saved on every successful read and opened when there is no signal, as before there were kept rows.
 *   Neither is ever filled from the other;
 * - the refresh every 60 seconds doesn't download the jobs again while none has changed (checkSchedule), but does every JOBS_REREAD_MS whatever it says;
 * - a read begun before the page was drawn (lib/schedule-early-read.ts) counts as the page's first read, guard and offline saver included;
 * - rows from a read that started before a change made here are not used: the schedule is read again (lib/schedule-cache.ts).
 */
import { useCallback, useEffect, useRef, useState } from "react";

import { takePageRead } from "@/lib/confirmed-reads";
import { DEMO_MODE } from "@/lib/demo";
import { friendlyError } from "@/lib/friendly-error";
import { viewOwner } from "@/lib/kept-view";
import { type Booking, type KeptJobs, type Machine, checkSchedule, demoBookings, demoJobs, demoMachines, fetchSchedule } from "@/lib/machine-schedule";
import { loadOfflineSnapshot, offlineSaver, reportOffline } from "@/lib/offline/scope";
import { isNetworkError } from "@/lib/offline/store";
import { SCHEDULE_PATH, SCHEDULE_QUESTION, type ScheduleAsk } from "@/lib/schedule-early-read";
import { type ScheduleRows, beginScheduleRead, clearScheduleCache, readScheduleCache, writeScheduleCache } from "@/lib/schedule-cache";
import { keepRows } from "@/lib/schedule-same-rows";
import { supabase } from "@/lib/supabase";
import { useUser } from "@/lib/use-user";

/** The jobs are read again after this long even when the check finds no change: a change made outside Tolra may not show in it. */
export const JOBS_REREAD_MS = 10 * 60_000;

const NOTHING: ScheduleRows = { machines: [], bookings: [], jobs: [] };

export function useScheduleRows() {
  const { profile } = useUser();
  const orgId = profile?.organization_id;
  const userId = profile?.id;
  const [kept] = useState(() => (supabase ? readScheduleCache(orgId, userId) : null));
  const [view, setView] = useState<{ rows: ScheduleRows; phase: "loading" | "updating" | "ready" }>({ rows: kept ?? NOTHING, phase: kept ? "updating" : "loading" });
  const [demo, setDemo] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const owner = viewOwner(profile);
  const open = useRef(true);
  /** The page's first load has begun. */
  const opened = useRef(false);
  useEffect(() => {
    open.current = true;
    return () => { open.current = false; };
  }, []);

  /**
   * Puts rows on the screen. A list that says the same as the one shown stays that very list, so a refresh with no news draws nothing.
   * While the rows shown are kept ones the answer is always a new object, even with the same lists in it: that is how loadRows knows they
   * were replaced.
   */
  const show = useCallback((rows: ScheduleRows) => setView((current) => {
    const next = { machines: keepRows(current.rows.machines, rows.machines), bookings: keepRows(current.rows.bookings, rows.bookings), jobs: keepRows(current.rows.jobs, rows.jobs) };
    const same = next.machines === current.rows.machines && next.bookings === current.rows.bookings && next.jobs === current.rows.jobs;
    return same && current.phase !== "updating" ? current : { ...current, rows: next };
  }), []);

  /** The jobs of this company and person as last read, and when, for the check every minute. */
  const keptJobs = useRef<(KeptJobs & { at: number; of: string }) | null>(null);

  /** Reads the schedule and shows it. A failed read throws and leaves the screen as it is. */
  const readRows = useCallback(async (how: "all" | "check" = "all", begun: ScheduleAsk | null = null) => {
    let early = how === "all" ? begun : null;
    for (;;) {
      const read = early?.read ?? beginScheduleRead();
      const saveCopy = early?.saveCopy ?? offlineSaver();
      let data: ScheduleRows;
      const of = `${orgId}:${userId}`;
      if (keptJobs.current?.of !== of) keptJobs.current = null;
      if (how === "check") {
        const held = keptJobs.current && Date.now() - keptJobs.current.at < JOBS_REREAD_MS ? keptJobs.current : null;
        const { kept: jobsNow, ...checked } = await checkSchedule(held);
        keptJobs.current = jobsNow && { ...jobsNow, of, at: held && jobsNow.jobs === held.jobs ? held.at : Date.now() };
        data = checked;
      } else {
        const before = keptJobs.current;
        // A read begun before the page was drawn that failed: the page asks once itself before it says so.
        data = await (early ? early.answer.catch(() => fetchSchedule()) : fetchSchedule());
        early = null;
        // Newer rows than the mark beside them: while the mark stays the same, these are what the check would find. Not when a check has
        // finished meanwhile: its rows may be the newer ones.
        if (before && keptJobs.current === before) keptJobs.current = { ...before, jobs: data.jobs };
      }
      // This device's offline copy of the schedule (lib/offline), refreshed on every successful read.
      void saveCopy("schedule", data);
      reportOffline(false);
      if (!open.current) return; // the person has left the page: nothing to show, and not what they last saw
      if (!read.land()) continue;
      show(data);
      writeScheduleCache(orgId, userId, data);
      return;
    }
  }, [orgId, show, userId]);

  const loadRows = useCallback(async (onFresh: () => void) => {
    setView((current) => (current.phase === "updating" ? current : { ...current, phase: "loading" }));
    setError(null);
    try {
      if (!supabase) {
        if (!DEMO_MODE) throw new Error("Supabase is not configured.");
        show({ machines: demoMachines(), bookings: demoBookings(), jobs: demoJobs() });
        setDemo(true);
        return;
      }
      // The first load takes over the read begun by the tap or the refresh that opened the page, if there is one.
      const begun = opened.current ? null : takePageRead<ScheduleAsk>(SCHEDULE_PATH, owner, SCHEDULE_QUESTION);
      opened.current = true;
      await readRows("all", begun);
      setDemo(false);
      onFresh();
    } catch (err) {
      const copy = isNetworkError(err) ? await loadOfflineSnapshot<ScheduleRows>("schedule") : null;
      if (copy) {
        show(copy.data);
        setDemo(false);
        reportOffline(true, copy.syncedAt);
        return;
      }
      clearScheduleCache();
      setError(friendlyError(err, "Couldn't load the machine schedule."));
    } finally {
      setView((current) => ({ rows: current.rows === kept ? NOTHING : current.rows, phase: "ready" }));
    }
  }, [kept, owner, readRows, show]);

  const setMachines = useCallback((change: (prev: Machine[]) => Machine[]) => setView((current) => ({ ...current, rows: { ...current.rows, machines: change(current.rows.machines) } })), []);
  const setBookings = useCallback((change: (prev: Booking[]) => Booking[]) => setView((current) => ({ ...current, rows: { ...current.rows, bookings: change(current.rows.bookings) } })), []);

  return { ...view.rows, loading: view.phase === "loading", updating: view.phase === "updating", demo, error, loadRows, readRows, setMachines, setBookings };
}
