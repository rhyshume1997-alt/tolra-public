/**
 * BOUNDARY (module 7, Shell): the page the person has just asked for and is still waiting for, so the top bar and the menu can say so at once.
 * Inputs: `startNavigation` from a tap on a menu item, a tile or a search result; `endNavigation` when the page has arrived (components/topbar.tsx, components/nav-arrival.tsx).
 * Outputs: `useNavPending`: that page's path, or null.
 * Must not change: it only says where the person is going. It never starts, stops or blocks a navigation, and the page they are on stays as it is;
 * the page already open is never "on its way"; it ends on arrival, on a new address for the open page, on Back or Forward, on returning to a page the browser kept, and by itself
 * after NAV_PENDING_MS, so a cancelled or failed one never stays on the screen.
 */
import { useSyncExternalStore } from "react";

export const NAV_PENDING_MS = 10_000;

let target: string | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();

function set(next: string | null) {
  if (timer !== null) clearTimeout(timer);
  timer = next === null ? null : setTimeout(endNavigation, NAV_PENDING_MS);
  if (next === target) return;
  target = next;
  for (const listener of [...listeners]) listener();
}

export function endNavigation(): void {
  set(null);
}

/** `href` as the link has it. The same page (whatever its filter), another site or an address that can't be read shows nothing. */
export function startNavigation(href: string): void {
  let path: string | null = null;
  try {
    const url = new URL(href, window.location.href);
    if (url.origin === window.location.origin && url.pathname !== window.location.pathname) path = url.pathname;
  } catch { /* nothing to show */ }
  set(path);
}

/** A tap that opens another tab or window, or saves the link, leaves this page as it is. */
export const staysHere = (event: { metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; button?: number }): boolean =>
  event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || (event.button ?? 0) !== 0;

function subscribe(listener: () => void): () => void {
  if (listeners.size === 0) {
    window.addEventListener("popstate", endNavigation);
    window.addEventListener("pageshow", endNavigation);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size) return;
    window.removeEventListener("popstate", endNavigation);
    window.removeEventListener("pageshow", endNavigation);
  };
}

export function useNavPending(): string | null {
  return useSyncExternalStore(subscribe, () => target, () => null);
}
