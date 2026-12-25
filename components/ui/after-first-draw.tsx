"use client";

/**
 * BOUNDARY (module 7, Shared UI): parts of a page that show nothing until they are used (closed dialogs), mounted straight after the page's first draw.
 * Inputs: those parts; `wait`: the page is still busy with something the person is waiting for (its list), so not yet. Outputs: nothing on the first draw,
 * the parts from the next one, which gives way to a press or a key (startTransition). Once there they stay, whatever `wait` says.
 * Must not change: only for parts that show nothing and take no room while closed; one that is asked for before then opens as soon as it is mounted.
 */
import { startTransition, useEffect, useState, type ReactNode } from "react";

export function AfterFirstDraw({ wait = false, children }: { wait?: boolean; children: ReactNode }) {
  const [drawn, setDrawn] = useState(false);
  useEffect(() => { if (!wait) startTransition(() => setDrawn(true)); }, [wait]);
  return drawn ? <>{children}</> : null;
}
