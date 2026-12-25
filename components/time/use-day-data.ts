"use client";

/**
 * BOUNDARY (module 2, Weekly hours): what the daily job sheet reads from the server.
 * Inputs: the person and the day on screen, and how many of this device's own actions are still waiting to be sent.
 * Outputs: that day's clock records and job time (null until they are read), the people's names, the jobs time can be started on, what
 * failed, and `reload`.
 * Must not change: a day is only ever given out under its own person and date, so one day's records never show under another's heading; only
 * the newest read of a day counts; a reload asked for from a day or person no longer on screen (a save that ends late) reads nothing and leaves
 * what is on screen alone; a failed read of the job list is said beside the picker and never hides the day; a failed read of the day
 * is an error, never an empty day; the day is read again once everything waiting on this device has been sent.
 */
import { useCallback, useEffect, useRef, useState } from "react";

import { loadCompanyPeople } from "@/lib/company-people";
import { friendlyError } from "@/lib/friendly-error";
import type { PeopleMap } from "@/lib/people";
import { supabase } from "@/lib/supabase";
import { TimeDataTruncatedError, type StartableJobsResult, type TimeData, loadStartableJobsResult, loadTimeData } from "@/lib/time-data";
import { databaseHasTime, missingDbObject } from "@/lib/time-features";
import { localDayBounds } from "@/lib/time-sheet";
import { clearWeekCache } from "@/lib/time-week-cache";

export type DayData = {
  data: TimeData | null;
  error: string | null;
  /** The database doesn't have 050 to 052 yet (the app can be deployed first): say so, record nothing. */
  needsUpdate: boolean;
  setNeedsUpdate: (value: boolean) => void;
  people: PeopleMap;
  /** null while they are read for the first time. */
  startable: StartableJobsResult | null;
  startableError: string | null;
  /** Reads the day and the job list again; settles when the day is in. */
  reload: () => Promise<void>;
  /** Counts the reloads made because everything waiting on this device had been sent. */
  sentReloads: { readonly current: number };
};

export function useDayData(personId: string | null, date: string, pendingCount: number): DayData {
  const [day, setDay] = useState<{ key: string; data: TimeData | null; error: string | null } | null>(null);
  const [needsUpdate, setNeedsUpdate] = useState(false);
  const [people, setPeople] = useState<PeopleMap>({});
  const [jobs, setJobs] = useState<{ personId: string; list: StartableJobsResult | null; error: string | null } | null>(null);
  const dayTicket = useRef(0);
  const jobsTicket = useRef(0);
  const sentReloads = useRef(0);
  const named = useRef(false);
  const key = `${date}|${personId ?? ""}`;
  /** The day and person now on screen. Set in an effect above the ones that read, so it is right before they run. */
  const onScreen = useRef({ key, personId });
  useEffect(() => { onScreen.current = { key, personId }; }, [key, personId]);

  const loadDay = useCallback(async () => {
    const at = `${date}|${personId}`;
    if (!supabase || !personId || onScreen.current.key !== at) return;
    const mine = ++dayTicket.current;
    /** A new answer for this day; whatever was shown of the same day stays when only the error changes. */
    const show = (next: { data?: TimeData | null; error: string | null }) =>
      setDay((before) => ({ key: at, data: next.data !== undefined ? next.data : before?.key === at ? before.data : null, error: next.error }));
    show({ error: null });
    const bounds = localDayBounds(date);
    // Asked beside the check for 050 to 052, not after it: a database without them answers "missing" to both.
    const reading = loadTimeData(supabase, { userId: personId, from: bounds.start, to: bounds.end });
    reading.catch(() => undefined);
    if ((await databaseHasTime()) === false) {
      setNeedsUpdate(true);
      return;
    }
    try {
      const loaded = await reading;
      if (dayTicket.current === mine) show({ data: loaded, error: null });
    } catch (err) {
      if (dayTicket.current !== mine) return;
      if (missingDbObject(err as { code?: string; message?: string })) setNeedsUpdate(true);
      else if (err instanceof TimeDataTruncatedError) show({ data: null, error: err.message });
      else show({ error: friendlyError(err, "Couldn't load your hours.") });
    }
  }, [date, personId]);

  const loadJobs = useCallback(async () => {
    if (!supabase || !personId || onScreen.current.personId !== personId) return;
    const mine = ++jobsTicket.current;
    try {
      const list = await loadStartableJobsResult(supabase, personId);
      if (jobsTicket.current === mine) setJobs({ personId, list, error: null });
    } catch (err) {
      if (jobsTicket.current !== mine) return;
      setJobs((before) => ({ personId, list: before?.personId === personId ? before.list : null, error: friendlyError(err, "Couldn't load the list of jobs.") }));
    }
  }, [personId]);

  useEffect(() => { void loadDay(); }, [loadDay]);
  useEffect(() => { void loadJobs(); }, [loadJobs]);
  const loadPeople = useCallback(async () => {
    const who = await loadCompanyPeople(supabase).catch(() => null);
    if (!who) return;
    named.current = true;
    setPeople(who);
  }, []);
  useEffect(() => { void loadPeople(); }, [loadPeople]);

  const reload = useCallback(async () => {
    // Reloads follow a change to somebody's time, so the weeks kept for "This week" are out of date.
    clearWeekCache();
    void loadJobs();
    if (!named.current) void loadPeople();
    await loadDay();
  }, [loadDay, loadJobs, loadPeople]);

  // Read again after a sync pass sent something of ours: once, when the last waiting action has gone.
  const waited = useRef(pendingCount);
  useEffect(() => {
    const before = waited.current;
    waited.current = pendingCount;
    if (before === 0 || pendingCount !== 0) return;
    sentReloads.current += 1;
    void reload();
  }, [pendingCount, reload]);

  const shown = day?.key === key ? day : null;
  const listed = jobs?.personId === personId ? jobs : null;
  return { data: shown?.data ?? null, error: shown?.error ?? null, needsUpdate, setNeedsUpdate, people, startable: listed?.list ?? null, startableError: listed?.error ?? null, reload, sentReloads };
}
