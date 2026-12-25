"use client";

/**
 * BOUNDARY (module 7, Dashboard): one part of the dashboard, loaded; and which parts below the first screen may start loading.
 * Inputs: how to load it (a loader that keeps its identity until what it reads changes), the company, the name its figures are kept under
 * (lib/dashboard-cache; none: never kept), whether it may start yet, and what the same loader has already brought by the time the page is drawn.
 * Outputs: `data` (kept figures first, then the fresh ones), `loading` (nothing to show yet), `updating` (kept figures on screen, the fresh read not
 * in), `settled` (this visit's read has answered, well or badly), `error`, `retry`.
 * Must not change:
 * - figures belong to one company and one name: nothing read for another is ever returned, not even for one frame after a switch;
 * - an answer that arrives after the company, the loader or the attempt changed is dropped;
 * - a failed read is an error, never figures, and Retry never shows kept figures as its answer;
 * - what is there already (`inHand`) is this visit's own read, not a kept one: it is on the first frame, it is not asked for again, and it is looked
 *   for once, as the page is first drawn.
 */
import { useCallback, useEffect, useMemo, useState } from "react";

import { readDashboardCache, writeDashboardCache } from "@/lib/dashboard-cache";
import { friendlyError } from "@/lib/friendly-error";
import { supabase } from "@/lib/supabase";

export type Loaded<T> = { data: T | null; loading: boolean; updating: boolean; settled: boolean; error: string | null; retry: () => void };

type Answer<T> = { request: string; data: T | null; error: string | null };

export function useLoaded<T>(loader: () => Promise<T>, orgId: string | null | undefined, cacheScope: string, start = true, inHand?: () => T | null): Loaded<T> {
  const [attempt, setAttempt] = useState(0);
  const request = `${orgId ?? ""}::${cacheScope}::${attempt}`;
  const [first] = useState(() => {
    const data = start ? inHand?.() ?? null : null;
    return data === null ? null : { loader, answer: { request, data, error: null } as Answer<T> };
  });
  const [answer, setAnswer] = useState<Answer<T> | null>(first?.answer ?? null);
  const kept = useMemo(() => readDashboardCache<T>(orgId, cacheScope), [orgId, cacheScope]);

  useEffect(() => {
    if (!start) return;
    if (first && first.loader === loader && first.answer.request === request) {
      writeDashboardCache(orgId, cacheScope, first.answer.data);
      return;
    }
    let active = true;
    const failed = (error: string) => { if (active) setAnswer({ request, data: null, error }); };
    if (!supabase) {
      failed("Supabase is not configured.");
      return;
    }
    loader().then(
      (data) => {
        if (!active) return;
        writeDashboardCache(orgId, cacheScope, data);
        setAnswer({ request, data, error: null });
      },
      (err) => failed(friendlyError(err, "Couldn't load the dashboard.")),
    );
    return () => { active = false; };
  }, [loader, request, orgId, cacheScope, start, first]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  const fresh = answer?.request === request ? answer : null;
  const data = fresh ? fresh.data : attempt === 0 ? kept : null;
  return { data, loading: !fresh && data === null, updating: !fresh && data !== null, settled: fresh !== null, error: fresh?.error ?? null, retry };
}

/**
 * The tiles a part is loaded for. While it is loading or loaded, hiding a tile changes nothing (its figures are simply not drawn) and showing one
 * adds to what is read, so the figures already on screen never go back to a dash because of another tile.
 */
export function useWantedKeys(shown: string[], started: boolean): string {
  const [held, setHeld] = useState<string[]>([]);
  const wanted = started ? [...new Set([...held, ...shown])].sort() : [...shown].sort();
  if (started && wanted.length !== held.length) setHeld(wanted);
  return wanted.join(" ");
}

/** How far below the screen a section may be and still count as near. */
const NEAR = "100px 0px";

/**
 * The sections (element ids) that may start loading: those near the screen, and every one once the first screen has `settled`. A section that has
 * started stays started. `drawn`: the sections are on the page, so they can be watched.
 */
export function useStartedSections(ids: string[], settled: boolean, drawn = true): ReadonlySet<string> {
  const [near, setNear] = useState<ReadonlySet<string>>(new Set());
  const [every, setEvery] = useState(false);
  if (settled && !every) setEvery(true);
  const list = ids.join(" ");
  useEffect(() => {
    if (every || !drawn || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver((entries) => {
      const seen = entries.filter((entry) => entry.isIntersecting).map((entry) => entry.target.id);
      if (seen.length) setNear((now) => (seen.every((id) => now.has(id)) ? now : new Set([...now, ...seen])));
    }, { rootMargin: NEAR });
    for (const id of list.split(" ")) {
      const node = id ? document.getElementById(id) : null;
      if (node) io.observe(node);
    }
    return () => io.disconnect();
  }, [list, every, drawn]);
  return useMemo(() => (every ? new Set(list.split(" ")) : near), [every, list, near]);
}
