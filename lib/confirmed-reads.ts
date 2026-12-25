"use client";

/**
 * BOUNDARY (module 1, Sign-in): a page's own list read starts while the person is still being confirmed, and is held back until they are.
 * It is for the pages the app opens with: a refresh, and the dashboard behind the choice of view. (A tap inside the app: lib/early-read.ts.)
 * Inputs: `startConfirmedRead`: the page that is about to open, and who is expected to open it; `settleConfirmedReads`: how the load of the person
 * ended (lib/use-user.ts only). The pages that have such a read are the ones listed in lib/early-read-pages.ts, with the same `PageRead`.
 * Outputs: `takeConfirmedRead`: what the page's own `ask` returned, or null: the page then asks by itself, exactly as it would without this file.
 * `takePageRead`: the same, for a page that may have been opened either way. `openDocumentAhead`: both questions of a page opened by its address, asked
 * by whichever is here first: instrumentation-client.ts, before React starts, or the frame (components/dashboard-shell.tsx).
 * Must not change:
 * - who is expected is a guess from this device; a read is handed over only after a load that began before the page was drawn has let in that very
 *   person, in that very company and in that very view. Every other end throws it away unseen, and stops it: signed out, disabled, removed, no company, a company
 *   still to be chosen, another company or person, a support session, no connection, an error; and so does a second step still to be passed or a
 *   password to be changed, where the server opens another page (lib/forget-person.ts, and CONFIRMED_READ_MS);
 * - it is dropped with the kept lists (lib/kept-lists), at sign-out, at a company switch in this tab or announced by another one, and when access
 *   ends; nothing is started or handed over while the session is ending or the company is being switched, or without a connection;
 * - a page load asks ahead once: whoever calls `openDocumentAhead` second does nothing, also when the first questions have been used by then, so
 *   nothing is asked twice and a read that waits for its page is not stopped;
 * - handed over once, for the same page and exactly the same question, and only within CONFIRMED_READ_MS of its start;
 * - past this device's idle limit (lib/session-policy.ts) nothing is started, let go or handed over: not for the view that is expected, and not for
 *   the view the person turns out to work in;
 * - `ask` starts the guards of the page's read together with the request, and puts nothing on the screen, in a kept list or on the device by itself:
 *   that is the page's, once it has taken the read;
 * - held in this tab's memory only; it grants nothing: it is the same request, with the same session, that the page would send, and the database
 *   answers it for this session's company alone.
 */
import { companyMayHaveChanged, organizationSwitchInProgress, sessionEnding } from "@/lib/access-recheck";
import { takeEarlyRead, type EarlyAsk, type EarlyPerson, type EarlyReadPages, type PageRead } from "@/lib/early-read";
import { EARLY_READ_PAGES } from "@/lib/early-read-pages";
import { keptList } from "@/lib/kept-lists";
import { viewOwner } from "@/lib/kept-view";
import { beginOpeningCheck } from "@/lib/opening-check";
import { lastCompanyOf } from "@/lib/org-settings";
import { pastIdleLimit } from "@/lib/session-policy";
import { readStoredRole } from "@/lib/stored-role";

/** The longest a read waits, from its start, for its person to be confirmed and its page to be drawn. */
export const CONFIRMED_READ_MS = 10_000;
/** A read this young is not made again for the tap that opens its page. */
export const SAME_TAP_MS = 5_000;

type Held = { path: string; search: string; person: EarlyPerson; at: number; question: string | null; asked: EarlyAsk | null; letGo: boolean; stop: AbortController };

