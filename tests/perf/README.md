# Measuring Tolra's speed on your own computer

Made-up data and this computer only. Every tool refuses any other address.

1. Fill the disposable local database: `npx vite-node --config vitest.config.ts tests/perf/seed.ts today` (two medium companies) or `scale` (one company with 100,000 jobs, quotes and invoices, plus 20 small ones).
2. Start the front doors: `node tests/perf/edge.mjs 3443:3001 54443:54321:18 54399:54321:18:plain`. They speak HTTP/2 as the live site does; 18 ms stands for the hosted database's answering time.
3. Serve a production build: `tests/perf/serve.sh <built folder> <run folder>`. Set `PORT` and `FRONT` to serve a second version beside it.
4. Measure:
   - `node tests/perf/bench.mjs --device phone|desktop --runs 3` opens every page and times it.
   - `node tests/perf/journeys.mjs --device phone|desktop` filters, opens and closes records.
   - `node tests/perf/soak.mjs` leaves the app open, moves about for a long time and comes back to it.
   - `volumes.mjs`, `concurrency.mjs` and `bundle.mjs` cover large companies, many people at once and download sizes.

Phone means 390 px wide, a processor 4 times slower, 100 ms delay and 4 Mbit/s. Desktop means 25 ms and 40 Mbit/s.
"Useful" is the moment the page's own rows or figures are on screen, never a placeholder. "Fresh" is when they have been read again from the database.
Compare two versions in turns on the same database, and only when the machine was equally busy.
