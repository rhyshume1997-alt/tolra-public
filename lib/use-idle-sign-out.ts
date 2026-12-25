"use client";

import { useEffect, useRef, useState } from "react";

import { sessionEnding } from "@/lib/access-recheck";
import { clearEndedSignIns, signInsOnDevice } from "@/lib/ended-sign-in-cookies";
import { pendingEntries } from "@/lib/offline/outbox";
import { offlineScope } from "@/lib/offline/scope";
import { LAST_ACTIVE_KEY, LOCK_NOTICE_KEY, activityDecision, forgetLastActive, idleExceeded, idleLimitMs, pastIdleLimit, readLastActive, reasonFor } from "@/lib/session-policy";
import { supabase } from "@/lib/supabase";

const CHECK_EVERY_MS = 30_000;
const WRITE_EVERY_MS = 15_000;
/** The longest the lock waits for the server and for this device's queue. A connection that has gone dead must not hold it on the loading screen. */
export const LOCK_WAIT_MS = 5_000;

function writeLastActive(now: number) {
  try {
    window.localStorage.setItem(LAST_ACTIVE_KEY, String(now));
  } catch {
    // Storage unavailable: the in-memory time below still ends an idle page.
  }
}

/**
 * Ends this device's sign-in after the idle limit for the role being worked as (lib/session-policy.ts): 30 minutes for the
 * workshop tablet (locked), 12 hours for office and admin (expired). The person is signed out here and must enter their
 * password on the sign-in page. Offline changes still waiting to sync are NOT removed: they stay filed under this person and
 * company, and the sign-in page says so. Runs from the dashboard shell and the choice of view.
 *
 * The sign-in is off the device for good: a token refresh still on its way may write its cookies again after the wait is over, so they are cleared
 * once more as the page goes away and when a late sign-out settles. A sign-in made after the lock stays (lib/ended-sign-in-cookies.ts).
 *
 * Answers true from the very first draw with a person when the last use was already past the limit, and stays true until the
 * sign-out has left the page (LOCK_WAIT_MS at most): the caller keeps its loading screen for as long, so no page is drawn and none of its
 * reads begin. A page that is already open when the limit passes, or when the person is given a view with a shorter one, stays as it is until the
 * sign-in page replaces it.
 */
export function useIdleSignOut(activeRole: string | null | undefined, enabled: boolean): boolean {
  // Decided while drawing, before anything inside the frame can be drawn: once, at the first draw with a person.
  const [decided, setDecided] = useState({ enabled: false, locked: false });
  if (decided.enabled !== enabled) setDecided({ enabled, locked: decided.locked || (enabled && pastIdleLimit(activeRole)) });
  const locked = decided.locked;
  /** One sign-out, however often the effect below runs. */
  const endingRef = useRef(false);
  /** The effect has run for the person now on the screen: their page is open. */
  const openRef = useRef(false);
  /** The sign-ins this page has been open with: the lock ends these, also when another tab has already cleared their cookies. */
  const signInsRef = useRef<ReadonlySet<string>>(new Set());

  useEffect(() => {
    const opening = !openRef.current;
    openRef.current = enabled;
    if (!enabled) return;
    const limit = idleLimitMs(activeRole);
    const reason = reasonFor(activeRole);
    let lastWrite = 0;
    let lastSeen = Date.now();

    // Reloading the page or opening a new tab does not restart the clock: the stored time of the last use is read FIRST, and
    // if it is already past the limit the device locks now, before anything is written (lib/session-policy pastIdleLimit).
    const stored = readLastActive();
    const expiredOnMount = locked || pastIdleLimit(activeRole);
    if (!expiredOnMount && stored && Number.isFinite(Number(stored))) lastSeen = Math.min(Number(stored), Date.now());

    function noteSignIns() {
      signInsRef.current = new Set([...signInsRef.current, ...signInsOnDevice()]);
    }

    async function endSignIn() {
      if (endingRef.current) return;
      endingRef.current = true;
      sessionEnding.value = true;
      // Read before any wait: whatever is signed in after this moment is a new sign-in, not the one being ended.
      noteSignIns();
      const ended = signInsRef.current;
      const clearEnded = () => clearEndedSignIns(ended);
      const tooLong = new Promise<null>((resolve) => { setTimeout(() => resolve(null), LOCK_WAIT_MS); });
      let pending = 0;
      try {
        const scope = offlineScope();
        if (scope) pending = (await Promise.race([pendingEntries(scope), tooLong]))?.length ?? 0;
      } catch {
        // The count is only for the message.
      }
      try {
        window.localStorage.setItem(LOCK_NOTICE_KEY, JSON.stringify({ reason, pending }));
      } catch {
        // The sign-in page then just shows the plain form.
      }
      try {
        if (supabase) {
          const signingOut = supabase.auth.signOut();
          // Also after the wait below is over: the person may have chosen to stay on a page with unsaved work.
          void signingOut.then(clearEnded, clearEnded);
          await Promise.race([signingOut, tooLong]);
        }
      } catch (err) {
        console.error(err);
      }
      // Offline (or with no answer in time) the server can't be told and supabase-js keeps the session: end it on this device regardless. The offline copy and
      // the queue of unsynced changes are deliberately left alone.
      clearEnded();
      forgetLastActive();
      window.addEventListener("pagehide", clearEnded);
      window.location.assign(`/login?${reason}=1`);
    }

    /** The time of the last use. The stored time is the one source of truth (every tab writes it); this page's own time is only
     * the fallback when storage can't be read. */
    function latestActive() {
      const shared = readLastActive();
      return shared !== null && Number.isFinite(Number(shared)) ? Number(shared) : lastSeen;
    }

    function check() {
      if (idleExceeded(latestActive(), Date.now(), limit)) void endSignIn();
      // At every check: the person may have signed in again in another tab while this page stayed open.
      else noteSignIns();
    }

    function onActivity() {
      if (endingRef.current) return;
      const now = Date.now();
      // Expiry first: a tap or key press after the limit has passed locks the device. It must never record a new time, which
      // would rescue a sign-in that has already expired (the next check would then find it in use).
      if (activityDecision(latestActive(), now, limit) === "lock") {
        void endSignIn();
        return;
      }
      lastSeen = now;
      if (now - lastWrite > WRITE_EVERY_MS) {
        lastWrite = now;
        writeLastActive(now);
      }
    }

    if (expiredOnMount) {
      // The limit passed between the first draw and now. A page that was open already stays, so the browser can still ask about unsaved work.
      if (opening && !locked) setDecided((before) => ({ ...before, locked: true }));
      void endSignIn();
      return () => undefined;
    }
    // A first visit starts the clock; a stored time inside the limit is kept as it is (only real activity moves it).
    if (!stored) writeLastActive(lastSeen);
    const events: Array<keyof WindowEventMap> = ["pointerdown", "keydown", "touchstart", "scroll", "wheel"];
    for (const name of events) window.addEventListener(name, onActivity, { passive: true });
    const onVisible = () => { if (document.visibilityState === "visible") check(); };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", check);
    const timer = setInterval(check, CHECK_EVERY_MS);
    check();
    return () => {
      for (const name of events) window.removeEventListener(name, onActivity);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", check);
      clearInterval(timer);
    };
  }, [activeRole, enabled, locked]);

  return locked;
}
