/**
 * BOUNDARY (module 2, Machine Schedule): whether a fresh read brought anything new, so that a refresh with no news draws and moves nothing.
 * Inputs: the rows on the page and the rows just read. Outputs: the rows on the page when nothing differs, else the new ones.
 * Must not change: any difference at all, in any field or in the order, gives the new rows. No server request, no saved record.
 */
const sameValue = (a: unknown, b: unknown): boolean => Object.is(a, b) || (typeof a === "object" && typeof b === "object" && JSON.stringify(a) === JSON.stringify(b));

function sameRow(a: object, b: object): boolean {
  if (a === b) return true;
  const keys = Object.keys(a) as (keyof typeof a)[];
  return keys.length === Object.keys(b).length && keys.every((key) => key in b && sameValue(a[key], b[key]));
}

/** `shown` itself when `read` says exactly the same, else `read`. */
export function keepRows<T extends object>(shown: T[], read: T[]): T[] {
  return shown.length === read.length && shown.every((row, i) => sameRow(row, read[i])) ? shown : read;
}

/** The same for one record (the people's names by id). */
export const keepRecord = <T extends object>(shown: T, read: T): T => (sameRow(shown, read) ? shown : read);
