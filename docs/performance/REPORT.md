# Tolra speed work: report

25 December 2026. Branch `claude/performance`, from `3da598ba`. Not merged, not deployed. No database change.

**Verdict: READY WITH CONDITIONS** (the conditions are at the end).

## The short version
- Every page opened from the menu on a phone shows its records in 498 ms or less, and 14 of 14 pages in 500 ms or less. The middle page takes 60% less time than before.
- A page you go back to shows its records in 708 ms or less (11 of 14 in 500 ms or less).
- Opening a job on a phone went from 2.3 s to 0.6 s. Closing it went from 0.7 s to 70 ms.
- Showing "All" on the Job Board on a phone went from 8.0 s of a frozen screen to 102 ms.
- **Not under 1 second yet:** signing in until the figures show (2.4 s, before 4.5 s), and refreshing the Dashboard (1.1 s), the Job Board (1.1 s) or Invoices (1.3 s) in the browser. All four are about half the time they took. On a desktop only signing in is over 1 second (1.7 s).
- The money on screen is the same: on two made-up companies, 19 pages each, every figure matches the old version.

**What these numbers are.** Everything was measured on a test computer with made-up data, old and new in turns, and the middle value is shown. The page tables are 3 runs of each version, opening records is 4 goes each, and long use 1 run each. The phone is a pretend one: small screen, a processor 4 times slower, 4 Mbit/s and 100 ms delay. The live site and a real phone were not measured, so the size of the gain there is a prediction. The test computer has been slower since it was restarted on the afternoon of 25 December, so compare old with new in the same table, not with earlier reports.

## Page by page (milliseconds until the page's own records show)
"Requests" and "KB" are for the phone visit.

### First visit
| Page | Phone before | Phone now | Change | Desktop before | Desktop now | Change | Requests before | now | KB before | now |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Dashboard | 629 | 173 | -73% | 210 | 31 | -85% | 78 | 41 | 236 | 141 |
| Business Numbers | 694 | 392 | -44% | 162 | 137 | -15% | 15 | 10 | 56 | 55 |
| Quotes | 1324 | 346 | -74% | 270 | 113 | -58% | 27 | 16 | 146 | 110 |
| Job Board | 2767 | 371 | -87% | 588 | 107 | -82% | 47 | 29 | 344 | 209 |
| Invoices | 1904 | 419 | -78% | 323 | 134 | -59% | 20 | 25 | 189 | 186 |
| Machine Schedule | 1697 | 498 | -71% | 272 | 178 | -34% | 17 | 13 | 280 | 111 |
| Time | 703 | 474 | -33% | 162 | 96 | -41% | 27 | 18 | 11 | 7 |
| Approval | 445 | 297 | -33% | 325 | 43 | -87% | 13 | 13 | 6 | 6 |
| Purchase Orders | 7843 | 311 | -96% | 7176 | 94 | -99% | 12 | 10 | 77 | 76 |
| Delivery Notes | 1036 | 401 | -61% | 168 | 132 | -21% | 27 | 8 | 254 | 110 |
| Customers | 852 | 349 | -59% | 179 | 90 | -50% | 35 | 27 | 173 | 167 |
| Suppliers | 560 | 277 | -51% | 114 | 84 | -26% | 4 | 4 | 7 | 7 |
| RFQ | 694 | 405 | -42% | 137 | 99 | -27% | 14 | 9 | 8 | 5 |
| Sales Orders | 515 | 362 | -30% | 93 | 78 | -16% | 9 | 8 | 3 | 0 |

### Going back to a page
Pages show the records kept from the last visit first, marked as updating, and then check them against the database. (Suppliers has no such mark, but Edit and Delete wait for the check.) This table is the moment records show.

| Page | Phone before | Phone now | Change | Desktop before | Desktop now | Change | Requests before | now | KB before | now |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Dashboard | 749 | 225 | -70% | 211 | 32 | -85% | 79 | 42 | 236 | 141 |
| Business Numbers | 661 | 318 | -52% | 128 | 47 | -63% | 11 | 7 | 54 | 53 |
| Quotes | 752 | 478 | -36% | 96 | 58 | -39% | 13 | 9 | 143 | 109 |
| Job Board | 2277 | 352 | -85% | 232 | 77 | -67% | 31 | 20 | 342 | 159 |
| Invoices | 1601 | 708 | -56% | 124 | 78 | -37% | 15 | 11 | 187 | 185 |
| Machine Schedule | 677 | 259 | -62% | 53 | 55 | +4% | 15 | 10 | 278 | 109 |
| Time | 568 | 358 | -37% | 125 | 92 | -27% | 19 | 11 | 8 | 5 |
| Approval | 211 | 190 | -10% | 31 | 29 | -6% | 11 | 11 | 4 | 4 |
| Purchase Orders | 490 | 322 | -34% | 58 | 49 | -15% | 10 | 6 | 74 | 76 |
| Delivery Notes | 576 | 522 | -9% | 62 | 54 | -13% | 26 | 7 | 252 | 110 |
| Customers | 896 | 321 | -64% | 123 | 50 | -60% | 34 | 26 | 171 | 165 |
| Suppliers | 923 | 294 | -68% | 81 | 41 | -49% | 3 | 3 | 5 | 5 |
| RFQ | 524 | 503 | -4% | 44 | 46 | +4% | 11 | 10 | 6 | 5 |
| Sales Orders | 242 | 183 | -24% | 27 | 28 | +3% | 6 | 5 | 1 | 1 |

