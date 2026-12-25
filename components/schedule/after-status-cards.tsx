"use client";

/**
 * BOUNDARY (module 2, Machine Schedule): the timeline and the two tables under the machine status cards, drawn a step after the cards on a phone.
 * Inputs: whether this is the first look at a page opened by a tap on a link (lib/early-read openedByTap; no longer once the page loads itself again),
 * how many machines the timeline has, and how those parts are drawn.
 * Outputs: on a phone, for that first look, first an empty space about as tall as the timeline, then the parts; everywhere else the parts at once.
 * Must not change:
 * - it only draws: the parts always follow, whatever is being read, and once drawn they stay;
 * - Back, a refresh and a link to /schedule#machines draw everything at once: the page needs its height, and that card, to go to the right place;
 * - a computer draws everything at once: the timeline is on its first screen;
 * - it stays inside the page's ListUntilFresh, like everything made from the rows. When the timeline is drawn it says which window it
 *   shows, and the opening's live use waits for that (lib/schedule-refresh.ts), so nothing here may keep it from being drawn.
 */
import { type ReactNode, useDeferredValue } from "react";

import { useIsPhone } from "@/lib/view-mode";

/** About how tall the timeline is on a phone (components/machine-gantt.tsx): its heading, days and colours, and each machine's row. */
const TIMELINE_PX = 380;
const MACHINE_ROW_PX = 49;

export function AfterStatusCards({ tapped, machines, children }: { tapped: boolean; machines: number; children: () => ReactNode }) {
  const phone = useIsPhone();
  const drawn = useDeferredValue(true, !(tapped && phone));
  return drawn ? children() : <div aria-hidden data-testid="schedule-space" style={{ minHeight: TIMELINE_PX + machines * MACHINE_ROW_PX }} />;
}
