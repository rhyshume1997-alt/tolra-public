-- PROPOSAL, NOT APPLIED. Nothing here has been run on the hosted database. It needs the owner's yes, then a numbered release of its own.
--
-- What: three indexes by date: when a job was inspected, an invoice's own date and when an invoice was paid.
-- Why:  the dashboard charts and Business Finances ask for a window of dates. Without these the database reads the company's full history to find it.
-- Worth it only once ONE company has tens of thousands of records. If the pages first change to "newest first" (docs/performance/DATABASE_GROWTH.md),
-- the gain shrinks to the second figure.
-- Measured on the made-up local database, complete list, 100,000-job company, milliseconds:
--                                            as the pages ask now      after "newest first"     size of the index
--   inspections of the last 90 days              207 to 21               103 to 14               1.2 MB
--   invoices dated in one month                   66 to 7                 44 to 8                1.1 MB
--   invoices dated in six months                 473 to 96               100 to 86               (same index)
--   invoices paid in the last month               52 to 7                 53 to 8                1.0 MB
-- Company of 1,500 jobs: 1 to 2 ms either way once the pages ask newest first. A small database: no difference (the database doesn't even use two of them).
-- When applied, tests/db/catalogue.snapshot.json changes with it (it lists the database's objects).
-- Writes: one or two more index entries for each new inspection, invoice and payment (under 0.1 ms each).
--
-- How to run: ONE statement at a time, outside a transaction. See 01 for what to do when one fails.

create index concurrently if not exists idx_job_inspections_org_inspected on public.job_inspections (organization_id, inspected_at);

create index concurrently if not exists idx_invoices_org_invoice_date on public.invoices (organization_id, invoice_date);

create index concurrently if not exists idx_invoices_org_paid_at on public.invoices (organization_id, paid_at)
  where paid_at is not null;

-- ROLLBACK (one at a time; removes the indexes only, never a record):
-- drop index concurrently if exists public.idx_job_inspections_org_inspected;
-- drop index concurrently if exists public.idx_invoices_org_invoice_date;
-- drop index concurrently if exists public.idx_invoices_org_paid_at;
