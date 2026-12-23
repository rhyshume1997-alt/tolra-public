/**
 * BOUNDARY (module 3, Quotes / RFQ / Sales Orders): whether the list page that asks is still open.
 * Inputs: none. Output: a ref, true from the first render until the page closes, for readNewest (lib/quotes/sales-cache.ts).
 * Must not change: it says nothing about loading or saving, only that there is still a page to show the rows on.
 */
import { useEffect, useRef } from "react";

export function usePageOpen(): { readonly current: boolean } {
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => { open.current = false; };
  }, []);
  return open;
}
