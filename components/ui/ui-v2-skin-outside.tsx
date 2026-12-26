"use client";

// The root layout needs only the path and tokens. Keep dashboard settings and their data clients out of public pages.
import { useEffect, useLayoutEffect } from "react";
import { usePathname } from "next/navigation";

import { premiumTokens } from "@/components/ui/premium";

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

/** Adds or removes exactly the skin's own class names and attribute on a root element; returns whether it is now on. Pure DOM, unit-tested. */
export function applyUiV2Skin(root: Element, on: boolean): boolean {
  const classes = premiumTokens.split(" ").filter(Boolean);
  if (on) { root.classList.add(...classes); root.setAttribute("data-ui-v2", "on"); }
  else { root.classList.remove(...classes); root.removeAttribute("data-ui-v2"); }
  return on;
}

/** Screens outside the dashboard layout (no company switch exists there, so they are simply always on): staff company pick, view pick, MFA, platform owner, customer portal. The public home page and sign-in carry their own marketing look (components/marketing). */
export const UI_V2_OUTSIDE_PREFIXES: readonly string[] = ["/choose-company", "/select-role", "/mfa", "/platform", "/portal"];

export function uiV2OutsideRoute(pathname: string | null): boolean {
  if (!pathname) return false;
  return UI_V2_OUTSIDE_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

/** Mounted once in the root layout: puts the same premium look on the screens above. Reads no settings and needs no sign-in. Renders nothing. */
export function UiV2SkinOutside() {
  const on = uiV2OutsideRoute(usePathname());
  useIsomorphicLayoutEffect(() => {
    if (!on) return;
    applyUiV2Skin(document.documentElement, true);
    return () => { applyUiV2Skin(document.documentElement, false); };
  }, [on]);
  return null;
}
