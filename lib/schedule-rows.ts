"use client";

/**
 * BOUNDARY (module 2, Machine Schedule): the machines, bookings and jobs on the page, how they are read, and what may be done with them.
 * Inputs: the signed-in company and person (lib/use-user); per load, what the page does once fresh rows are in (its live reads).
 * Outputs: the rows; `loading` (nothing to show yet); `updating` (the rows are the ones kept from the last visit); `demo`; `error`; `loadRows`
 * (opening the page, Retry, after a removal); `readRows` (the refresh every 60 seconds); and how the page puts its own saved change on screen.
 * Must not change:
 * - kept rows are only ever shown. `updating` ends in one place, which takes them off the screen if nothing has replaced them, so they are never
 *   usable whatever ended it: fresh rows, the offline copy or an error;
 * - they only open the page. A Retry, a refresh or a change never brings them back;
 * - this device's offline copy (lib/offline) is saved on every successful read and opened when there is no signal, as before there were kept rows.
 *   Neither is ever filled from the other;
 * - rows from a read that started before a change made here are not used: the schedule is read again (lib/schedule-cache.ts).
 */
import { useCallback, useEffect, useRef, useState } from "react";

import { DEMO_MODE } from "@/lib/demo";
import { friendlyError } from "@/lib/friendly-error";
import { type Booking, type Machine, demoBookings, demoJobs, demoMachines, fetchSchedule } from "@/lib/machine-schedule";
import { loadOfflineSnapshot, reportOffline, saveOfflineSnapshot } from "@/lib/offline/scope";
import { isNetworkError } from "@/lib/offline/store";
import { type ScheduleRows, beginScheduleRead, clearScheduleCache, readScheduleCache, writeScheduleCache } from "@/lib/schedule-cache";
import { supabase } from "@/lib/supabase";
import { useUser } from "@/lib/use-user";

const NOTHING: ScheduleRows = { machines: [], bookings: [], jobs: [] };

export function useScheduleRows() {
  const { profile } = useUser();
  const orgId = profile?.organization_id;
  const userId = profile?.id;
  const [kept] = useState(() => (supabase ? readScheduleCache(orgId, userId) : null));
  const [view, setView] = useState<{ rows: ScheduleRows; phase: "loading" | "updating" | "ready" }>({ rows: kept ?? NOTHING, phase: kept ? "updating" : "loading" });
  const [demo, setDemo] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => { open.current = false; };
  }, []);

  const show = useCallback((rows: ScheduleRows) => setView((current) => ({ ...current, rows })), []);

  /** Reads the schedule and shows it. A failed read throws and leaves the screen as it is. */
  const readRows = useCallback(async () => {
    for (;;) {
      const read = beginScheduleRead();
      const data = await fetchSchedule();
      // This device's offline copy of the schedule (lib/offline), refreshed on every successful read.
      void saveOfflineSnapshot("schedule", data);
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
      await readRows();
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
  }, [kept, readRows, show]);

  const setMachines = useCallback((change: (prev: Machine[]) => Machine[]) => setView((current) => ({ ...current, rows: { ...current.rows, machines: change(current.rows.machines) } })), []);
  const setBookings = useCallback((change: (prev: Booking[]) => Booking[]) => setView((current) => ({ ...current, rows: { ...current.rows, bookings: change(current.rows.bookings) } })), []);

  return { ...view.rows, loading: view.phase === "loading", updating: view.phase === "updating", demo, error, loadRows, readRows, setMachines, setBookings };
}
