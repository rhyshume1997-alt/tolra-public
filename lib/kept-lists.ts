/**
 * BOUNDARY (module 7, Shell): the lists kept in this tab's memory (so that going back to a page shows them at once) are forgotten together.
 * Inputs: each kept list's own "empty it" function, handed over once, in the file that keeps the list (`keptList`).
 * Outputs: `forgetKeptLists`: empties every one of them.
 * Must not change: a file that keeps a company's records in memory hands its function over here, so signing out or changing person can't
 * miss it. Only the app's frame calls forgetKeptLists (components/dashboard-shell.tsx).
 */
const emptyEach = new Set<() => void>();

export function keptList(empty: () => void): void {
  emptyEach.add(empty);
}

export function forgetKeptLists(): void {
  for (const empty of emptyEach) empty();
}
