"use client";

/**
 * BOUNDARY (module 2, Weekly hours): the person's own clock on today's sheet: whether they are clocked in, and the buttons.
 * Inputs: what today's records say (or that they are still being read, or could not be), and whether an action is being sent.
 * Outputs: the clock action the person pressed.
 * Must not change: records that have not been read are never shown as "Not clocked in"; clocking in is never held up for longer than
 * CLOCK_CHECK_MS by a slow read, and not at all with no signal (the action is kept on the device: components/time/day-sheet.tsx).
 */
import { useEffect, useState } from "react";
import { Clock, Coffee, LogIn, LogOut } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import type { ClockOp } from "@/lib/offline/outbox";

/** How long Clock in waits for today's records before it can be pressed without them. */
export const CLOCK_CHECK_MS = 4_000;

export function ClockCard({ records, clockedIn, onBreak, since, busy, offline, onClock }: {
  records: "reading" | "read" | "failed"; clockedIn: boolean; onBreak: boolean; since: string; busy: boolean; offline: boolean;
  onClock: (action: ClockOp["action"]) => void;
}) {
  const reading = records === "reading";
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    setWaited(false);
    if (!reading) return;
    const timer = window.setTimeout(() => setWaited(true), CLOCK_CHECK_MS);
    return () => window.clearTimeout(timer);
  }, [reading]);
  const checking = reading && !waited && !offline;
  const state = clockedIn ? `Clocked in since ${since}${onBreak ? " · on a break" : ""}`
    : records === "read" ? "Not clocked in"
    : records === "failed" ? "Couldn't check whether you are clocked in"
    : "Checking whether you are clocked in…";
  return (
    <Card>
      <CardContent className="flex flex-wrap items-center gap-3 pt-6">
        <Clock className="size-5 text-brand-accent" />
        <span className="font-medium" data-testid="clock-state">{state}</span>
        <div className="ml-auto flex flex-wrap gap-2">
          {clockedIn ? (
            <>
              {onBreak
                ? <Button variant="outline" disabled={busy} onClick={() => onClock("break_end")}><Coffee className="size-4" /> End break</Button>
                : <Button variant="outline" disabled={busy} onClick={() => onClock("break_start")}><Coffee className="size-4" /> Start break</Button>}
              <Button disabled={busy} onClick={() => onClock("out")} data-testid="clock-out"><LogOut className="size-4" /> Clock out</Button>
            </>
          ) : <Button disabled={busy || checking} onClick={() => onClock("in")} data-testid="clock-in"><LogIn className="size-4" /> Clock in</Button>}
        </div>
      </CardContent>
    </Card>
  );
}
