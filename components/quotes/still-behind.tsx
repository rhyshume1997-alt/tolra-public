"use client";

/**
 * BOUNDARY (module 3, Quotes / RFQ): the list behind an open form. Typing in the form redraws the page it belongs to; the list isn't drawn again for it.
 * Opening the form doesn't draw it either, and closing takes the form off the screen first and draws the list straight after (useDeferredValue). The same while a kept list can only be looked at (inert): becoming usable again doesn't wait for it to be drawn.
 * Inputs: whether the form is open over the list (or the list is inert), everything about the list that may change meanwhile, and the list. Output: the list.
 * Must not change: it holds the list still only while the form covers it or it is inert (nothing in the list can be used then), and never when one of `watch`
 * has changed; closing the form always draws it again. So `watch` names everything the list shows, and whatever opening the form may change in it.
 */
import { memo, type ReactNode, useDeferredValue } from "react";

type Props = { covered: boolean; watch: readonly unknown[]; children: ReactNode };

const Held = memo(
  function Held({ children }: Props) { return children; },
  (before, now) => now.covered && before.watch.length === now.watch.length && before.watch.every((value, i) => Object.is(value, now.watch[i])),
);

export function StillBehind({ covered, watch, children }: Props) {
  const wasCovered = useDeferredValue(covered);
  return <Held covered={covered || wasCovered} watch={watch}>{children}</Held>;
}
