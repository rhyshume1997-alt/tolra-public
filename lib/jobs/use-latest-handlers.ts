"use client";

/**
 * BOUNDARY (module 2, Jobs): press handlers for rows that are not drawn again on every change of the page.
 * Input: the page's handlers as they are in this draw. Output: one object that never changes and always runs the newest of them.
 * Must not change: a press never runs a handler from an earlier draw, so what it checks (saving, who is on a machine, what is picked) is what
 * the page holds now. For presses only, never called while drawing.
 */
import { useLayoutEffect, useRef, useState } from "react";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Handlers = Record<string, (...args: any[]) => void>;

export function useLatestHandlers<T extends Handlers>(handlers: T): T {
  const latest = useRef(handlers);
  useLayoutEffect(() => { latest.current = handlers; });
  const [stable] = useState(() => Object.fromEntries(Object.keys(handlers).map((name) => [name, (...args: unknown[]) => latest.current[name](...args)])) as T);
  return stable;
}
