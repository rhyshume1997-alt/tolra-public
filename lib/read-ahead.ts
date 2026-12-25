/**
 * BOUNDARY (module 7, Shell): the everyday lists are read before the tap that opens them, once the person has stopped for a moment, so that tap shows them at once.
 * Inputs: `readAhead`: the pages in this person's own menu, from the menu (lib/use-menu-reads.ts) when the Dashboard is on the screen (`idle`) or the
 * phone menu has opened (`opened`); how this document was opened; the pages' own reads (lib/early-read-pages.ts, their `ahead`).
 * Outputs: nothing is returned: each page's read puts the rows in the list that page already keeps for a return visit, which it shows as "updating"
 * (looked at, not worked on) until the read begun at the tap has checked them.
 * Must not change:
 * - only pages in the menu of the person signed in now, once per page, READ_AHEAD_PAGES at most, one at a time, and never one the page keeps already;
 * - the round of the menu's pages is once per sign-in: only where the person signed in inside this document. After a refresh, or when the app is opened
 *   again with the sign-in still there, nothing is read ahead until the phone menu opens, and then REOPENED_PAGES of the LIKELIEST at most;
 * - the likeliest go first, and once the phone menu is open they don't wait for a quiet moment: the tap may come any second. The others do;
 * - it stops at once, request included, when the person presses anything (so a page that is tapped never waits behind another one's rows) or the
 *   tab is hidden, and goes on only after RESUME_MS without a press. A page stopped twice is left;
 * - never with "save data" on, on a 2g connection, offline, in a hidden tab, in a support session, while the session is ending or the company is being
 *   switched in any tab: asked before each page, once its code is in, and again just before its rows are kept (lib/kept-lists sincePersonHere);
 * - it waits until the open page's own requests are done (CALM_MS without an answer);
 * - forgotten with the kept lists (sign-out, another person or company, access ended). In this tab's memory only, nothing on the device;
 * - the page's own empty page is got ready with its rows (lib/ready-pages) only once the person has pressed something in this tab: that request restarts
 *   the 12-hour sign-out, the database's do not. There is no repeating timer: a tab left alone goes quiet and is still signed out.
 */
import { earlyReadPerson, loadPageRead, mayReadNow, type EarlyPerson, type PageRead } from "@/lib/early-read";
import { EARLY_READ_PAGES } from "@/lib/early-read-pages";
import { keptList } from "@/lib/kept-lists";
import { isSupportSession } from "@/lib/offline/store";
import { savingData, warmPage } from "@/lib/ready-pages";

/** At most this many pages per sign-in: a request and up to 1,000 rows each. */
export const READ_AHEAD_PAGES = 8;
/** The pages most people go to next, the likeliest first. */
export const LIKELIEST = ["/jobs", "/invoices", "/quotes"];
/** How many of those are read ahead in a document the person did not sign in in. */
export const REOPENED_PAGES = 2;
/** The open page has asked for nothing, and nothing has come in, for this long. */
export const CALM_MS = 400;
/** How long after a press it goes on. */
export const RESUME_MS = 2_500;
/** How often it looks whether the page is calm, and how many times before it leaves it until the menu or the Dashboard asks again. */
const LOOK_MS = 150;
const LOOKS = 100;

export type ReadAheadParts = {
  person: () => EarlyPerson | null;
  load: (path: string) => Promise<PageRead | null>;
  allowed: (orgId: string) => boolean;
  /** Milliseconds since the last answer arrived. */
  calmFor: () => number;
  /** Runs it when the browser has nothing better to do, or after `within` milliseconds. */
  whenIdle: (run: () => void, within: number) => void;
  pageReady: (path: string) => void;
};

export function createReadAhead(parts: ReadAheadParts) {
  let waiting: string[] = [];
  /** Those of them that don't wait for a quiet moment. */
  let soon: readonly string[] = [];
  /** Pages this sign-in is finished with: read, kept already, without a read, or stopped twice. */
  const done = new Set<string>();
  const tries = new Map<string, number>();
  let running: { path: string; stop: AbortController } | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let looks = 0;
  /** Goes up at every stop, so a step that was waiting (for its code, for a quiet moment) knows it is not wanted any more. */
  let round = 0;

  function next(after: number): void {
    if (timer !== null) clearTimeout(timer);
    timer = waiting.length ? setTimeout(look, after) : null;
  }
  function look(): void {
    timer = null;
    const person = parts.person();
    if (!person || !parts.allowed(person.orgId)) return;
    const hurry = soon.includes(waiting[0]);
    if (!hurry && parts.calmFor() < CALM_MS) {
      looks += 1;
      if (looks < LOOKS) next(LOOK_MS);
      return;
    }
    const mine = round;
    parts.whenIdle(() => { if (mine === round) void one(mine); }, hurry ? 200 : 2_000);
  }
  async function one(mine: number): Promise<void> {
    const person = parts.person();
    if (!person || !parts.allowed(person.orgId)) return;
    const path = waiting.shift();
    if (path === undefined) return;
    const request = new AbortController();
    running = { path, stop: request };
    try {
      const page = await parts.load(path);
      if (mine !== round || !parts.allowed(person.orgId)) return;
      const visit = { ...person, path, params: new URLSearchParams() };
      if (page?.ahead) parts.pageReady(path);
      if (page?.ahead?.needed(visit) && (tries.has(path) || tries.size < READ_AHEAD_PAGES)) {
        tries.set(path, (tries.get(path) ?? 0) + 1);
        await page.ahead.read(visit, request.signal);
      }
    } catch {
      // Not read ahead: the page reads it when it opens.
    } finally {
      // Stopped meanwhile: `stop` has already said what becomes of this page.
      if (mine === round) {
        running = null;
        done.add(path);
        looks = 0;
        next(0);
      }
    }
  }
  function stop(): void {
    round += 1;
    looks = 0;
    if (timer !== null) clearTimeout(timer);
    timer = null;
    if (!running) return;
    const { path, stop: request } = running;
    running = null;
    request.abort();
    if ((tries.get(path) ?? 0) >= 2) done.add(path);
    else waiting.unshift(path);
  }

  return {
    /** These pages, in this order; `now`: those that don't wait for a quiet moment. The pages of an earlier call that are left are replaced. */
    begin(paths: readonly string[], after = 0, now: readonly string[] = []): void {
      if (running && !paths.includes(running.path)) stop();
      soon = now;
      waiting = paths.filter((path) => !done.has(path) && path !== running?.path);
      if (running) return;
      stop();
      next(after);
    },
    /** The person pressed something. */
    pressed(): void {
      if (!running && !waiting.length) return;
      stop();
      // From here on they all wait for a quiet moment: the page that was tapped comes first.
      soon = [];
      next(RESUME_MS);
    },
    stop,
    forget(): void {
      stop();
      waiting = [];
      done.clear();
      tries.clear();
    },
  };
}

