"use client";

/**
 * BOUNDARY (module 7, Shell): holds the company's brand for the shell once the server has read it.
 * Inputs: the brand on its way from app/(dashboard)/layout.tsx (a promise that answers undefined when there is none), or nothing.
 * Outputs: whether the shell may be drawn: true when the brand has arrived (and is held, lib/company.ts primeShellBrand), when there is none, or
 * when its time is up. Must not change: an answer that comes after its time is up is not used (the browser has read the company itself by then), so
 * the brand on the screen never changes under the person; only the first one of a page load counts, never one from a later refresh.
 */
import { useEffect, useState } from "react";

import type { ShellBrand } from "@/lib/brand-pending";
import { primeShellBrand } from "@/lib/company";

/** The server gives up after a second as well. This is for an answer that was cut off on the way. */
export const BRAND_WAIT_MS = 1_500;

export function useBrandKnown(company: Promise<ShellBrand | undefined> | undefined): boolean {
  const [coming] = useState(company);
  const [known, setKnown] = useState(!coming);
  useEffect(() => {
    if (!coming) return;
    let waiting = true;
    const timer = setTimeout(() => settle(), BRAND_WAIT_MS);
    function settle(brand?: ShellBrand) {
      if (!waiting) return;
      waiting = false;
      clearTimeout(timer);
      if (brand) primeShellBrand(brand);
      setKnown(true);
    }
    coming.then(settle, () => settle());
    return () => { waiting = false; clearTimeout(timer); };
  }, [coming]);
  return known;
}
