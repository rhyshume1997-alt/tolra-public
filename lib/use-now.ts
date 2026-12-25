"use client";

/**
 * BOUNDARY (module 7, shared): the time shown by a page's running timers.
 * Inputs: how often to refresh, and the page's document (is the tab on show).
 * Outputs: the current time, renewed every interval while the tab is on show and at once when it comes back.
 * Must not change: a tab coming back never shows an old time; nothing may be decided from this clock while the tab is hidden (it is for display).
 */
import { useEffect, useState } from "react";

/** Calls `onTick` with the time every `intervalMs` while the tab is on show (nobody sees a hidden one, so it isn't redrawn), and at once when it becomes visible again. Returns the stop function. */
export function startNowTicker(onTick: (now: Date) => void, intervalMs: number, doc?: Pick<Document, "addEventListener" | "removeEventListener" | "visibilityState">): () => void {
  const tick = () => onTick(new Date());
  const timer = setInterval(() => { if (doc?.visibilityState !== "hidden") tick(); }, intervalMs);
  const onVisible = () => { if (doc?.visibilityState === "visible") tick(); };
  doc?.addEventListener("visibilitychange", onVisible);
  return () => {
    clearInterval(timer);
    doc?.removeEventListener("visibilitychange", onVisible);
  };
}

/** The current time, refreshed every `intervalMs` (a minute by default): one call per page so every timer on it moves together. */
export function useNow(intervalMs = 60_000): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    // The first drawing's time is still right when it is under a second old: keeping it saves drawing the page a second time.
    setNow((shown) => { const at = new Date(); return Math.abs(at.getTime() - shown.getTime()) < 1_000 ? shown : at; });
    return startNowTicker(setNow, intervalMs, typeof document === "undefined" ? undefined : document);
  }, [intervalMs]);
  return now;
}
