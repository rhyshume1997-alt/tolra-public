/**
 * BOUNDARY (module 7, Shell): gets the side menu's pages ready before they are clicked, so a click changes the page at once instead of
 * waiting for the server's sign-in check first.
 * Inputs: how to fetch one page ahead (Next's router.prefetch); then the page the person is about to open, or their menu's everyday pages.
 * Outputs: `one` (this page, now), `all` (these pages, one after another), `stop` (drop the ones still waiting). Nothing is returned: Next
 * keeps the pages, not this file. They are the app's empty pages: every page still reads its own rows from the database when it opens.
 * Must not change:
 * - only what the person does sets this off (the mouse moving over the menu, a finger or the keyboard on a link, a page just left), never a
 *   timer and never a page opening by itself: every request restarts the 12-hour sign-out (middleware.ts), and an unused tab must still be
 *   signed out;
 * - a page is not asked for again while it is still kept (KEPT_MS), so the sign-in check is never more than those five minutes old;
 * - nothing is asked for while the device is offline: Next would keep the failure for the same five minutes.
 */

/** Next keeps a page fetched ahead for five minutes (its `static` stale time). A second more, so it is gone before it is asked for again. */
export const KEPT_MS = 5 * 60_000 + 1_000;
/** The pause between two pages of `all`: a couple at a time, never a burst. */
export const STEP_MS = 120;

export type ReadyPages = {
  one: (href: string) => void;
  all: (hrefs: readonly string[]) => void;
  stop: () => void;
};

const online = () => typeof navigator === "undefined" || navigator.onLine !== false;
/** The device asks sites to save data: then only the page about to be opened is fetched, never the others. */
const savingData = () => typeof navigator !== "undefined" && (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData === true;

export function createReadyPages(fetchAhead: (href: string) => void, now: () => number = Date.now): ReadyPages {
  const askedAt = new Map<string, number>();
  let waiting: string[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;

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

  return {
    one,
    // Called for every movement over the menu, so it does nothing while a round is under way or everything is kept. The first page waits a
    // step too: the link under the mouse goes before the rest.
    all(hrefs) {
      if (timer !== null || savingData()) return;
      waiting = hrefs.filter((href) => !kept(href));
      if (waiting.length) timer = setTimeout(step, STEP_MS);
    },
    stop() {
      waiting = [];
      if (timer !== null) clearTimeout(timer);
      timer = null;
    },
  };
}
