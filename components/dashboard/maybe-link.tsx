"use client";

/**
 * BOUNDARY (module 7, Dashboard): a card that opens a page when that page opens for this person, otherwise the same content without a link.
 * Inputs: where it goes and whether it may. Outputs: the link or a plain box.
 * Must not change: never a link to a page this person can't open; the page is got ready on a tap, not because the card is on screen
 * (components/ui/ready-link).
 */
import { ReadyLink } from "@/components/ui/ready-link";

export function MaybeLink({ href, allowed, children, className }: { href: string; allowed: boolean; children: React.ReactNode; className?: string }) {
  return allowed ? <ReadyLink href={href} className={className}>{children}</ReadyLink> : <div className={className}>{children}</div>;
}
