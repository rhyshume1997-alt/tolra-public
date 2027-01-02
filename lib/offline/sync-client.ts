"use client";

// Queue notices must reach the access guard immediately. Only replay code waits for the shell.
import { useEffect } from "react";
import type { ClockOp } from "./outbox";
import { offlineScope } from "./scope";

export const clockLabel = (action: ClockOp["action"]) => ({ in: "Clock in", out: "Clock out", break_start: "Break start", break_end: "Break end" })[action];

export const syncListeners = new Set<(event: SyncPassEvent) => void>();
/**
 * What a sync pass tells its listeners. sessionGone: the pass found the session gone and sent nothing (the access recheck should run
 * now). quiet: no queued change got an answer from the server in this pass (nothing was sent, or the pass stopped before sending).
 * idle: a background pass found nothing queued, in conflict or refused, and asked the server nothing (syncNow `background`).
 */
export type SyncPassEvent = { sessionGone: boolean; quiet: boolean; idle?: boolean };

/** Runs `listener` after every sync pass (the signed-in person's access is asked again then; lib/use-user.ts). Returns the unsubscribe. */
export function onSyncComplete(listener: (event: SyncPassEvent) => void): () => void {
  syncListeners.add(listener);
  return () => { syncListeners.delete(listener); };
}

// Explicit retry, sign-out and switch requests never wait for the startup timer.
export async function syncNow() {
  const scope = offlineScope();
  if (!scope) return null;
  const engine = await import("./sync");
  if (scope !== offlineScope()) return null;
  return engine.syncNow();
}

export function useOfflineSync() {
  useEffect(() => {
    let disposed = false;
    let stop: (() => void) | undefined;
    let loading = false;
    const start = async () => {
      if (disposed || loading || stop) return;
      loading = true;
      try {
        const engine = await import("./sync");
        if (!disposed) stop = engine.startOfflineSync();
      } catch {
        // An uncached chunk can be unavailable offline. Leave the queue intact and retry on reconnect.
      } finally {
        loading = false;
      }
    };
    const timer = window.setTimeout(start, 2000);
    window.addEventListener("online", start);
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      window.removeEventListener("online", start);
      stop?.();
    };
  }, []);
}