let answeredAt = 0;
let watching = false;
/** Set up at the first call, in the browser only: when answers arrive, and what the person presses. */
function watch(): void {
  if (watching) return;
  watching = true;
  try {
    new PerformanceObserver((list) => { for (const entry of list.getEntries()) answeredAt = Math.max(answeredAt, (entry as PerformanceResourceTiming).responseEnd); }).observe({ type: "resource", buffered: true });
  } catch { /* this browser doesn't say: the quiet moment below decides alone */ }
  const pressed = () => shared.pressed();
  window.addEventListener("pointerdown", pressed, { capture: true, passive: true });
  window.addEventListener("keydown", pressed, { capture: true, passive: true });
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") shared.stop(); });
}

const slowConnection = () => /2g$/.test((navigator as Navigator & { connection?: { effectiveType?: string } }).connection?.effectiveType ?? "");
const mayReadAhead = (orgId: string) => mayReadNow(orgId) && !savingData() && !slowConnection() && document.visibilityState !== "hidden" && !isSupportSession();
/** The person has pressed something since this tab was loaded. A browser that can't say counts as "no". */
const pressedOnce = () => (navigator as Navigator & { userActivation?: { hasBeenActive?: boolean } }).userActivation?.hasBeenActive === true;

const shared = createReadAhead({
  person: earlyReadPerson,
  load: loadPageRead,
  allowed: mayReadAhead,
  calmFor: () => performance.now() - answeredAt,
  whenIdle: (run, within) => { if (typeof window.requestIdleCallback === "function") window.requestIdleCallback(() => run(), { timeout: within }); else setTimeout(run, 200); },
  pageReady: (path) => { if (pressedOnce()) warmPage(path); },
});
keptList(shared.forget);

/**
 * The person signed in inside this document: it was opened on one of the pages of signing in, and the app followed without a new one. A refresh, a tab
 * or installed app opened again, and a company switch start a document inside the app. So does "Choose view" in the menu, by somebody who is in
 * already: the choice of view counts only when the choice of company led to it. A browser that can't say counts as inside. Nothing is stored.
 */
function signedInHere(): boolean {
  try {
    const [opened] = performance.getEntriesByType("navigation") as PerformanceNavigationTiming[];
    const { pathname } = new URL(opened.name);
    // The sign-in page itself may have been refreshed before anybody signed in; the steps after it are refreshed by someone who has.
    if (pathname === "/login") return true;
    if (opened.type === "reload") return false;
    return pathname === "/select-role" ? document.referrer !== "" && new URL(document.referrer).pathname === "/choose-company" : pathname === "/mfa" || pathname === "/choose-company";
  } catch {
    return false;
  }
}

/**
 * `menu`: every page in this person's menu. `idle`: the Dashboard is on the screen. `opened`: the phone menu has just been opened: the likeliest pages
 * first, then `next` (the ones this person used last), then the others, in the order of lib/early-read-pages.ts.
 */
export function readAhead(menu: readonly string[], how: "idle" | { opened: { next: readonly string[]; after: number } }): void {
  watch();
  const readable = Object.keys(EARLY_READ_PAGES).filter((path) => menu.includes(path));
  const elsewhere = (path: string) => path !== window.location.pathname;
  const likeliest = LIKELIEST.filter((path) => readable.includes(path));
  if (how === "idle") {
    if (signedInHere()) shared.begin(readable.filter(elsewhere));
    return;
  }
  const { next, after } = how.opened;
  // The limit counts before the open page is left out, so opening the menu on page after page never adds up to more.
  if (!signedInHere()) return shared.begin(likeliest.slice(0, REOPENED_PAGES).filter(elsewhere), after, likeliest);
  shared.begin([...new Set([...likeliest, ...next.filter((path) => readable.includes(path)), ...readable])].filter(elsewhere), after, likeliest);
}