And this is when the check is in, on a phone:

| Page (phone) | Records show, before | now | Checked, before | now |
|---|---:|---:|---:|---:|
| Dashboard | 749 | 225 | 749 | 225 |
| Business Numbers | 661 | 318 | 661 | 545 |
| Quotes | 752 | 478 | 1625 | 604 |
| Job Board | 2277 | 352 | 5531 | 560 |
| Invoices | 1601 | 708 | 2738 | 847 |
| Machine Schedule | 677 | 259 | 1886 | 702 |
| Time | 568 | 358 | 568 | 358 |
| Approval | 211 | 190 | 592 | 504 |
| Purchase Orders | 490 | 322 | 8035 | 466 |
| Delivery Notes | 576 | 522 | 1550 | 714 |
| Customers | 896 | 321 | 896 | 415 |
| Suppliers | 923 | 294 | 923 | 294 |
| RFQ | 524 | 503 | 855 | 596 |
| Sales Orders | 242 | 183 | 422 | 375 |

The made-up companies have no sales orders, so that page was timed empty. The old Customers page did not say it was still checking, so its "checked" time looks better than it really was.

### Signing in, until the Dashboard's figures show
| Page | Phone before | Phone now | Change | Desktop before | Desktop now | Change | Requests before | now | KB before | now |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Dashboard | 4483 | 2400 | -46% | 2770 | 1669 | -40% | 169 | 123 | 275 | 285 |

### Refreshing the page in the browser
| Page | Phone before | Phone now | Change | Desktop before | Desktop now | Change | Requests before | now | KB before | now |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Dashboard | 2460 | 1090 | -56% | 1068 | 395 | -63% | 151 | 111 | 239 | 144 |
| Business Numbers | 1289 | 842 | -35% | 460 | 301 | -35% | 77 | 68 | 58 | 56 |
| Job Board | 3071 | 1073 | -65% | 1005 | 349 | -65% | 120 | 106 | 349 | 217 |
| Invoices | 2376 | 1323 | -44% | 680 | 357 | -48% | 92 | 99 | 191 | 202 |

### Opening and using records (phone, then desktop)
| What | Phone before | Phone now | Desktop before | Desktop now |
|---|---:|---:|---:|---:|
| Open a job | 2267 | 635 | 659 | 220 |
| Close a job | 720 | 70 | 189 | 27 |
| Open "machines for a job" | 2082 | 268 | 566 | 158 |
| Open a quote | 851 | 418 | 272 | 166 |
| Close a quote | 245 | 51 | 54 | 32 |
| Open an invoice | 1236 | 546 | 378 | 228 |
| Close an invoice | 340 | 64 | 72 | 31 |
| Job Board: show All | 7985 | 102 | 2592 | 71 |
| Job Board: show Archived | 5900 | 122 | 1801 | 58 |
| Job Board: tick everything | 3346 | 120 | 1018 | 70 |
| Quotes: show All | 447 | 110 | 117 | 32 |
| Invoices: show All | 343 | 75 | 72 | 26 |

## The biggest causes, and what was done
1. **A page only began asking once it was drawn.** The page's own questions now leave when the finger goes down on the menu, and the same goes for opening a job, a quote or an invoice.
2. **The first visit of the day had nothing to show.** After signing in, the main lists are read ahead one by one while nothing else is happening (about 284 KB, and not on a phone set to save data).
3. **Everything was drawn before anything showed.** The rows that fit the screen are drawn first, the rest right after. The Job Board, which drew every job at once, now draws 100 with "Show more" and "Show all". Search, totals and export still cover the complete list.
4. **The page behind an open record was drawn again and again.** Lists now stay still behind a job, a quote, an invoice, a customer or an RFQ, and catch up when it closes.
5. **Checks waited in a line.** Confirming the person, the company's settings and the page's records now go together. Records are held back, unseen, until the person is confirmed.
6. **Very long questions were refused.** With a few hundred linked jobs, Purchase Orders asked for all of them in one address, was refused, and tried again for 7 seconds. Ids now go in groups of 100. **This only happens once about 300 orders are linked to jobs**, so a company without that many will not see the 7 second saving in the table.
7. **Lists asked one extra question that always came back empty,** and waited for the answer. That is gone.
8. **Opening a job asked for the same things several times.** It now asks once, together, and draws the top first.
9. **A menu tap on a phone showed nothing until the server answered.** The bar at the top now shows the new page's name and a thin moving line at once.
10. **Every page downloaded code it did not need.** See below.

