/**
 * BOUNDARY (module 2, Job Board): what the Customer and Due date boxes look at on a job, and what to say about jobs they leave out. Pure rules.
 * Inputs: the board's jobs, the jobs its other filters show, and what is picked (lib/list-lookup). Outputs: `jobLookupOf` for lib/list-lookup, `pickedJobLookup` (what counts as picked), and
 * the counts the board says in words.
 * Must not change:
 * - the due date is the one shown on the job (lib/jobs/row-to-job: the date required, else the due date), as a UK calendar day;
 * - a job is found under the customer name written on the job itself, whatever the capitals or the spaces at the ends. A job keeps that name if
 *   the customer is given another one later, so both names are offered;
 * - a job with no due date is on no day: it is left out while a date is picked, and the board says how many were;
 * - a year before 1900 is one still being typed (0002, 0020, 0202, then 2026): that date isn't picked yet, so no job is hidden and no tick is lost
 *   (a day or month being retyped gives real dates in between: use-listed-ticks keeps the ticks until the date has settled);
 * - nothing here saves or reads any record, or changes the board's order.
 */
import { calendarDate } from "@/lib/dates";
import type { WorkshopJob } from "@/lib/jobs/row-to-job";
import { type ListLookup, type LookupOf, inLookup } from "@/lib/list-lookup";

export const jobLookupOf: LookupOf<Pick<WorkshopJob, "customer" | "due_date">> = { name: (job) => job.customer, date: (job) => calendarDate(job.due_date) };

const typedYet = (date: string) => (date && Number(date.slice(0, 4)) < 1900 ? "" : date);

/** What is picked, without a date whose year is still being typed. The boxes keep showing what was typed. */
export function pickedJobLookup(lookup: ListLookup): ListLookup {
  return { ...lookup, from: typedYet(lookup.from), to: typedYet(lookup.to) };
}

/** With a date picked: how many jobs would be listed if they had a due date. 0 when no date is picked. */
export function undatedLeftOut(matching: WorkshopJob[], lookup: ListLookup): number {
  if (!lookup.from && !lookup.to) return 0;
  return inLookup(matching, { name: lookup.name, from: "", to: "" }, jobLookupOf).filter((job) => !jobLookupOf.date(job)).length;
}
