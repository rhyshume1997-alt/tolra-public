/**
 * BOUNDARY (shared by the list pages): looking records up by who they are with (a customer or a supplier) and by their date. Pure rules.
 * Inputs: the list's rows, how to read a row's name and date, and what is picked. Outputs: the names to pick from, the rows that match, and the
 * words for "nothing found". Must not change: it only narrows and orders what is shown; it reads and saves nothing.
 */

/** How a list's rows are read: who a record is with, and its date (YYYY-MM-DD; "" or undefined when it has none). Dates are read only when needed. */
export type LookupOf<T> = { name: (row: T) => string; date: (row: T) => string | undefined };

/** What the list is narrowed to: a name (its nameKey) and the dates from and to, both included. "" is no limit. */
export type ListLookup = { name: string; from: string; to: string };
export const NO_LOOKUP: ListLookup = { name: "", from: "", to: "" };

/** One customer (or supplier) whatever the capitals or the spaces at the ends: the same match as the customer lookup (lib/customers findCustomer). */
export const nameKey = (name: unknown): string => String(name ?? "").trim().toLowerCase();

export type NameOption = { key: string; name: string; count: number };

/** One sorter for every name: making one per comparison takes 80 times as long on a list of 400 customers. */
const byName = new Intl.Collator("en-GB", { sensitivity: "base", numeric: true });

/** Every name in the list, A to Z, each with how many of `matching` (what the other filters show) are theirs. */
export function nameOptions<T>(all: readonly T[], matching: readonly T[], of: LookupOf<T>): NameOption[] {
  const found = new Map<string, NameOption>();
  for (const row of all) {
    const name = of.name(row);
    const key = nameKey(name);
    if (key && !found.has(key)) found.set(key, { key, name: name.trim(), count: 0 });
  }
  for (const row of matching) {
    const option = found.get(nameKey(of.name(row)));
    if (option) option.count += 1;
  }
  return [...found.values()].sort((a, b) => byName.compare(a.name, b.name));
}

/** The rows that match; every row (the same array) when nothing is picked. Dates put in the wrong way round mean the same days. */
export function inLookup<T>(rows: T[], { name, from, to }: ListLookup, of: LookupOf<T>): T[] {
  if (!name && !from && !to) return rows;
  const [first, last] = from && to && from > to ? [to, from] : [from, to];
  return rows.filter((row) => {
    if (name && nameKey(of.name(row)) !== name) return false;
    if (!first && !last) return true;
    const date = of.date(row);
    return Boolean(date && (!first || date >= first) && (!last || date <= last));
  });
}

/** Newest date first. Rows of the same day keep the order they came in; a row with no date goes last. */
export function newestFirst<T>(rows: readonly T[], of: LookupOf<T>): T[] {
  const dated = rows.map((row) => ({ row, date: of.date(row) || "" }));
  return dated.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0)).map(({ row }) => row);
}

/** " for this customer and these dates", for the message when nothing is found; "" when nothing is picked. */
export function lookupWords({ name, from, to }: ListLookup, who: string): string {
  const parts = [name ? `this ${who.toLowerCase()}` : "", from || to ? "these dates" : ""].filter(Boolean);
  return parts.length ? ` for ${parts.join(" and ")}` : "";
}
