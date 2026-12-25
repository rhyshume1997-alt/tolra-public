# How the database copes as history grows

Made-up data only, on the local test database. Nothing in this file has been applied anywhere. Measured 24 Dec 2026.

## The short answer
- **A small database is fast.** With two made-up companies and 2,640 jobs, the lists tested here take 1 to 5 ms and the slowest dashboard function 8 ms. No database change is needed for speed at that size.
- **One habit gets worse as Tolra gains companies, and the app can fix it without touching the database.** Many lists are asked for in id order. To answer that, the database walks through every company's records and throws away the ones it may not show. Nobody sees another company's records, but a small company waits for its big neighbours. Asking "newest first, then id" stops it: about 100 ms becomes about 1 ms.
- **With many people at work at once that order matters most.** `tests/perf/concurrency.mjs` compares the two.
- **Company separation held in every test:** 17,241 answers and 2.36 million rows checked under load, none from another company.

## What was measured
- 112,650 jobs in 23 companies: one with 100,000 jobs, quotes and invoices, two medium ones (1,500 and 1,140 jobs) and 20 small ones (about 500 each).
- Each list was replayed page by page (1,000 rows a page, at most 20,000), signed in as that company's admin, with the plan the database settles on when the same question is asked again and again. This matters: the first five answers on a connection can use a good plan and the later ones a bad one, so a single try looks better than real life.
- The small database was a separate temporary one holding only the two medium companies. It has been deleted.
- Times are database time, the best of three, on a busy shared computer. They leave out the network and drawing the page. "Pages" are 8 kB blocks and do not depend on how busy the computer was.

## Where the time goes

**1. Security checks are not the problem.** Every read rule asks "which company, which role, which sections?" once for each question, not once for each row. That costs about 0.8 ms a question, and checking the session about 0.2 ms.

**2. Walking everyone's records to keep id order.** Database time for the complete list, milliseconds:

| List | Company | Now (by id) | Newest first | Pages read |
|---|---|---:|---:|---|
| Jobs not finished | 500 jobs | 99 | 0.4 | 113,239 to 168 |
| Jobs not finished | 1,500 jobs | 127 | 0.7 | 113,239 to 407 |
| Jobs not finished | 100,000 jobs | 193 | 28 | 214,389 to 62,562 |
| Invoices not paid | 1,500 jobs | 120 | 1.5 | 112,258 to 252 |
| Open and draft quotes | 1,500 jobs | 104 | 2.1 | 114,826 to 243 |
| Jobs finished in 90 days | 100,000 jobs | 450 | 46 | 450,322 to 75,616 |
| Customer names on jobs | 1,500 jobs | 115 | 4.5 | 188,475 to 645 |
| Inspections, 90 days (by inspection date) | 1,500 jobs | 71 | 0.9 | 111,286 to 71 |

As a rule of thumb, each such list costs every company about 1 ms more for each 1,000 jobs held by all companies together. The figures don't change: the same rows arrive, in another order, and `id` still settles ties so pages can't overlap or skip.

The database sometimes picks the good plan by itself and later goes back to the bad one. Newest first removes the choice.

**3. No index for "still being worked on".** Unfinished, unpaid and declined records are a tiny part of the history, but nothing marks them out. The worst is "quote lines the customer declined": it reads all 228,869 quote lines of all companies (125 ms) to find none, each time a quotes list opens. No order fixes this one; only an index does.

**4. Reading far more than the page needs.** See the list for the page teams below.

## Pages that read complete history when they need a part (for the page teams)

**Can be done with the present database, no figure changes**

| Where | The read now | Ask instead | Why the answer is the same |
|---|---|---|---|
| Dashboard attention list, `lib/attention-load.ts` (delivery notes) | status awaiting, despatched, delivered or signed: every note ever sent, signed ones included | the same, plus `.or("invoice_id.is.null,status.eq.awaiting")`, ordered `delivery_date` descending then `id` | Its two rules use only awaiting notes and notes with no invoice. 1,500-job company: 897 rows to 20, 41 to 0.7 ms. 100,000-job company: 60,000 rows to 3, 206 to 15 ms |
| Job board, `lib/jobs/board-data.ts` `loadRunFacts` | all `machine_runs`, each checked against its job (`jobs!inner(finished_at)`) | start from the jobs: `jobs` select `id, machine_runs(id, machine_id, started_at, ended_at, end_reason, ended_by)` where `finished_at` is null, then flatten back to runs and sort by run id | Same runs of the same unfinished jobs. 136 to 40 ms at 100,000 jobs, 27 to 1.2 ms at 1,500 |
| `lib/attention-load.ts` (quotes, invoices), `lib/dashboard/active-jobs.ts`, `lib/dashboard/dashboard-reads.ts` (paid, issued, finished jobs), `lib/use-numbers-view.ts` (invoices), `lib/dashboard-tile-figures.ts`, `lib/reports/load-reports.ts` (open jobs), `lib/reports/revenue/load-revenue.ts` (quotes), `lib/customers.ts` (names) | `.order("id")` on jobs, quotes or invoices | `.order("created_at", { ascending: false }).order("id")` | Same rows; the code adds them up or sorts them itself. Check any place that shows them in arrival order |
| `lib/dashboard/dashboard-reads.ts` (inspections) | `.order("id")` on `job_inspections` | `.order("inspected_at", { ascending: false }).order("id")` | As above |
| `lib/customers.ts` (names on delivery notes) | `.order("id")` on `delivery_notes` | `.order("delivery_date", { ascending: false }).order("id")` | As above |

