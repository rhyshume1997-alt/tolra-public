"use client";

/**
 * BOUNDARY (module 7, Shared UI): a next/link for tiles, cards and buttons that lead to another page of the app. Same props as next/link.
 * Inputs: a link's props. Outputs: the same link, with its page got ready when the mouse, the keyboard or a finger is on it (lib/ready-pages),
 * its list read started by the press (lib/early-read), and the page named in the top bar as soon as it is tapped (lib/nav-pending). A plain link to a list opens it with its usual choices (lib/kept-view).
 * Must not change: nothing is fetched because a link is on the screen (each one costs the server a sign-in check), only because the person is on
 * it (a touch screen says "mouse over" only as part of the tap itself, so there it is the finger that counts); a tap that opens a new tab, or that the page handles itself (preventDefault), shows nothing on its way; Settings is a full page load
 * (lib/full-document-load).
 */
import type { ComponentProps, FocusEvent, MouseEvent, PointerEvent } from "react";
import Link from "next/link";

import { cancelEarlyRead, startEarlyRead, warmEarlyRead } from "@/lib/early-read";
import { needsFullDocumentLoad } from "@/lib/full-document-load";
import { startListAfresh } from "@/lib/kept-view";
import { startNavigation, staysHere } from "@/lib/nav-pending";
import { warmPage } from "@/lib/ready-pages";

export type ReadyLinkProps = Omit<ComponentProps<typeof Link>, "prefetch">;

/** next/link's own props, which are not attributes of an <a>. */
const NEXT_LINK_ONLY = ["as", "replace", "scroll", "shallow", "passHref", "legacyBehavior", "locale", "onNavigate"];

const noMouse = () => typeof window.matchMedia === "function" && window.matchMedia("(hover: none)").matches;

export function ReadyLink({ onMouseEnter, onFocus, onPointerDown, onPointerCancel, onClick, ...props }: ReadyLinkProps) {
  const { href, target } = props;
  const page = typeof href === "string" ? href : null;
  const fullLoad = page !== null && needsFullDocumentLoad(page);
  const warm = () => { if (page !== null && !fullLoad) { warmPage(page); warmEarlyRead(page); } };
  /** A tap that opens this page here, not in another tab. */
  const opensHere = (event: MouseEvent<HTMLAnchorElement> | PointerEvent<HTMLAnchorElement>) => page !== null && !fullLoad && !event.defaultPrevented && !staysHere(event) && (!target || target === "_self");
  const events = {
    onMouseEnter: (event: MouseEvent<HTMLAnchorElement>) => { onMouseEnter?.(event); if (!noMouse()) warm(); },
    onFocus: (event: FocusEvent<HTMLAnchorElement>) => { onFocus?.(event); warm(); },
    onPointerDown: (event: PointerEvent<HTMLAnchorElement>) => { onPointerDown?.(event); if (event.isPrimary !== false) { if (opensHere(event)) startEarlyRead(page!); warm(); } },
    onPointerCancel: (event: PointerEvent<HTMLAnchorElement>) => { onPointerCancel?.(event); cancelEarlyRead(); },
    onClick: (event: MouseEvent<HTMLAnchorElement>) => {
      onClick?.(event);
      if (opensHere(event)) startEarlyRead(page!);
      else cancelEarlyRead();
      if (page !== null && !event.defaultPrevented && !staysHere(event) && (!target || target === "_self")) {
        startListAfresh(page);
        startNavigation(page);
      }
    },
  };
  if (fullLoad) {
    const anchor: Record<string, unknown> = { ...props };
    for (const name of NEXT_LINK_ONLY) delete anchor[name];
    return <a {...anchor} href={page} {...events} />;
  }
  return <Link {...props} prefetch={false} {...events} />;
}
