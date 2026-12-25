/**
 * BOUNDARY (Numbers): the page's read, begun at the tap that opens it or while a refresh is still confirming the person (lib/early-read.ts,
 * lib/confirmed-reads.ts).
 * Inputs: the person, their company and the view they work in. Outputs: `earlyRead` for the menu and the app's opening; `numbersQuestion`, the
 * page's name for exactly that read.
 * Must not change: only for the admin's view, as the page itself: any other view starts nothing. The months are those the page will open with.
 * The London month is part of the question, so rows of last month are never this month's. So is the number of changes to invoices and payments made in
 * this tab (lib/invoices/invoice-cache.ts, noted by the Invoices page; Delivery Notes and Purchase Orders count too): one noted after the read began and before the page is
 * drawn makes the page ask by itself. Nothing is shown or kept here.
 */
import { stoppable } from "@/lib/dashboard/queries";
import { toDateInput } from "@/lib/dates";
import type { PageRead } from "@/lib/early-read";
import { module4Changes } from "@/lib/invoices/invoice-cache";
import { readKeptView } from "@/lib/kept-view";
import { allRead, type NumbersRows } from "@/lib/numbers-figures";
import { loadNumbers } from "@/lib/numbers-read";
import { supabase } from "@/lib/supabase";

export const NUMBERS_PATH = "/numbers";
/** The months the page shows until the person chooses. */
export const USUAL_MONTHS = 6;
export const numbersQuestion = (months: number, now = new Date()) => `${months} months to ${toDateInput(now).slice(0, 7)}, after ${module4Changes()} changes`;

/**
 * More than one page of machine runs is usual for a busy workshop, and the page waits for all of them: the second page is asked for beside the
 * first. For a quiet one that is one small request too many.
 */
const EXPECTED_RUNS = 1_500;

const monthsFor = (owner: string) => readKeptView<number>(owner, "numbers", "months") ?? USUAL_MONTHS;

export function askNumbers(client: NonNullable<typeof supabase>, months: number, signal: AbortSignal) {
  let rows: NumbersRows | null = null;
  const answer = loadNumbers(stoppable(client, signal), months, new Date(), EXPECTED_RUNS).then((read) => { rows = read; return read; });
  /** `inHand`: the rows when every list is in already, for the page's first frame. */
  return { answer, inHand: () => (rows && allRead(rows) ? rows : null) };
}
export type NumbersAsk = ReturnType<typeof askNumbers>;

export const earlyRead: PageRead<NumbersAsk> = {
  question: ({ owner, role }) => (supabase && role === "admin" ? numbersQuestion(monthsFor(owner)) : null),
  ask: ({ owner }, signal) => askNumbers(supabase!, monthsFor(owner), signal),
};
