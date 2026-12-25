-- PROPOSAL, NOT APPLIED. Nothing here has been run on the hosted database. It needs the owner's yes, then a numbered release of its own.
--
-- What: an index on three links between records: an invoice's job, a delivery note's job and a job's quote.
-- Why:  opening a job, a delivery note or a quote looks these links up. Without an index the database reads all of the company's invoices, delivery notes
--       or jobs to find one or two. Deleting a job or a quote also has to check these links.
-- Measured on the made-up local database, looking up 40 jobs (or 20 quotes), milliseconds:
--                                            100,000-job company     company of 1,500 jobs     size of the index
--   invoices of those jobs                        28 to 0.7            1.4 to 0.7               3.4 MB
--   delivery notes of those jobs                  24 to 0.5            1.0 to 0.5               2.1 MB
--   jobs of those quotes                          58 to 0.4            1.1 to 0.4               2.2 MB
-- On a small made-up database: about 1 ms now and 0.5 to 1.2 ms after. Growth only.
-- When applied, tests/db/catalogue.snapshot.json changes with it (it lists the database's objects).
-- Writes: one more index entry for each new invoice, delivery note and job (under 0.1 ms each).
--
-- How to run: ONE statement at a time, outside a transaction. See 01 for what to do when one fails.

create index concurrently if not exists idx_invoices_job on public.invoices (job_id)
  where job_id is not null;

create index concurrently if not exists idx_delivery_notes_job on public.delivery_notes (job_id)
  where job_id is not null;

create index concurrently if not exists idx_jobs_quote on public.jobs (quote_id)
  where quote_id is not null;

-- ROLLBACK (one at a time; removes the indexes only, never a record):
-- drop index concurrently if exists public.idx_invoices_job;
-- drop index concurrently if exists public.idx_delivery_notes_job;
-- drop index concurrently if exists public.idx_jobs_quote;
