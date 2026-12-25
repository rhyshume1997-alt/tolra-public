/**
 * BOUNDARY (module 7, Shell): the lists kept in this tab's memory (so that going back to a page shows them at once) are forgotten together.
 * Inputs: each kept list's own "empty it" function, handed over once, in the file that keeps the list (`keptList`).
 * Outputs: `forgetKeptLists`: empties every one of them. `sincePersonHere`: for an answer that is kept by itself when it arrives, whether the
 * lists have stayed since it was asked for; one asked for before they were emptied belongs to someone who has left, and is not kept. Nor is one that
 * was on its way while this page's company was being switched, in this tab or in another one: every open tab shares the sign-in, so the answer may be
 * the other company's. This holds for everything kept that way: a list read ahead (lib/read-ahead.ts) and this device's offline copy (offlineSaver).
 * `listsStayed`: the first half alone, for a read that only wants to know whether to ask again.
 * Must not change: a file that keeps a company's records in memory hands its function over here, so signing out or changing person can't
 * miss it. Only the app's frame (components/dashboard-shell.tsx, when the person or the company changes) and the clean-up both signed-in frames
 * share (lib/forget-person.ts, when they close) call forgetKeptLists.
 */
import { companyMayHaveChanged } from "@/lib/access-recheck";
import { currentPageCompany } from "@/lib/page-company";

const emptyEach = new Set<() => void>();

export function keptList(empty: () => void): void {
  emptyEach.add(empty);
}

let emptied = 0;

export function forgetKeptLists(): void {
  emptied += 1;
  for (const empty of emptyEach) empty();
}

/** Call it as a read starts; what it returns says whether the lists were emptied since. */
export function listsStayed(): () => boolean {
  const before = emptied;
  return () => emptied === before;
}

/** This page's company is not being left, here or in another tab. A page that has no company yet has nothing to compare. */
function companyStays(): boolean {
  const company = currentPageCompany();
  return company === null || !companyMayHaveChanged(company);
}

/** Call it as a read starts; what it returns says, once the answer is here, whether that answer may still be kept. */
export function sincePersonHere(): () => boolean {
  const stayed = listsStayed();
  const stayedAtStart = companyStays();
  return () => stayedAtStart && stayed() && companyStays();
}
