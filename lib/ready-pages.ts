/**
 * BOUNDARY (module 7, Shell): gets the app's pages ready before they are opened, so a tap changes the page at once instead of waiting for the
 * server's sign-in check first.
 * Inputs: how to fetch one page ahead (Next's router.prefetch, handed over by the menu); then the page the person is about to open, the page they
 * have just left, or their menu's everyday pages; the everyday pages they have been on in this tab (`notePageUsed`).
 * Outputs: `one` (this page, now), `all` (these pages, one after another), `later` (a page just left, once the new one has had its turn), `stop`
 * (the menu has gone: drop the ones it still had waiting), `forget` (everything); `sharedReadyPages` and `warmPage` (one record for the menus and
 * every other link, so a page is not asked for twice); `menuOpenPages` (which pages opening the phone menu gets ready). Nothing is returned: Next
 * keeps the pages, not this file. They are the app's empty pages: every page still reads its own rows from the database when it opens.
 * Must not change:
 * - only what the person does sets this off (the mouse moving over the menu, opening the phone menu, a finger, the mouse or the keyboard on a
 *   link, a page just left), never a timer that repeats and never a page opening by itself: every request restarts the 12-hour sign-out
 *   (middleware.ts), and an unused tab must still be signed out;
 * - a page is not asked for again while it is still kept (KEPT_MS), so the sign-in check is never more than those five minutes old. This is why
 *   next.config.mjs leaves Next's `staleTimes.dynamic` alone: it would count from the first use as well, keep redirects to other screens, and
 *   apply to the customer portal's own pages;
 * - nothing is asked for while the device is offline: Next would keep the failure for the same five minutes;
 * - what is remembered here goes with the kept lists (lib/kept-lists), as Next's own kept pages do (components/dashboard-shell.tsx).
 */
import { keptList } from "@/lib/kept-lists";

/** Next keeps a page fetched ahead for five minutes (its `static` stale time). A second more, so it is gone before it is asked for again. */
export const KEPT_MS = 5 * 60_000 + 1_000;
/** The pause between two pages of `all`: a couple at a time, never a burst. */
export const STEP_MS = 120;
/** How long a page just left waits, so that fetching it never competes with the new page's own reads. */
export const LATER_MS = 2_500;
/** At most this many pages just left wait together (someone going quickly from page to page). */
const LATER_PAGES = 3;

export type ReadyPages = {
  one: (href: string) => void;
  all: (hrefs: readonly string[]) => void;
  later: (href: string) => void;
  stop: () => void;
  forget: () => void;
};

const online = () => typeof navigator === "undefined" || navigator.onLine !== false;
/** The device asks sites to save data: then only the page about to be opened is fetched, never the others. */
export const savingData = () => typeof navigator !== "undefined" && (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData === true;

export function createReadyPages(fetchAhead: (href: string) => void, now: () => number = Date.now): ReadyPages {
  const askedAt = new Map<string, number>();
  let waiting: string[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;
  let left: string[] = [];
  let leftTimer: ReturnType<typeof setTimeout> | null = null;

  const kept = (href: string) => {
    const at = askedAt.get(href);
    return at !== undefined && now() - at < KEPT_MS;
  };
  function one(href: string) {
    if (kept(href) || !online()) return;
    askedAt.set(href, now());
    fetchAhead(href);
  }
  function step() {
    timer = null;
    const next = waiting.findIndex((href) => !kept(href));
    if (next === -1 || !online()) {
      waiting = [];
      return;
    }
    one(waiting[next]);
    waiting = waiting.slice(next + 1);
    if (waiting.length) timer = setTimeout(step, STEP_MS);
  }

  function stop() {
    waiting = [];
    if (timer !== null) clearTimeout(timer);
    timer = null;
  }

  return {
    one,
    // Called for every movement over the menu, so it does nothing while a round is under way or everything is kept. The first page waits a
    // step too: the link under the mouse goes before the rest.
    all(hrefs) {
      if (timer !== null || savingData()) return;
      waiting = hrefs.filter((href) => !kept(href));
      if (waiting.length) timer = setTimeout(step, STEP_MS);
    },
    // Once per page left, never again by itself. Leaving another page starts the wait again for all of them.
    later(href) {
      if (savingData()) return;
      left = [href, ...left.filter((other) => other !== href)].slice(0, LATER_PAGES);
      if (leftTimer !== null) clearTimeout(leftTimer);
      leftTimer = setTimeout(() => {
        leftTimer = null;
        waiting.push(...left.filter((other) => !waiting.includes(other)));
        left = [];
        if (timer === null) step();
      }, LATER_MS);
    },
    stop,
    forget() {
      stop();
      left = [];
      if (leftTimer !== null) clearTimeout(leftTimer);
      leftTimer = null;
      askedAt.clear();
    },
  };
}

let fetchPage: ((href: string) => void) | null = null;
const shared = createReadyPages((href) => fetchPage?.(href));
/** The everyday pages this person has been on in this tab, the newest first. */
let used: string[] = [];
keptList(() => { shared.forget(); used = []; });

/** The one record of what is kept, for both menus. The menu hands over Next's router.prefetch, which is the same function for the app's lifetime. */
export function sharedReadyPages(fetchAhead: (href: string) => void): ReadyPages {
  fetchPage = fetchAhead;
  return shared;
}

/** A link the person has the mouse, the keyboard or a finger on. Does nothing outside the app's frame, where no menu is there to fetch with. */
export function warmPage(href: string): void {
  const page = href.split("#")[0];
  if (fetchPage === null || !page.startsWith("/") || page.startsWith("//") || page.startsWith("/api/")) return;
  if (page === window.location.pathname + window.location.search) return;
  shared.one(page);
}

export function notePageUsed(path: string): void {
  used = [path, ...used.filter((other) => other !== path)].slice(0, 8);
}

/** Opening the phone menu gets at most this many pages ready. */
export const MENU_OPEN_PAGES = 4;

/** Of the everyday pages in this person's menu: the ones they used last, then the first ones in the menu until there are three. Never the page they are on. */
export function menuOpenPages(everyday: readonly string[], current: string): string[] {
  const others = everyday.filter((href) => href !== current);
  const recent = used.filter((href) => others.includes(href)).slice(0, MENU_OPEN_PAGES);
  return [...recent, ...others.filter((href) => !recent.includes(href)).slice(0, Math.max(0, MENU_OPEN_PAGES - 1 - recent.length))];
}
