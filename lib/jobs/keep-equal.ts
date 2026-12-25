/**
 * BOUNDARY (module 2, Jobs): for a list that is read again every minute. Input: the rows just read. Output: a state update that keeps the
 * rows already held when they are the same, so nothing that depends on them is drawn or read again.
 * Must not change: any difference, in any field or in the order, takes the new rows. Plain data only (it compares the JSON text).
 */
export const keepEqual = <T>(next: T) => (current: T): T => (JSON.stringify(current) === JSON.stringify(next) ? current : next);
