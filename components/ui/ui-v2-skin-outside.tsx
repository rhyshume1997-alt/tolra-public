"use client";
/**
 * BOUNDARY (module 7, shared UI). Inputs: the current path. Output: UiV2SkinOutside, mounted once in the root layout, puts the premium look
 * (see ui-v2-skin) on the screens that are not inside the dashboard; applyUiV2Skin, the one way the look is put on and taken off.
 * Must not change: this file is part of every page's first download, public pages included, so it imports only React, the path and the token
 * class: never the settings, the database or the rest of the premium kit. app/layout.tsx is the only place that mounts UiV2SkinOutside: a
 * component both layouts mount brings the staff menu's code to the sign-in page. No behaviour, data, permission or route logic.
 */
import { useEffect, useLayoutEffect } from "react";
import { usePathname } from "next/navigation";

import { premiumTokens } from "@/components/ui/premium/tokens";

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
