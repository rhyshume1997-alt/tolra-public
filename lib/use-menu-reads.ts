"use client";

/**
 * BOUNDARY (module 7, Shell): what the menu tells the early reads (lib/early-read.ts) and the reading ahead (lib/read-ahead.ts).
 * Inputs: the signed-in profile and the view worked in, the pages in this person's menu, the open page, whether this is the phone menu just opened.
 * Outputs: `useMenuReads` (who is signed in; the lists read ahead while the Dashboard is on the screen or once the phone menu has been drawn, as far as
 * lib/read-ahead.ts allows) and `earlyReadPress`: the press handlers' part for one link.
 * Must not change: nothing is read ahead for a page that is not in this person's menu, and nothing at all before the signed-in person is known.
 */
import { useEffect, useRef } from "react";

import { cancelEarlyRead, earlyReadsFor, startEarlyRead, warmEarlyRead } from "@/lib/early-read";
import { viewOwner } from "@/lib/kept-view";
import { LIKELIEST, readAhead } from "@/lib/read-ahead";
import type { UserProfile, UserRole } from "@/types";

export function useMenuReads({ profile, role, menu, pathname, opened, openedAfter, likely }: {
  profile: Pick<UserProfile, "id" | "organization_id"> | null; role: UserRole | null | undefined; menu: string[]; pathname: string;
  /** The phone menu, just opened by a tap; `openedAfter`: how long it takes to slide in; `likely`: the pages it gets ready, the ones used last first. */
  opened: boolean; openedAfter: number; likely: () => string[];
}): void {
  const owner = viewOwner(profile);
  const orgId = profile?.organization_id ?? null;
  const userId = profile?.id ?? null;
  useEffect(() => {
    if (owner && orgId && userId) earlyReadsFor({ owner, orgId, userId, role: role ?? null });
  }, [owner, orgId, userId, role]);

  // The menu as text: the same pages are the same menu, however often it is drawn.
  const pages = menu.join(" ");
  const next = useRef(likely);
  useEffect(() => { next.current = likely; });
  const onDashboard = pathname === "/dashboard";
  useEffect(() => {
    if (!owner || !pages) return;
    const menuPages = pages.split(" ");
    if (!opened) {
      if (onDashboard) readAhead(menuPages, "idle");
      return;
    }
    readAhead(menuPages, { opened: { next: next.current(), after: openedAfter } });
    // The likeliest first here too: a tap on one of them then finds its code.
    const first = LIKELIEST.filter((page) => menuPages.includes(page));
    const drawn = setTimeout(() => [...first, ...menuPages.filter((page) => !first.includes(page))].forEach(warmEarlyRead), openedAfter);
    return () => clearTimeout(drawn);
  }, [owner, pages, opened, openedAfter, onDashboard]);
}

/** A link that opens `href` was pressed, let go without a tap, or tapped (lib/early-read). */
export const earlyReadPress = { down: startEarlyRead, cancel: cancelEarlyRead, tap: startEarlyRead };