One idea was tried and taken out again, because it made no difference: asking before the page's code has started, after a refresh.

## Code downloaded on a first visit (KB, compressed)
| Page | Before | Now |
|---|---:|---:|
| Sign-in | 415 | 255 |
| Choose a view | 409 | 300 |
| Dashboard | 588 | 466 |
| Business Numbers | 531 | 401 |
| Revenue | 543 | 390 |
| Settings | 491 | 442 |
| Invoices | 566 | 534 |
| Purchase Orders | 533 | 510 |
| Machine Schedule | 454 | 432 |
| Quotes | 564 | 564 |
| RFQ | 466 | 471 |
| Job Board | 598 | 606 |
| Customers | 468 | 477 |
| Approval | 446 | 455 |

## Left open for a long time
Eight laps of nine pages on the pretend phone, then left alone, then returned to.
- **A lap:** 4.1 s now. The old version could not finish the eight laps inside the 10 minutes allowed on this computer; in an earlier run, on the faster computer, it took about 15.5 s a lap.
- **Left on the Job Board for 75 seconds:** 4 questions to the database (12 to 18 before). The new version also fetched some code ahead, once.
- **Returning to the Job Board after being away:** 7 requests (15 before).
- **Memory:** no improvement. About 28 to 32 MB in both versions, and neither keeps growing much (about half a megabyte a lap in the new one).

## Large companies and many people
These figures are from an earlier stage of this work, on the faster computer, and were not repeated.

**A made-up company with 100,000 jobs, quotes and invoices (desktop, 2 runs each)**

| Page | Desktop before | Desktop now | Change | Requests before | now | KB before | now |
|---|---:|---:|---:|---:|---:|---:|---:|
| Dashboard | 199 | 87 | -56% | 289 | 132 | 5629 | 3312 |
| Business Numbers | 686 | 588 | -14% | 83 | 79 | 1075 | 1037 |
| Quotes | 1662 | 1594 | -4% | 30 | 32 | 2176 | 1519 |
| Job Board | 5596 | 2037 | -64% | 61 | 72 | 3913 | 2278 |
| Invoices | 9400 | 1662 | -82% | 37 | 43 | 2631 | 2634 |
| Machine Schedule | 2202 | 1361 | -38% | 33 | 32 | 3843 | 1622 |
| Time | 365 | 116 | -68% | 30 | 17 | 91 | 47 |
| Approval | 328 | 45 | -86% | 11 | 12 | 4 | 4 |
| Purchase Orders | 7333 | 981 | -87% | 14 | 30 | 104 | 1996 |
| Delivery Notes | 1779 | 1565 | -12% | 430 | 28 | 5753 | 3285 |
| Customers | 937 | 702 | -25% | 109 | 105 | 2706 | 2788 |
| Suppliers | 136 | 74 | -46% | 2 | 2 | 16 | 16 |
| RFQ | 422 | 121 | -71% | 11 | 9 | 21 | 20 |
| Sales Orders | 76 | 87 | +14% | 6 | 7 | 1 | 0 |

**Many people at once.** This is a replay of the questions the pages ask, the old way and the new way, straight to the test database on a shared computer. It is not the two versions of the app, and it is one run of each. Here 1 person in 20 works in the very large company:

| People at once | Middle, before | Middle, now | Slowest 1 in 20, before | Slowest 1 in 20, now |
|---:|---:|---:|---:|---:|
| 25 | 39 | 14 | 311 | 146 |
| 50 | 277 | 24 | 2554 | 669 |
| 100 | 1450 | 34 | 4816 | 1259 |

Quotes, invoices, jobs, sales orders, RFQs, delivery notes and purchase orders stop at the newest 20,000 records and say so. Machine Schedule and Customers also stop at 20,000 but don't say so, as before. `DATABASE_GROWTH.md` has more on how the database copes.

## What was checked
| Check | Result |
|---|---|
| Unit tests on the final code | 14,389 pass, 0 fail, 4 skipped |
| Browser tests, full run on the final code | 765 pass, 7 fail, 3 skipped, 10 not run |
| The ones that fail | 5 also fail on the old version (the password one needs a certain port and passes with it). The other 2 (e-mailing several invoices, and exporting weekly hours) failed because the test database dropped requests for a moment, which its own log shows. Both pass when run again |
| Database tests that use changed code | 67 pass |
| Type check, code style, bundle check | pass |

