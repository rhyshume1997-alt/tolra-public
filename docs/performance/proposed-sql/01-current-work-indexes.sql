-- PROPOSAL, NOT APPLIED. Nothing here has been run on the hosted database. It needs the owner's yes, then a numbered release of its own.
--
-- What: four small indexes that hold only the records still being worked on, so finished history costs nothing.
-- Why:  Today's work, Needs attention, the job tiles and the quotes list ask for "not finished", "not paid", "made from an RFQ" and "line declined".
--       No index answers those questions, so the database reads every record (often every company's) to find a few.
-- Measured on the made-up local database (112,650 jobs over 23 companies; one company has 100,000). Milliseconds of database time for the complete list:
--                                            100,000-job company     company of 1,500 jobs     size of the index
--   unfinished jobs                              168 to 3               91 to 0.4               120 kB
--   jobs on the floor                            230 to 12             111 to 0.8               (same index)
--   jobs waiting for inspection                  119 to 1.6            115 to 0.4               (same index)
--   invoices not paid                            313 to 31              71 to 0.9               304 kB
--   Money owed tile                               36 to 14             1.3 to 1.1               (same index)
--   RFQs still to quote tile                      20 to 1.1            1.2 to 1.1               16 kB
--   declined quote lines                         128 to 0.3            125 to 0.3               8 kB
-- On a small made-up database (2,640 jobs) the same reads take 1 to 2 ms now and 0.4 to 1.5 ms after: not worth a release for speed at that size.
-- When applied, tests/db/catalogue.snapshot.json changes with it (it lists the database's objects).
-- Writes: no measurable cost for a new record; a job moving stage or an invoice being paid also updates a small index (under 0.1 ms).
--
-- How to run: ONE statement at a time, outside a transaction (create index concurrently refuses to run inside one). It doesn't block people working.
-- If one fails it leaves an unusable index behind: drop it with the matching line under ROLLBACK and run it again. To find any:
--   select indexrelid::regclass from pg_index where not indisvalid;

create index concurrently if not exists idx_jobs_current on public.jobs (organization_id, id)
  where finished_at is null or inspected_at is null or stage = 'rework';

create index concurrently if not exists idx_invoices_not_paid on public.invoices (organization_id, id)
  where status is null or status <> 'paid';

create index concurrently if not exists idx_quotes_rfq on public.quotes (rfq_id)
  where rfq_id is not null;

create index concurrently if not exists idx_quote_line_items_declined on public.quote_line_items (organization_id, id)
  where declined;

-- ROLLBACK (one at a time; removes the indexes only, never a record):
-- drop index concurrently if exists public.idx_jobs_current;
-- drop index concurrently if exists public.idx_invoices_not_paid;
-- drop index concurrently if exists public.idx_quotes_rfq;
-- drop index concurrently if exists public.idx_quote_line_items_declined;
