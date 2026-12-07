/**
 * The "Book from the quote's costing" company switch. OFF by default. No database change: the choice lives in the company's existing
 * organization_settings.hidden_nav list as a positive marker, the same way as lib/costing/costing-switch.ts. Screens read it with
 * useCompanyUiSwitch(BOOK_FROM_COSTING_ON_MARKER) (confirmed settings only; unconfirmed is OFF).
 * Inputs: the company's hidden_nav list. Outputs: whether the switch is on, and the new list. Nothing here writes.
 * Must not change: the marker text (stored in a company's settings once used). Applying proposal p197 does NOT switch anything on.
 * What it gates: capturing the setup and cycle times when "Price this part" adds a quote line, and prefilling the Book job hours from them.
 * Hours already saved on a quote line are always kept across edits and new versions, switch or not.
 */
export const BOOK_FROM_COSTING_ON_MARKER = "book-from-costing:on";

export function bookFromCostingEnabled(hiddenNav?: readonly string[] | null): boolean {
  return Boolean(hiddenNav?.includes(BOOK_FROM_COSTING_ON_MARKER));
}

/** The full hidden_nav list after switching on or off: every other entry kept in order, only the marker added or removed. Never mutates `current`. */
export function nextBookFromCostingHiddenNav(current: readonly string[], on: boolean): string[] {
  const kept = current.filter((entry) => entry !== BOOK_FROM_COSTING_ON_MARKER);
  return on ? [...kept, BOOK_FROM_COSTING_ON_MARKER] : kept;
}

/** Admin only (Settings itself is admin-only): office, workshop, viewer and anything unknown are refused. */
export function canSwitchBookFromCosting(role: string | null | undefined): boolean {
  return role === "admin";
}
