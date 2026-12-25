/**
 * BOUNDARY (module 7, Shared UI): marks <body> while the backdrop of a shared Dialog or Sheet covers the page (components/ui/dialog.tsx, sheet.tsx).
 * Inputs: a mounted backdrop. Output: `data-page-covered` on <body> for as long as at least one is mounted; app/globals.css reads it.
 * Why: Radix also switches taps off on <body>. Every element inherits that, so the browser worked out the style of the entire page again each time the
 * menu or a dialog opened or closed (300 to 700 ms on a phone with a long list), before it could draw the answer to the tap. The backdrop already takes every
 * tap that misses the dialog, so with the mark the page's own style is left alone.
 * Must not change: only for a backdrop that fills the screen and takes taps itself; menus and pickers have none and keep Radix's way. The mark is
 * taken off after Radix has put <body> back, never before.
 */
import { useLayoutEffect } from "react";

export const PAGE_COVERED = "data-page-covered";

let backdrops = 0;

export function usePageCovered(): void {
  useLayoutEffect(() => {
    backdrops += 1;
    document.body.setAttribute(PAGE_COVERED, "");
    return () => {
      backdrops -= 1;
      // Radix puts <body> back in an effect that can run after the next frame, so this waits two.
      requestAnimationFrame(() => requestAnimationFrame(() => { if (backdrops === 0) document.body.removeAttribute(PAGE_COVERED); }));
    };
  }, []);
}
