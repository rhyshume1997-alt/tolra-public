"use client";

/**
 * BOUNDARY (module 7, Shared UI): how a list page is shown (cards, list or table) and whether the screen is wide or a phone.
 * Inputs: the page's name, its usual view, the signed-in person, this device's memory and screen. Outputs: the view and its setter.
 * Must not change: the choice is kept on this device per person and page; nothing else is kept; the first picture of a page the server drew is
 * the server's own, or the browser would throw that page away and draw it again.
 */
import { useCallback, useMemo, useState, useSyncExternalStore } from "react";

import { DESK_QUERY, effectiveViewMode } from "@/lib/shell-status";
import { useUser } from "@/lib/use-user";

/** How a list page shows its records: cards, compact one-line rows, or the full table. */
export type ViewMode = "cards" | "list" | "table";
export const VIEW_MODES: ViewMode[] = ["cards", "list", "table"];

/** True on screens wider than 1024px (the fixed-sidebar, dense-table layout). Wide while rendering on the server. */
export function useIsWide(): boolean {
  return useSyncExternalStore(
    (notify) => {
      const query = window.matchMedia(DESK_QUERY);
      query.addEventListener("change", notify);
      return () => query.removeEventListener("change", notify);
    },
    () => window.matchMedia(DESK_QUERY).matches,
    () => true,
  );
}

/** True below the md breakpoint (phones): the Job Board's pickers open as bottom sheets there. False while rendering on the server. */
export function useIsPhone(): boolean {
  return useSyncExternalStore(
    (notify) => {
      const query = window.matchMedia("(max-width: 767px)");
      query.addEventListener("change", notify);
      return () => query.removeEventListener("change", notify);
    },
    () => window.matchMedia("(max-width: 767px)").matches,
    () => false,
  );
}

/** localStorage key: per signed-in person and per page, on this device. */
export const viewModeKey = (userId: string | undefined, page: string) => `view-mode:${userId ?? "anon"}:${page}`;

export function readViewMode(key: string, fallback: ViewMode): ViewMode {
  try {
    const stored = window.localStorage.getItem(key);
    return VIEW_MODES.includes(stored as ViewMode) ? (stored as ViewMode) : fallback;
  } catch {
    return fallback;
  }
}

const nothingToWatch = () => () => undefined;

/**
 * The view chosen for a list page, remembered per person per page (this device). Phones always show cards: the
 * pages render their card layout below the md breakpoint whatever is chosen here. Up to 1024px a chosen "table" is
 * returned as "cards" (see effectiveViewMode); so is "list" on a page that passes `listNeedsWide`.
 */
export function useViewMode(page: string, fallback: ViewMode, options: { listNeedsWide?: boolean } = {}): [ViewMode, (mode: ViewMode) => void] {
  const { user } = useUser();
  const key = viewModeKey(user?.id, page);
  const wide = useIsWide();
  // What this device remembers is read as the list is first drawn, so it is drawn once. Only while the browser takes over a page the server drew
  // is it drawn the server's way first (the server can't know): the two must match.
  const remembered = useMemo(() => readViewMode(key, fallback), [key, fallback]);
  const takenOver = useSyncExternalStore(nothingToWatch, () => true, () => false);
  const [chosen, setChosen] = useState<{ key: string; mode: ViewMode } | null>(null);
  const mode = chosen?.key === key ? chosen.mode : takenOver ? remembered : fallback;
  const choose = useCallback((next: ViewMode) => {
    setChosen({ key, mode: next });
    try {
      window.localStorage.setItem(key, next);
    } catch {
      // not remembered (private window); the choice still applies now
    }
  }, [key]);
  return [effectiveViewMode(mode, wide, options.listNeedsWide), choose];
}
