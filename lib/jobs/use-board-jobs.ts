"use client";

/**
 * BOUNDARY (module 2, Jobs): the Job Board's list of jobs, how it loads and how a change is put on it.
 * Inputs: the signed-in company's id, and the company and person (`owner`) a read begun at the tap was made for; per load, the page's other reads (`alongside`, and `after` for the ones the first rows don't need) and its
 * other offline copies (`offline`).
 * Outputs: the jobs, `loading` (nothing to show yet), `refreshing` (the jobs shown are the copy kept from the last visit, or the newest jobs while the
 * rest is on its way), `part` (they are not every job: no count, total or "nothing found" may be taken from them), the load error, and the only two ways the page may touch the list: `loadJobs` and `changeJobs`.
 * Must not change:
 * - the kept copy is only ever shown, never worked on: `refreshing` stays true until the server's rows, or this device's offline copy, replace
 *   it, and the page keeps the cards inert meanwhile (components/jobs/board-refresh.tsx). A failed refresh takes it off the screen;
 * - the newest jobs of a long list are shown before the rest is in, on a board with nothing on it, under the same rule: shown, never worked on;
 * - a read begun at the tap (lib/early-read.ts), or while the person was being confirmed (lib/confirmed-reads.ts), counts as this board's own read, guards included; when it failed the board asks once itself;
 * - the kept copy is used once, for a board with nothing on it yet; it never replaces rows already read;
 * - rows from a read that started before a change (or a newer read) are not used, nor are its newest jobs put on the board: it reads again
 *   (lib/jobs/board-cache.ts), and the placeholders stay until that read has something to show;
 * - with no signal the board opens from this device's offline copy exactly as it did before there was a kept copy;
 * - every row, page by page, with the columns the board uses (lib/jobs/board-rows); no money fields in the offline copy;
 * - `alongside` runs once per load, at the latest BESIDE_MS after the board opened, whatever the jobs read does;
 * - `after` runs once per load when the jobs read has ended, however it ended, so a failed jobs read never leaves the later reads out.
 */
import { useCallback, useRef, useState } from "react";
import { toast } from "sonner";

import { DEMO_MODE } from "@/lib/demo";
import { truncationNotice } from "@/lib/fetch-all";
import { friendlyError } from "@/lib/friendly-error";
import { clearJobsBoardCache, jobsBoardCacheIsPart, noteJobsBoardChange, readJobsBoardCache, writeJobsBoardCache } from "@/lib/jobs/board-cache";
import { type BoardAsk, askBoardJobs, takeBoardRead } from "@/lib/jobs/board-early-read";
import { DEMO_JOBS, loadDemoJobs } from "@/lib/jobs/board-filters";
import { keepSameJobs } from "@/lib/jobs/board-rows";
import { type WorkshopJob, rowToJob } from "@/lib/jobs/row-to-job";
import { loadOfflineSnapshot, reportOffline } from "@/lib/offline/scope";
import { isNetworkError, stripJobMoney } from "@/lib/offline/store";
import { supabase } from "@/lib/supabase";

type Row = Record<string, unknown>;

/** The longest the page's other reads wait for a jobs read that was begun at the tap. */
const BESIDE_MS = 400;

/**
 * `rows`: what is on the board. "kept" is only to look at: the copy from the last visit, or a first part of this one; "current" came from the server or
 * this device's offline copy. `part`: the jobs are the newest ones, not every one.
 */
type Board = { orgId: string | null; jobs: WorkshopJob[]; rows: "none" | "kept" | "current"; part: boolean; loading: boolean; error: string | null };

/** After the next frame, which has what was just put on the board; a tab that draws no frames doesn't wait for one. */
function onceDrawn(run: () => void): void {
  let ran = false;
  const once = () => { if (!ran) { ran = true; run(); } };
  setTimeout(once, 200);
  requestAnimationFrame(() => setTimeout(once));
}

export type BoardLoad = {
  /** Asked for again (Retry, a job made or reworked): the kept copy is out of date and goes. */
  again: boolean;
  /** Reads that need nothing from the jobs read: started beside it, once per load. */
  alongside: (isActive: () => boolean) => void;
  /** The jobs read has ended (rows, an offline copy, or a failure): the reads the first rows don't need can start. */
  after?: (isActive: () => boolean) => void;
  /** No signal: the page's other offline copies, shown with the jobs'. */
  offline: (isActive: () => boolean) => void;
};

/** A board with nothing on it yet: the kept copy when there is one (an empty copy says nothing worth showing), the newest jobs when they are in already, else placeholders. */
function openBoard(orgId: string | null, newest: Row[] | null = null): Board {
  const kept = supabase ? readJobsBoardCache<WorkshopJob>(orgId) : null;
  if (kept?.length) return { orgId, jobs: kept, rows: "kept", part: jobsBoardCacheIsPart(orgId), loading: false, error: null };
  if (newest) return { orgId, jobs: newest.map(rowToJob), rows: "kept", part: true, loading: false, error: null };
  return { orgId, jobs: DEMO_MODE ? DEMO_JOBS : [], rows: "none", part: false, loading: true, error: null };
}

