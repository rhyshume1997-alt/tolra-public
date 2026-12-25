/**
 * BOUNDARY (module 7, Shell): the lists kept in this tab's memory (so that going back to a page shows them at once) are forgotten together.
 * Inputs: each kept list's own "empty it" function, handed over once, in the file that keeps the list (`keptList`).
 * Outputs: `forgetKeptLists`: empties every one of them. `sincePersonHere`: for an answer that is kept by itself when it arrives, whether the
 * lists have stayed since it was asked for; one asked for before they were emptied belongs to someone who has left, and is not kept.
 * Must not change: a file that keeps a company's records in memory hands its function over here, so signing out or changing person can't
 * miss it. Only the app's frame (components/dashboard-shell.tsx, when the person or the company changes) and the clean-up both signed-in frames
 * share (lib/forget-person.ts, when they close) call forgetKeptLists.
 */
const emptyEach = new Set<() => void>();

export function keptList(empty: () => void): void {
  emptyEach.add(empty);
}

let emptied = 0;

export function forgetKeptLists(): void {
  emptied += 1;
  for (const empty of emptyEach) empty();
}

/** Call it as a read starts; what it returns says, once the answer is here, whether that answer may still be kept. */
export function sincePersonHere(): () => boolean {
  const before = emptied;
  return () => emptied === before;
}
