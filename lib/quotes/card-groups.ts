/**
 * BOUNDARY (module 3, Quotes): which quotes get a card when a long list is drawn a part at a time. Pure: it reads and saves nothing.
 * Inputs: the filtered quotes in the order they are listed (newest first), the order of the statuses, and how many cards may be drawn.
 * Outputs: the status groups that have a card to draw, in that order, each with its cards and with how many of the quotes it has in all.
 * Must not change: the cards are the first `limit` when reading down the page (the first group, then the next), a group keeps the order it
 * was given, and `total` counts every filtered quote of that status, however few are drawn. Ticks, exports and totals never go through here.
 */
export type CardGroup<S extends string, T> = {
  status: S;
  /** Every filtered quote of this status, drawn or not. */
  total: number;
  /** The ones to draw. */
  items: T[];
};

export function cardGroups<S extends string, T extends { status: S }>(quotes: readonly T[], order: readonly S[], limit: number): CardGroup<S, T>[] {
  const groups: CardGroup<S, T>[] = [];
  let left = Math.max(0, limit);
  for (const status of order) {
    const all = quotes.filter((quote) => quote.status === status);
    const items = all.slice(0, left);
    left -= items.length;
    if (items.length) groups.push({ status, total: all.length, items });
  }
  return groups;
}