The first two, and unpaid invoices newest first, were also asked through the real API in three companies, old way and new way: the same records and values each time. The other lists were compared by number of rows only. Fields inside the runs arrive in another order, which matters only to code that compares rows as text.

Payments, machine runs and purchase orders are already answered well in id order: leave them.

**The 20,000-row stop.** A complete read gives up at 20,000 rows. The attention list then shows "couldn't load" for good, not only when something is wrong. For delivery notes that happens to a company with 20,000 notes; the first row above removes it. Open and draft quotes would need 20,000 at once, which only the made-up company has.

**Can't read less without a decision or a database change**

| Page | Reads | Why it stays |
|---|---|---|
| Quotes, Invoices, Delivery Notes, Job Board, Schedule | up to the newest 20,000 records | Search, filters, totals and export work over the list in the browser. Schedule's own job picker offers every job. A shorter list would change what people can find, so it is a product decision: load the current records, then history when asked |
| Customers | customer names on seven kinds of document, on each visit | It needs names in use, not records, but only the database can remove duplicates. A function was tried: 459 ms for 100,000 jobs in one 377 kB answer, 13 ms for 1,500 jobs, same names. Not proposed yet, because the page also reports which kind of document couldn't be read |
| Quotes and Quotes tile | all declined quote lines | Needs the index in proposal 01 |

## Database proposals (none applied)
Files in `docs/performance/proposed-sql/`, each with its reason, its measurements and how to undo it. Each file's own text was run and undone locally inside a transaction that was then cancelled (with plain `create index`, since the no-blocking kind can't run in a transaction).

| File | What it helps | Disk at 112,650 jobs | When it is worth it |
|---|---|---|---|
| `01-current-work-indexes.sql` | Unfinished jobs, unpaid invoices, RFQs to quote, declined quote lines | 0.45 MB | First, once all companies together pass about 20,000 jobs. The declined-lines index matters most: no app change replaces it |
| `02-linked-record-indexes.sql` | An invoice's or delivery note's job, a job's quote | 7.7 MB | When one company passes about 20,000 records |
| `03-date-window-indexes.sql` | Inspections by date, invoices by date and by payment date | 3.4 MB | Only when one company has about 50,000. Small gain after newest first |
| `04-open-quotes-tile.sql` | The Open quotes tile (460 to 53 ms at 100,000 quotes) | none | Any time a release is being made anyway |

The "when" column is a judgement from these measurements, not something tested on live data.

**With all of them in place** (100,000-job company, complete lists asked for as now): jobs on the floor 166 to 6 ms, unpaid invoices 359 to 30, inspections 265 to 19, one month's invoices 146 to 8, Open quotes tile 448 to 58.

**Cost of writing.** All twelve indexes first considered, together: a new job 0.28 to 0.31 ms, a new invoice 0.22 to 0.32 ms, a job changing stage with every rule and history entry 0.51 to 0.42 ms. The last one is noise, so read all three as "about 0.1 ms at most".

**Tried and dropped**
- An index on finished date for jobs: 45 to 37 ms once the page asks newest first.
- An index for open and draft quotes: halves the time at 100,000 quotes only because the made-up company has 20,000 unanswered quotes.
- An index on company and id for each big table (20 MB): fixes small companies, but newest first does the same for nothing.
- Telling the database to plan each question afresh: good for small companies, but the largest company's job list went from 0.65 to 4.7 s.
- Rewriting the Quotes won tile: no faster.
- Two unique indexes guard the same document number on jobs, quotes, invoices and delivery notes (31 MB in total). One of each pair could go, but `supabase/verify/invoice_ref_case_156.sql` checks that both are there, so this is only noted.

## Run it again
```
node tests/perf/concurrency.mjs --people 1,10,25,50,100 --seconds 20 --out result.json
node tests/perf/concurrency.mjs --order newest --large 0.05 --out result.json
```
It needs the "scale" data (`tests/perf/seed.ts scale`), refuses any address but this computer, only reads, and fails if any answer holds another company's record. Tiles and counts carry no company name, so those are compared with what the same person got alone beforehand, and every job and delivery note named by those answers is looked up to confirm whose it is.