export function useBoardJobs(orgId: string | null, owner: string | null) {
  /** The read begun for this visit, taken as the board is first drawn and used by its first load. */
  const [opening] = useState<{ owner: string | null; read: BoardAsk | null }>(() => ({ owner, read: takeBoardRead(owner) }));
  const begun = useRef(opening);
  const [board, setBoard] = useState<Board>(() => openBoard(orgId, opening.read?.read.unchanged() ? opening.read.inHand.rows : null));

  /** A job changed on the server without a change to show here (a queued change was sent, an early release). */
  const boardChanged = useCallback(() => noteJobsBoardChange(orgId), [orgId]);

  /** Puts a change the server accepted (or this device queued) on the board. */
  const changeJobs = useCallback((change: (current: WorkshopJob[]) => WorkshopJob[]) => {
    noteJobsBoardChange(orgId);
    setBoard((current) => {
      const jobs = change(current.jobs);
      return jobs === current.jobs ? current : { ...current, jobs };
    });
  }, [orgId]);

  /** Loads the board; returns the effect's cleanup. */
  const loadJobs = useCallback(({ again, alongside, after, offline }: BoardLoad) => {
    let active = true;
    const isActive = () => active;
    if (again) clearJobsBoardCache(orgId ?? undefined);
    setBoard((current) => {
      if (supabase && current.orgId !== orgId) return openBoard(orgId);
      return { ...current, loading: current.rows !== "kept", error: null };
    });

    /** The newest jobs of a long list, on a board with nothing on it yet. */
    function showFirst({ read, first, answer }: BoardAsk) {
      let over = false;
      const end = () => { over = true; };
      void answer.then(end, end);
      void first.then((rows) => {
        if (!active || over || !read.unchanged()) return;
        const jobs = rows.map(rowToJob);
        setBoard((current) => (current.rows === "none" && current.orgId === orgId ? { ...current, jobs, rows: "kept", part: true, loading: false } : current));
      });
    }

    let waiting: ReturnType<typeof setTimeout> | undefined;
    let beside = false;
    const startBeside = () => {
      clearTimeout(waiting);
      if (beside || !active) return;
      beside = true;
      alongside(isActive);
    };

    async function run() {
      try {
        if (!supabase) {
          const demo = await loadDemoJobs();
          if (active) setBoard((current) => ({ ...current, jobs: demo, rows: "current" }));
          return;
        }
        const client = supabase;
        const ask = () => askBoardJobs(client, orgId);
        // The jobs are asked for first, at the tap or here: on a phone just starting the page's other reads takes a quarter of a second.
        const mine = begun.current;
        begun.current = { owner: null, read: null };
        let early = again ? null : (mine.owner === owner && mine.read) || takeBoardRead(owner);
        let asked = early ?? ask();
        // A read begun at the tap is nearly in: starting the others first would hold it up. With none, they start now, as the jobs' own wait is ahead.
        if (early) waiting = setTimeout(startBeside, BESIDE_MS);
        else startBeside();
        for (;;) {
          const { read, saveCopy } = asked;
          showFirst(asked);
          let answer: Awaited<BoardAsk["answer"]>;
          try {
            answer = await asked.answer;
          } catch (error) {
            startBeside();
            if (!early || !active) throw error;
            early = null;
            asked = ask();
            continue;
          }
          early = null;
          const { rows, truncated } = answer;
          if (!read.land()) {
            startBeside();
            // A job changed while this was on its way: these rows would undo it. The open board asks again; one that was left lets it go.
            if (!active) return;
            asked = ask();
            continue;
          }
          if (truncated) toast.warning(truncationNotice(rows.length));
          if (active) {
            const jobs = rows.map(rowToJob);
            // A job that is the same keeps its object, so its row isn't drawn again when the kept board is replaced.
            setBoard((current) => ({ ...current, jobs: keepSameJobs(current.jobs, jobs), rows: "current", part: false }));
            writeJobsBoardCache(orgId, jobs);
          }
          // This device's offline copy of the Job Board (lib/offline): refreshed on every successful load, no money fields.
          // Once the rows are drawn: writing them takes a phone long enough to be felt. saveCopy itself drops them if the person has left.
          onceDrawn(() => void saveCopy("jobs", rows.map((row) => stripJobMoney(row))));
          reportOffline(false);
          return;
        }
      } catch (error) {
        console.error(error);
        const copy = isNetworkError(error) ? await loadOfflineSnapshot<Row[]>("jobs") : null;
        if (!active) return;
        if (copy) {
          // Rows already read (with what was changed since) are never older than the copy, so they stay.
          setBoard((current) => (current.rows === "current" ? current : { ...current, jobs: copy.data.map(rowToJob), rows: "current", part: false }));
          offline(isActive);
          reportOffline(true, copy.syncedAt);
          return;
        }
        clearJobsBoardCache(orgId ?? undefined);
        const message = friendlyError(error, "Couldn't load jobs.");
        setBoard((current) => (current.rows === "kept" ? { ...current, jobs: [], rows: "none", part: false, error: message } : { ...current, error: message }));
      } finally {
        if (active) setBoard((current) => ({ ...current, loading: false }));
        // Once the rows are drawn, and always after the reads beside them (the later ones wait for those).
        if (active && supabase) {
          if (beside) after?.(isActive);
          else onceDrawn(() => { startBeside(); if (active) after?.(isActive); });
        }
      }
    }

    void run();
    return () => { active = false; clearTimeout(waiting); };
  }, [orgId, owner]);

  return { jobs: board.jobs, loading: board.loading, refreshing: board.rows === "kept", part: board.part, loadError: board.error, loadJobs, changeJobs, boardChanged };
}
