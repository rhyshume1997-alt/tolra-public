/**
 * BOUNDARY (module 7, Shell): a page's own list read starts at the tap that opens the page, and the page takes that same read over when it mounts.
 * Inputs: `earlyReadsFor`: who is signed in, handed over by the menu; `warmEarlyRead`: the person is on a link, or has opened the menu (fetches the
 * read's code, never data); `startEarlyRead`: the person has pressed it; `cancelEarlyRead`: that press was no tap (a finger that scrolls the menu).
 * The pages that have such a read are listed in lib/early-read-pages.ts.
 * Outputs: `openedByTap`: whether a tap is opening this page now; `takeEarlyRead`: what the page's own `ask` returned at the tap, or null: the page then asks by itself, exactly as it would without this file.
 * Must not change:
 * - a read is started only by a person opening that page, never by a timer, a hover or a menu being drawn (reading ahead is lib/read-ahead.ts, and
 *   what that brings is never handed over here: it is no fresh read);
 * - it is handed over once, only to the same person in the same company, for the same page and exactly the same question, and only within
 *   EARLY_READ_MS of its start. The page asking for anything else drops it. That is why it may count as the visit's own fresh read;
 * - `ask` starts every guard of the page's read (lib/jobs/board-cache beginJobsBoardRead and its equals) together with the request, so a change made
 *   while it is on its way is noticed just as for a read the page starts itself;
 * - it is dropped with the kept lists (sign-out, another person or company, access ended: lib/kept-lists, lib/forget-person.ts), and nothing is
 *   started or handed over while the session is ending or the company is being switched, in this tab or in another one (every open tab shares the
 *   sign-in): asked at the tap, once the read's code is in, and when the page takes the read. A read that is dropped is also stopped (`signal`);
 * - a read that failed is the page's to ask again: the page never shows a failure of a read it did not start before asking once itself;
 * - held in this tab's memory only; it grants nothing: it is the same request, with the same session, that the page would send.
 */
import { companyMayHaveChanged, sessionEnding } from "@/lib/access-recheck";
import { EARLY_READ_PAGES } from "@/lib/early-read-pages";
import { keptList } from "@/lib/kept-lists";

/** How long a read waits for its page. A page that takes longer to open asks by itself. */
export const EARLY_READ_MS = 5_000;

/** `owner` is lib/kept-view viewOwner: company and person. `role`: the view worked in, for a page whose question depends on it. */
export type EarlyPerson = { owner: string; orgId: string; userId: string; role: string | null };
/** `path`: the page's address without what follows it. `params`: what follows the "?". */
export type EarlyVisit = EarlyPerson & { path: string; params: URLSearchParams };
/** What `ask` returns: the promise of the rows, with whatever the page started beside it (its guard, its offline saver). */
export type EarlyAsk = { answer: Promise<unknown> };
/** One page's read. */
export type PageRead<T extends EarlyAsk = EarlyAsk> = {
  /** Names exactly what `ask` will ask (null: nothing to start for this visit). The page gives the same text when it takes the read. */
  question: (visit: EarlyVisit) => string | null;
  /** Starts the read. `signal` stops it when nobody will take it; it is never used once the page has taken the read. */
  ask: (visit: EarlyVisit, signal: AbortSignal) => T;
  /** The same list read before any tap (lib/read-ahead.ts), put in the page's own kept list. Leave it out for a page that is not read ahead. */
  ahead?: {
    /** False while the page keeps anything already: what a visit read is never replaced by this. */
    needed: (visit: EarlyVisit) => boolean;
    /**
     * Reads (at most the first 1,000 rows) and keeps them. Just before keeping them it asks once more: nothing newer was kept, nothing changed, and
     * lib/kept-lists sincePersonHere, which began with the read, still says yes (the same person, and no company being switched in any tab).
     */
    read: (visit: EarlyVisit, signal: AbortSignal) => Promise<void>;
  };
};
export type EarlyReadPages = Record<string, () => Promise<PageRead>>;

type Started = { path: string; owner: string; orgId: string; question: string; at: number; asked: EarlyAsk; stop: AbortController };

