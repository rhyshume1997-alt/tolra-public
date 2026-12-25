/**
 * BOUNDARY (module 4, Invoices; also used by module 3, Quotes): how a list is shown while only its newest rows are in.
 * Inputs: none. Outputs: `UNCOUNTED`: what the Show buttons say in place of their numbers (components/phase-filter.tsx prints what it is given);
 * `PART_ROWS`: how many of those rows are drawn.
 * Must not change: never a figure, so a part of a list is never passed off as everything; no fewer rows than fill a phone's or a computer's screen.
 */
import type { Phase } from "@/lib/archive";

export const UNCOUNTED = { open: "\u2026", done: "\u2026", archived: "\u2026" } as unknown as Record<Phase, number>;
export const PART_ROWS = 10;
