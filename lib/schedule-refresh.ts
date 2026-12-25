"use client";

/**
 * BOUNDARY (module 2, Machine Schedule): live machine use on the page, and when it and the schedule are read again.
 * Inputs: the schedule's own loading (lib/schedule-rows.ts), and the timeline's window (`onRangeChange`).
 * Outputs: the open runs, the paused machines, the window's runs, the people's names, what couldn't be read, the page's clock (`now`),
 * `load`, `refresh`, and how many times the person has come back (`returns`).
 * Must not change:
 * - one read at a time: a call made while one is running is folded into one more read straight after, so answers never arrive out of order;
 * - errors are shown, never dropped, and leave what is on the screen as it is;
 * - while the page shows the schedule kept from the last visit no live read starts. With nothing kept there is only a grey box, so the
 *   window the timeline opens with is asked for beside the schedule; that answer is only used for exactly that window;
 * - a read that brings nothing new changes nothing on the screen (lib/schedule-same-rows.ts): only the clock moves, once a minute;
 * - coming back to the tab reads once, however many events the browser sends for it.
 */
import { useCallback, useEffect, useRef, useState } from "react";

import { createReturnAsk } from "@/lib/access-recheck";
import { friendlyError } from "@/lib/friendly-error";
import { type InUseRow, type PausedRow, inUseRows, pausedRows } from "@/lib/machine-runs";
import { mondayOf } from "@/lib/machine-schedule";
import { type PeopleMap, peopleMap } from "@/lib/people";
import { RUN_COLUMNS, type RunRow, runRows, runWindowFilter } from "@/lib/schedule-live";
import { keepRecord, keepRows } from "@/lib/schedule-same-rows";
import { supabase } from "@/lib/supabase";

/** "focus" and "visibilitychange" for one return arrive together: within this time the second one is the same return. */
const RETURN_PAIR_MS = 2_000;
/** The live use asked for beside a first load is not used once it is older than this: the timeline then asks again. */
const EARLY_MAX_MS = 15_000;

/** What is read again: live use alone; the bookings too; or those with the jobs only if one has changed (the check every minute). */
type What = "live" | "check" | "all";
const MORE: Record<What, number> = { live: 0, check: 1, all: 2 };

type Range = { start: Date; end: Date };
const sameRange = (a: Range | null, b: Range | null) => a?.start.getTime() === b?.start.getTime() && a?.end.getTime() === b?.end.getTime();

/** The window the timeline opens with (components/machine-gantt.tsx): two weeks from this Monday. */
export function openingRange(now = new Date()): Range {
  const start = mondayOf(now);
  const end = new Date(start);
  end.setDate(end.getDate() + 14);
  return { start, end };
}

function readLive(client: NonNullable<typeof supabase>, range: Range | null) {
  const filter = range ? runWindowFilter(range.start, range.end) : null;
  return Promise.all([
    client.rpc("machines_in_use"),
    // Machine runs only: a bench run (machine_id null, migration 046) has no machine row to draw on.
    filter ? client.from("machine_runs").select(RUN_COLUMNS).not("machine_id", "is", null).lt("started_at", filter.before).or(filter.or).order("started_at") : Promise.resolve(null),
    client.rpc("company_people"),
    client.rpc("paused_machines"),
  ]);
}