export function createEarlyReads(pages: EarlyReadPages, allowed: (orgId: string) => boolean, now: () => number = Date.now) {
  const code = new Map<string, PageRead>();
  const loading = new Map<string, Promise<PageRead | null>>();
  let person: EarlyPerson | null = null;
  let started: Started | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  /** The tap whose read's code is still being fetched. Gone once its page has asked by itself: that read is then not started any more. */
  let coming: { path: string } | null = null;

  function release(): Started | null {
    const held = started;
    coming = null;
    started = null;
    if (timer !== null) clearTimeout(timer);
    timer = null;
    return held;
  }
  function drop(): void {
    release()?.stop.abort();
  }

  /** The code of one page's read; null when it can't be fetched (asked again next time). */
  function load(path: string): Promise<PageRead | null> {
    const ready = code.get(path);
    if (ready) return Promise.resolve(ready);
    const waiting = loading.get(path);
    if (waiting) return waiting;
    const promise = Promise.resolve().then(pages[path]).then((read) => { code.set(path, read); return read; }, () => null).finally(() => loading.delete(path));
    loading.set(path, promise);
    return promise;
  }

  function begin(read: PageRead, visit: EarlyVisit): void {
    const question = read.question(visit);
    if (question === null) return drop();
    // A press and its click are one tap.
    if (started && started.path === visit.path && started.owner === visit.owner && started.question === question && now() - started.at < EARLY_READ_MS) return;
    drop();
    const at = now();
    const stop = new AbortController();
    const asked = read.ask(visit, stop.signal);
    // The page is told of a failure when it takes the read; one nobody takes is nobody's error.
    asked.answer.catch(() => {});
    started = { path: visit.path, owner: visit.owner, orgId: visit.orgId, question, at, asked, stop };
    timer = setTimeout(drop, EARLY_READ_MS);
  }

  return {
    /** Who the next taps are for; null when nobody is signed in any more. */
    forPerson(next: EarlyPerson | null): void {
      if (next?.owner !== person?.owner) drop();
      person = next;
    },
    person: () => person,
    load: (path: string): Promise<PageRead | null> => (Object.hasOwn(pages, path) ? load(path) : Promise.resolve(null)),
    /** The code of that page's read, so a tap can start it at once. */
    warm(href: string): void {
      const { path } = addressOf(href);
      if (Object.hasOwn(pages, path)) void load(path);
    },
    start(href: string): void {
      const { path, params } = addressOf(href);
      // Going somewhere else: what was started for another page is not going to be used.
      if ((started ?? coming)?.path !== path) drop();
      if (!person || !Object.hasOwn(pages, path)) return;
      if (!allowed(person.orgId)) return drop();
      const visit = { ...person, path, params };
      const ready = code.get(path);
      if (ready) return begin(ready, visit);
      const mine = { path };
      coming = mine;
      void load(path).then((read) => { if (read && coming === mine && person?.owner === visit.owner && allowed(visit.orgId)) begin(read, visit); });
    },
    take<T extends EarlyAsk>(path: string, owner: string | null, question: string): T | null {
      if ((started ?? coming)?.path !== path) return null;
      if (started && owner && allowed(started.orgId) && started.owner === owner && started.question === question && now() - started.at < EARLY_READ_MS) return release()!.asked as T;
      drop();
      return null;
    },
    waitsFor: (path: string): boolean => (started ?? coming)?.path === path,
    drop,
    forget(): void {
      drop();
      person = null;
    },
  };
}

function addressOf(href: string): { path: string; params: URLSearchParams } {
  const [page, search = ""] = href.split("#")[0].split("?");
  return { path: page, params: new URLSearchParams(search) };
}

const online = () => typeof navigator === "undefined" || navigator.onLine !== false;
/** Nothing is read for this company while the device is offline, the session is ending, or this tab or another one is switching to another company. */
export const mayReadNow = (orgId: string) => online() && !sessionEnding.value && !companyMayHaveChanged(orgId);
const shared = createEarlyReads(EARLY_READ_PAGES, mayReadNow);
keptList(shared.forget);

export const earlyReadsFor = shared.forPerson;
export const earlyReadPerson = shared.person;
export const loadPageRead = shared.load;
export const warmEarlyRead = shared.warm;
/** `href` as the link has it. The page already open is not opened again, so nothing is started for it. */
export function startEarlyRead(href: string): void {
  if (typeof window !== "undefined" && addressOf(href).path === window.location.pathname) return shared.drop();
  shared.start(href);
}
export const cancelEarlyRead = shared.drop;
export const takeEarlyRead = shared.take;
/** While a page first draws: a tap on a link opened it, so it starts at its top. Back, a refresh and an address typed in say no. */
export const openedByTap = shared.waitsFor;
