"use client";

/**
 * BOUNDARY (module 2, Job Board): finding jobs by customer and by due date (components/list-lookup, as on the other lists), and what the board says
 * when that leaves jobs out. The same for the List, Table and Cards.
 * Inputs: every job, the jobs the board's other filters show, how many are listed, what is in the boxes, and whether the jobs have loaded.
 * Outputs: what is in the boxes as typed (lib/jobs/job-lookup pickedJobLookup says what counts), `onDateLeft` when a date box is left, and `onShowAll` to set the board's other filters back to every job (the customer and dates stay picked).
 * Must not change: it only narrows what is shown; it reads and saves nothing, and it replaces none of the board's own filters.
 */
import { ListLookupBar } from "@/components/list-lookup";
import { Button } from "@/components/ui/button";
import { jobLookupOf, pickedJobLookup, undatedLeftOut } from "@/lib/jobs/job-lookup";
import type { WorkshopJob } from "@/lib/jobs/row-to-job";
import { type ListLookup, inLookup, lookupWords } from "@/lib/list-lookup";

const jobsText = (count: number) => (count === 1 ? "1 job" : `${count} jobs`);

export function JobLookup({ jobs, matching, shown, ready, value, onChange, onDateLeft, onShowAll }: {
  jobs: WorkshopJob[]; matching: WorkshopJob[]; shown: number; ready: boolean; value: ListLookup; onChange: (lookup: ListLookup) => void; onDateLeft: () => void; onShowAll: () => void;
}) {
  const picked = pickedJobLookup(value);
  const words = lookupWords(picked, "customer");
  const undated = ready ? undatedLeftOut(matching, picked) : 0;
  const nothing = ready && Boolean(words) && shown === 0;
  const elsewhere = nothing ? inLookup(jobs, picked, jobLookupOf).length : 0;
  return (
    <div data-testid="job-lookup" className="min-w-0 space-y-2" onBlur={(event) => { if (event.target instanceof HTMLInputElement) onDateLeft(); }}>
      <ListLookupBar who="Customer" dateLabel="Due date" all={jobs} matching={matching} of={jobLookupOf} value={value} onChange={onChange} />
      {nothing ? (
        <div data-testid="job-lookup-nothing" className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-slate-600 dark:text-slate-300">
          <p>{elsewhere ? `No jobs${words} in what Show and the other filters are set to. ${jobsText(elsewhere)} elsewhere on the board.` : `No jobs${words} on the board. Press Clear to see every job again.`}</p>
          {elsewhere ? <Button variant="outline" size="sm" onClick={onShowAll}>Show all</Button> : null}
        </div>
      ) : null}
      {undated ? <p data-testid="job-lookup-undated" className="text-sm text-slate-600 dark:text-slate-300">{`${jobsText(undated)} with no due date ${undated === 1 ? "isn't" : "aren't"} shown while dates are picked.`}</p> : null}
    </div>
  );
}