export function createConfirmedReads(pages: EarlyReadPages, allowed: (person: { orgId: string; role: string | null }) => boolean, now: () => number = () => Date.now()) {
  let held: Held | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  function release(): Held | null {
    const mine = held;
    held = null;
    if (timer !== null) clearTimeout(timer);
    timer = null;
    return mine;
  }
  /** Thrown away, and stopped if it is still on its way. */
  function drop(): void {
    release()?.stop.abort();
  }

  function ask(read: PageRead, mine: Held): void {
    const visit = { ...mine.person, path: mine.path, params: new URLSearchParams(mine.search) };
    mine.question = read.question(visit);
    if (mine.question === null) return drop();
    mine.asked = read.ask(visit, mine.stop.signal);
    // The page is told of a failure when it takes the read; one nobody takes is nobody's error.
    mine.asked.answer.catch(() => {});
  }

  return {
    /** `href` is about to open for `person`, who is not confirmed yet. */
    start(href: string, person: EarlyPerson): void {
      const [path, search = ""] = href.split("#")[0].split("?");
      // The screen in the address may not be the one that is opening (the choice of view, with the dashboard's read already on its way).
      if (!Object.hasOwn(pages, path)) return;
      if (!allowed(person)) return drop();
      const same = held && held.path === path && held.search === search && held.person.owner === person.owner && held.person.role === person.role;
      if (same && !held!.letGo && now() - held!.at < SAME_TAP_MS) return;
      drop();
      const mine: Held = { path, search, person, at: now(), question: null, asked: null, letGo: false, stop: new AbortController() };
      held = mine;
      timer = setTimeout(drop, CONFIRMED_READ_MS);
      void Promise.resolve().then(pages[path]).then((read) => { if (held === mine && allowed(person)) ask(read, mine); }).catch(() => { if (held === mine) drop(); });
    },
    /** How the load of the person ended: who was let in, or null when nobody was. */
    settle(confirmed: { owner: string | null; role: string | null } | null): void {
      if (!held) return;
      if (!confirmed?.owner || confirmed.owner !== held.person.owner || confirmed.role !== held.person.role || !allowed({ orgId: held.person.orgId, role: confirmed.role })) return drop();
      held.letGo = true;
    },
    take<T extends EarlyAsk>(path: string, owner: string | null, question: string): T | null {
      const mine = held;
      if (mine?.path !== path) return null;
      const fits = mine.letGo && mine.asked && owner && mine.person.owner === owner && mine.question === question
        && now() - mine.at < CONFIRMED_READ_MS && allowed(mine.person);
      if (fits) return release()!.asked as T;
      // Not let go yet, or not what the page asks for: the page asks by itself, so this one is for nobody.
      drop();
      return null;
    },
    drop,
  };
}

const online = () => typeof navigator === "undefined" || navigator.onLine !== false;
const shared = createConfirmedReads(EARLY_READ_PAGES, ({ orgId, role }) =>
  online() && !sessionEnding.value && !organizationSwitchInProgress() && !companyMayHaveChanged(orgId) && !pastIdleLimit(role));
keptList(shared.drop);

export const startConfirmedRead = shared.start;
export const settleConfirmedReads = shared.settle;
export const takeConfirmedRead = shared.take;
export const dropConfirmedReads = shared.drop;

/** For a page: the read made for this visit, whether it began at a tap in the menu or while the app was opening. Null: ask as usual. */
export function takePageRead<T extends EarlyAsk>(path: string, owner: string | null, question: string): T | null {
  const early = takeEarlyRead<T>(path, owner, question);
  const confirmed = takeConfirmedRead<T>(path, owner, question);
  return early ?? confirmed;
}

/**
 * The app is opening at `href` (a refresh, a link from outside): the person is asked for now, before the frame is drawn, and the page's read beside
 * it when this device knows who worked where last. `role`: the view last worked in here.
 */
export function openPageAhead(href: string, role: string | null): void {
  void beginOpeningCheck().then((userId) => {
    const orgId = userId && lastCompanyOf(userId);
    const owner = viewOwner({ id: userId, organization_id: orgId });
    if (userId && orgId && owner && role) startConfirmedRead(href, { owner, orgId, userId, role });
  });
}

let documentOpened = false;

/** The page this document was opened at, once per page load: the second caller does nothing, whichever it is and however late it comes. */
export function openDocumentAhead(): void {
  if (documentOpened) return;
  documentOpened = true;
  openPageAhead(`${window.location.pathname}${window.location.search}`, readStoredRole());
}