export function useScheduleRefresh({ loadRows, readRows, nothingKept }: {
  loadRows: (onFresh: () => void) => Promise<void>;
  readRows: (how: "all" | "check") => Promise<void>;
  /** The page opened on the grey box: there is no kept schedule on the screen. */
  nothingKept: boolean;
}) {
  const [now, setNow] = useState(() => new Date());
  const [returns, setReturns] = useState(0);
  // Live use (migration 044): open runs (machines_in_use), the timeline window's runs (machine_runs) and the people's names.
  const [inUse, setInUse] = useState<InUseRow[]>([]);
  // Machines whose last run was paused on an unfinished job (migration 049): Book job warns before booking over them.
  const [paused, setPaused] = useState<PausedRow[]>([]);
  const [runs, setRuns] = useState<RunRow[]>([]);
  const [people, setPeople] = useState<PeopleMap>({});
  const [liveError, setLiveError] = useState<string | null>(null);
  const rangeRef = useRef<Range | null>(null);
  const busyRef = useRef(false);
  const pendingRef = useRef<What | null>(null);
  const earlyRef = useRef<{ range: Range; at: number; answers: ReturnType<typeof readLive> } | null>(null);

  /** Re-reads live use (and with "all" or "check" the schedule beside it) without the loading skeleton. */
  const refresh = useCallback(async (what: What) => {
    const client = supabase;
    if (!client) return; // demo data: nothing live to read
    if (busyRef.current) {
      if (!pendingRef.current || MORE[what] > MORE[pendingRef.current]) pendingRef.current = what;
      return;
    }
    busyRef.current = true;
    let next: What | null = what;
    try {
      while (next) {
        const rows = next === "live" ? null : readRows(next).then(() => null, (err: unknown) => friendlyError(err, "The bookings couldn't be refreshed."));
        const full = rows !== null;
        pendingRef.current = null;
        const early = earlyRef.current;
        earlyRef.current = null;
        const problems: string[] = [];
        const range = rangeRef.current;
        try {
          const useEarly = !full && early && sameRange(early.range, range) && Date.now() - early.at < EARLY_MAX_MS;
          const [liveRes, runsRes, whoRes, pausedRes] = await (useEarly ? early.answers : readLive(client, range));
          // Best effort (a server without 049 has no paused_machines): the booking just isn't warned about.
          if (!pausedRes.error) setPaused((shown) => keepRows(shown, pausedRows(pausedRes.data)));
          if (liveRes.error) problems.push(friendlyError(liveRes.error, "Who is on which machine couldn't be loaded."));
          else setInUse((shown) => keepRows(shown, inUseRows(liveRes.data)));
          if (runsRes?.error) problems.push(friendlyError(runsRes.error, "The timeline's actual machine use couldn't be loaded."));
          else if (runsRes) setRuns((shown) => keepRows(shown, runRows(runsRes.data)));
          if (whoRes.error) problems.push(friendlyError(whoRes.error, "Operator names couldn't be loaded."));
          else setPeople((shown) => keepRecord(shown, peopleMap(whoRes.data)));
        } catch (err) {
          problems.push(friendlyError(err, "Live machine use couldn't be loaded."));
        }
        const rowsProblem = await rows;
        if (rowsProblem) problems.unshift(rowsProblem);
        setLiveError(problems.length ? [...new Set(problems)].join(" ") : null);
        next = pendingRef.current;
      }
    } finally {
      busyRef.current = false;
    }
  }, [readRows]);

  // Live use for the timeline window already shown (a Retry); the first time, the timeline asks once it knows its window.
  const load = useCallback(() => loadRows(() => { if (rangeRef.current) void refresh("live"); }), [loadRows, refresh]);

  const early = useRef(nothingKept);
  useEffect(() => {
    if (early.current && supabase) {
      const range = openingRange();
      const answers = readLive(supabase, range);
      answers.catch(() => undefined); // said when the timeline asks for it
      earlyRef.current = { range, at: Date.now(), answers };
    }
    early.current = false;
    void load();
  }, [load]);

  // Every 60 s the clock moves and, while the page is visible, the bookings and live use are re-read; and again whenever the
  // person comes back to the tab or window (a Start or Pause pressed on another device shows without a reload).
  useEffect(() => {
    const visible = () => document.visibilityState !== "hidden";
    const timer = window.setInterval(() => {
      setNow(new Date());
      if (visible()) void refresh("check");
    }, 60000);
    const asks = createReturnAsk(RETURN_PAIR_MS);
    const back = (kind: "focus" | "visible") => {
      if (!visible() || !asks(kind)) return;
      setNow(new Date());
      setReturns((count) => count + 1);
      void refresh("all");
    };
    const onFocus = () => back("focus");
    const onVisible = () => back("visible");
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh]);

  // The timeline's window (span or week changed): that window's runs.
  const onRangeChange = useCallback((start: Date, end: Date) => {
    const range = { start, end };
    if (rangeRef.current && sameRange(rangeRef.current, range)) return;
    rangeRef.current = range;
    void refresh("live");
  }, [refresh]);

  return { now, returns, inUse, paused, runs, people, liveError, load, refresh, onRangeChange };
}