- **Money:** 19 pages each of two normal made-up companies were opened in both versions with the same data. No difference in any word or figure, apart from one running machine's hours, which tick; read at the same moment they are the same too. (Sales Orders was empty and 4 pages are switched off there.) At an earlier stage the very large company was compared too: no money figure changed, but the new version shows things the old one left out (see below).
- **Company separation:** 24,927 answers holding 3.56 million rows were checked at an earlier stage with up to 100 people at work. None came from another company. Everything kept in the browser is filed by person and company, and dropped at sign-out and when the company is switched.
- **Offline:** changing a job with no signal, restarting the browser and reconnecting sends each change once.
- **Last review:** the code was read once more by separate reviewers and every finding was argued against by another. Seven faults were found in this work or beside it, and all seven are fixed and have a test. Another set of reviewers then read the fixes side by side and found no new fault.
- **Not touched:** `middleware.ts`, the database files and the company switches.
- **Same rules, some changed code:** the rules for signing in, permissions and sending e-mail are the same, and a person still has to press Send. Some of the code that checks them now asks its questions together or sooner (`lib/server/auth.ts`, `lib/opening-check.ts`, `lib/confirmed-reads.ts`, `lib/use-idle-sign-out.ts`), so look at that part first in a release review.

## Differences you may notice
- The Job Board, Purchase Orders, Delivery Notes, Sales Orders and RFQ now show 100 records with "Show more" and "Show all", as Quotes, Invoices, Customers and Suppliers already did.
- **The tick box at the top of Purchase Orders, Delivery Notes and Sales Orders now ticks only the rows on screen.** "Select all" still takes every row that matches.
- Your filters, tab, search and dates are still set when you come back to a list, for up to 30 minutes. Before, they were cleared.
- Purchase Orders and Suppliers used to read only the first 1,000 records without saying so. They now read them all (Purchase Orders up to 20,000), so a company with more than that will see higher counts.
- Kept customer rows can't be used until the check is in.
- "Reset all" on Settings > Display is now one save, so it either all works or none of it does.
- Marking more than 100 purchase orders or delivery notes at once now goes in groups of 100. If the connection drops part way, some are changed and some are not.
- In a very large company some Dashboard counts and the "Ready to issue" line on invoices failed to load. They now load.

## What is still slow or not as good
- **Signing in and refreshing in the browser** are still over 1 second on a phone (see the tables). Most of that is the page's code starting up on a slow processor.
- **Going back to a page:** Invoices (about 0.7 s) is the slowest. Delivery Notes and RFQ are just over 0.5 s.
- **Little or no better:** going back to Delivery Notes and RFQ shows records only slightly sooner (the check behind them is quicker). Approval's times jump about from run to run in both versions, because its stopwatch stops at the heading.
- **Slightly worse:** Invoices asks for a little more on a first visit (25 requests, before 20) and on a refresh (99, before 92), because its lines come in parts, though it shows sooner. The Job Board, Customers, RFQ and Approval download 6 to 10 KB more code. A finger that only starts a scroll on a job's or quote's button now asks for that record, unused.
- In a company with many thousands of orders, Purchase Orders downloads about 2 MB each visit (before 0.1 MB) because it reads them all. The very large company was not timed on a phone.

## Not tested
- A real iPhone or tablet, and the live site.
- The checks that run on GitHub. The branch is there, but they only run for a pull request.
- Reports, Revenue, supplier bills and the NCR register with real contents side by side: they are switched off in the made-up companies. Their own tests pass.
- Some browser tests for connecting Xero and Microsoft: their set-up runs out of time here on both versions.
- 3 e-mail schedule tests, one of them about company separation: the test before them fails here on both versions over the wording "GMT", so they never start.
- Sales Orders with records in it, for speed and side by side.
- The rest of the database tests: no database file changed.

## Risks
- It is a big change: about 460 (some 300 of them the app itself, the rest tests and notes) files. The commits belong together and were tested together, so release all or none.
- Kept lists and questions asked early are the most delicate part. They were reviewed several times and have their own tests.

## Needs a decision later
- Four sets of database changes in `proposed-sql/`. None is applied and none is needed at today's size.
- No change to the live site's settings is needed.

## How to undo it
There is no database change, so going back is only a matter of putting the last version live again in Vercel, or reverting the merge. Nothing needs cleaning up on anyone's device.

## Release advice: READY WITH CONDITIONS
1. Open a pull request and let the checks on GitHub pass.
2. Try it for ten minutes on a real iPhone: menu, a job, a quote, an invoice, then lock the phone and come back.
3. Release at a calm time, with the last version ready to put back.
