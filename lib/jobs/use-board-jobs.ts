"use client";

/**
 * BOUNDARY (module 2, Jobs): the Job Board's list of jobs, how it loads and how a change is put on it.
 * Inputs: the signed-in company's id; per load, the page's other reads (`alongside`) and its other offline copies (`offline`).
 * Outputs: the jobs, `loading` (nothing to show yet), `refreshing` (the jobs shown are the copy kept from the last visit), the load error,
 * and the only two ways the page may touch the list: `loadJobs` and `changeJobs`.
 * Must not change:
 * - the kept copy is only ever shown, never worked on: `refreshing` stays true until the server's rows, or this device's offline copy, replace
 *   it, and the page keeps the cards inert meanwhile (components/jobs/board-refresh.tsx). A failed refresh takes it off the screen;
 * - the kept copy is used once, for a board with nothing on it yet; it never replaces rows already read;
 * - rows from a read that started before a change (or a newer read) are not used: the board reads again (lib/jobs/board-cache.ts);
 * - with no signal the board opens from this device's offline copy exactly as it did before there was a kept copy;
 * - every row, page by page (lib/fetch-all); no money fields in the offline copy.
 */
import { useCallback, useState } from "react";
import { toast } from "sonner";

import { DEMO_MODE } from "@/lib/demo";
import { fetchAll, truncationNotice } from "@/lib/fetch-all";
import { friendlyError } from "@/lib/friendly-error";
import { beginJobsBoardRead, clearJobsBoardCache, noteJobsBoardChange, readJobsBoardCache, writeJobsBoardCache } from "@/lib/jobs/board-cache";
import { DEMO_JOBS, loadDemoJobs } from "@/lib/jobs/board-filters";
import { type WorkshopJob, rowToJob } from "@/lib/jobs/row-to-job";
import { loadOfflineSnapshot, reportOffline, saveOfflineSnapshot } from "@/lib/offline/scope";
import { isNetworkError, stripJobMoney } from "@/lib/offline/store";
import { supabase } from "@/lib/supabase";

type Row = Record<string, unknown>;

/** `rows`: what is on the board. "kept" is the copy from the last visit; "current" came from the server or this device's offline copy. */
type Board = { orgId: string | null; jobs: WorkshopJob[]; rows: "none" | "kept" | "current"; loading: boolean; error: string | null };

export type BoardLoad = {
  /** Asked for again (Retry, a job made or reworked): the kept copy is out of date and goes. */
  again: boolean;
  /** Reads that need nothing from the jobs read: started beside it, once per load. */
  alongside: (isActive: () => boolean) => void;
  /** No signal: the page's other offline copies, shown with the jobs'. */
  offline: (isActive: () => boolean) => void;
};

/** A board with nothing on it yet: the kept copy when there is one (an empty copy says nothing worth showing), else placeholders. */
function openBoard(orgId: string | null): Board {
  const kept = supabase ? readJobsBoardCache<WorkshopJob>(orgId) : null;
  if (kept?.length) return { orgId, jobs: kept, rows: "kept", loading: false, error: null };
  return { orgId, jobs: DEMO_MODE ? DEMO_JOBS : [], rows: "none", loading: true, error: null };
}

export function useBoardJobs(orgId: string | null) {
  const [board, setBoard] = useState<Board>(() => openBoard(orgId));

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
  const loadJobs = useCallback(({ again, alongside, offline }: BoardLoad) => {
    let active = true;
    const isActive = () => active;
    if (again) clearJobsBoardCache(orgId ?? undefined);
    setBoard((current) => {
      if (supabase && current.orgId !== orgId) return openBoard(orgId);
      return { ...current, loading: current.rows !== "kept", error: null };
    });

    async function run() {
      try {
        if (!supabase) {
          const demo = await loadDemoJobs();
          if (active) setBoard((current) => ({ ...current, jobs: demo, rows: "current" }));
          return;
        }
        const client = supabase;
        alongside(isActive);
        for (;;) {
          const read = beginJobsBoardRead(orgId);
          const { rows, truncated } = await fetchAll<Row>((from, to) => client.from("jobs").select("*").order("created_at", { ascending: false }).order("id").range(from, to));
          if (!read.land()) {
            // A job changed while this was on its way: these rows would undo it. The open board asks again; one that was left lets it go.
            if (active) continue;
            return;
          }
          if (truncated) toast.warning(truncationNotice(rows.length));
          if (active) {
            const jobs = rows.map(rowToJob);
            setBoard((current) => ({ ...current, jobs, rows: "current" }));
            writeJobsBoardCache(orgId, jobs);
          }
          // This device's offline copy of the Job Board (lib/offline): refreshed on every successful load, no money fields.
          void saveOfflineSnapshot("jobs", rows.map((row) => stripJobMoney(row)));
          reportOffline(false);
          return;
        }
      } catch (error) {
        console.error(error);
        const copy = isNetworkError(error) ? await loadOfflineSnapshot<Row[]>("jobs") : null;
        if (!active) return;
        if (copy) {
          // Rows already read (with what was changed since) are never older than the copy, so they stay.
          setBoard((current) => (current.rows === "current" ? current : { ...current, jobs: copy.data.map(rowToJob), rows: "current" }));
          offline(isActive);
          reportOffline(true, copy.syncedAt);
          return;
        }
        clearJobsBoardCache(orgId ?? undefined);
        const message = friendlyError(error, "Couldn't load jobs.");
        setBoard((current) => (current.rows === "kept" ? { ...current, jobs: [], rows: "none", error: message } : { ...current, error: message }));
      } finally {
        if (active) setBoard((current) => ({ ...current, loading: false }));
      }
    }

    void run();
    return () => { active = false; };
  }, [orgId]);

  return { jobs: board.jobs, loading: board.loading, refreshing: board.rows === "kept", loadError: board.error, loadJobs, changeJobs, boardChanged };
}
